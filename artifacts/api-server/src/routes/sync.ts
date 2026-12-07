import { Router, type Request, type Response, type IRouter } from "express";
import { verifiedFirebaseUid } from "../lib/firebase-auth";
import {
  ALL_SYNC_CATEGORIES,
  defaultSyncStore,
  type DeviceType,
  type SyncCategory,
  type SyncStore,
} from "../lib/sync-engine/sync-store";

async function requireAuthenticatedAccount(req: Request, res: Response): Promise<string | undefined> {
  const uid = await verifiedFirebaseUid(req, res, {
    missing: "Sign in to Ayatrisya to use multi-device Sync.",
    unavailable: "Authentication service is not configured.",
    invalid: "Your sign-in session expired. Sign in again to synchronize.",
  });
  if (!uid) return undefined;
  if (uid.startsWith("guest-")) {
    res.status(403).json({ error: "Guest sessions cannot synchronize across devices. Please sign in." });
    return undefined;
  }
  return uid;
}

function requireEnrolledDevice(
  store: SyncStore,
  uid: string,
  req: Request,
  res: Response,
): string | undefined {
  const deviceId = req.get("x-ayatrisya-device-id") || "";
  const deviceToken = req.get("x-ayatrisya-device-token") || "";
  if (!deviceId || !deviceToken) {
    res.status(401).json({ error: "Device identity headers (x-ayatrisya-device-id, x-ayatrisya-device-token) are required." });
    return undefined;
  }
  const auth = store.authenticateDevice(uid, deviceId, deviceToken);
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error });
    return undefined;
  }
  return auth.device.deviceId;
}

export function createSyncRouter(store: SyncStore = defaultSyncStore): IRouter {
  const router: IRouter = Router();

  router.post("/sync/devices/enroll", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;

    const { deviceId, deviceName, deviceType, os, syncPermissions, publicKeyJwk } = req.body || {};
    if (typeof deviceId !== "string" || !/^[a-zA-Z0-9_-]{6,128}$/.test(deviceId)) {
      res.status(400).json({ error: "Valid deviceId (6-128 alphanumeric/hyphen/underscore chars) is required." });
      return;
    }

    const allowedTypes: DeviceType[] = ["desktop", "laptop", "mobile", "tablet", "web"];
    const resolvedType: DeviceType = allowedTypes.includes(deviceType) ? deviceType : "web";

    const result = store.enrollDevice({
      uid,
      deviceId,
      deviceName: typeof deviceName === "string" ? deviceName : "Ayatrisya Device",
      deviceType: resolvedType,
      os: typeof os === "string" ? os : "Web Browser",
      syncPermissions: syncPermissions && typeof syncPermissions === "object" ? syncPermissions : undefined,
      publicKeyJwk: publicKeyJwk && typeof publicKeyJwk === "object" ? publicKeyJwk : undefined,
    });

    res.status(200).json(result);
  });

  router.get("/sync/devices", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    res.status(200).json({ devices: store.listDevices(uid) });
  });

  router.patch("/sync/devices/:deviceId", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;

    const targetId = req.params.deviceId;
    const { deviceName, syncPermissions } = req.body || {};
    let updated = null;
    if (typeof deviceName === "string" && deviceName.trim()) {
      updated = store.renameDevice(uid, targetId, deviceName);
    }
    if (syncPermissions && typeof syncPermissions === "object") {
      updated = store.updatePermissions(uid, targetId, syncPermissions);
    }
    if (!updated) {
      res.status(404).json({ error: "Device not found." });
      return;
    }
    res.status(200).json({ device: updated });
  });

  router.post("/sync/devices/:deviceId/revoke", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const remove = Boolean(req.body?.remove);
    const ok = store.revokeDevice(uid, req.params.deviceId, remove);
    if (!ok) {
      res.status(404).json({ error: "Device not found." });
      return;
    }
    res.status(200).json({ ok: true, removed: remove, devices: store.listDevices(uid) });
  });

  router.post("/sync/presence/heartbeat", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    const syncInProgress = Boolean(req.body?.syncInProgress);
    const device = store.heartbeat(uid, deviceId, syncInProgress);
    if (!device) {
      res.status(403).json({ error: "Device is revoked or unavailable." });
      return;
    }
    res.status(200).json({ device, devices: store.listDevices(uid) });
  });

  router.post("/sync/presence/offline", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    const device = store.markOffline(uid, deviceId);
    res.status(200).json({ ok: Boolean(device) });
  });

  router.get("/sync/manifest", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    const rawCats = typeof req.query.categories === "string" ? req.query.categories.split(",") : undefined;
    const categories = rawCats?.filter((c): c is SyncCategory =>
      ALL_SYNC_CATEGORIES.includes(c as SyncCategory),
    );
    const rawSince = typeof req.query.sinceSeq === "string" ? Number(req.query.sinceSeq) : undefined;
    const sinceSeq = typeof rawSince === "number" && Number.isFinite(rawSince) && rawSince >= 0 ? rawSince : undefined;
    const items = store.getManifest(uid, categories, sinceSeq);
    const latestSeq = store.getLatestSeq(uid);
    res.status(200).json({ items, latestSeq, delta: sinceSeq !== undefined, serverTime: Date.now() });
  });

  router.get("/sync/events", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent("connected", {
      deviceId,
      latestSeq: store.getLatestSeq(uid),
      serverTime: Date.now(),
    });

    const unsubscribe = store.subscribeUid(uid, (ev) => {
      if (ev.sourceDeviceId === deviceId) return;
      sendEvent(ev.type, ev);
    });

    const keepalive = setInterval(() => {
      if (!res.writableEnded) res.write(": keepalive\n\n");
    }, 25_000);

    req.on("close", () => {
      clearInterval(keepalive);
      unsubscribe();
    });
  });

  router.post("/sync/pull", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    const keys = Array.isArray(req.body?.keys) ? req.body.keys : [];
    const records = store.pullObjects(uid, keys);
    res.status(200).json({ records, serverTime: Date.now() });
  });

  router.post("/sync/push", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    const { nonce, timestampMs, changes } = req.body || {};
    if (typeof nonce !== "string" || typeof timestampMs !== "number" || !store.verifyAndRecordNonce(uid, nonce, timestampMs)) {
      res.status(409).json({ error: "Replay protection rejected request (invalid or reused nonce/timestamp)." });
      return;
    }
    if (!Array.isArray(changes)) {
      res.status(400).json({ error: "changes array is required." });
      return;
    }

    const result = store.pushChanges({ uid, deviceId, changes });
    res.status(200).json(result);
  });

  router.get("/sync/conflicts", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;
    res.status(200).json({ conflicts: store.listConflicts(uid) });
  });

  router.post("/sync/conflicts/:conflictId/resolve", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    const { resolution, mergedPayload } = req.body || {};
    if (!["keep_local", "keep_remote", "keep_both"].includes(resolution)) {
      res.status(400).json({ error: "Invalid conflict resolution mode." });
      return;
    }
    const updated = store.resolveConflict(uid, deviceId, req.params.conflictId, resolution, mergedPayload);
    if (!updated) {
      res.status(404).json({ error: "Conflict not found." });
      return;
    }
    res.status(200).json({ record: updated });
  });

  router.post("/sync/blobs/init", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    const { contentHash, totalBytes, totalChunks, mimeType, fileName } = req.body || {};
    if (typeof contentHash !== "string" || !/^[a-f0-9]{64}$/i.test(contentHash)) {
      res.status(400).json({ error: "Valid SHA-256 contentHash is required." });
      return;
    }
    const init = store.initBlobUpload({
      uid,
      deviceId,
      contentHash,
      totalBytes: Number(totalBytes) || 0,
      totalChunks: Math.max(1, Number(totalChunks) || 1),
      mimeType: typeof mimeType === "string" ? mimeType : "application/octet-stream",
      fileName: typeof fileName === "string" ? fileName : "artifact.bin",
    });
    res.status(200).json(init);
  });

  router.put("/sync/blobs/:uploadId/chunk/:index", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    const idx = Number(req.params.index);
    const dataBase64 = req.body?.dataBase64;
    if (!Number.isInteger(idx) || typeof dataBase64 !== "string") {
      res.status(400).json({ error: "Valid chunk index and dataBase64 are required." });
      return;
    }
    const result = store.uploadBlobChunk(uid, req.params.uploadId, idx, dataBase64);
    if (!result.ok) {
      res.status(404).json({ error: "Upload session not found or invalid chunk index." });
      return;
    }
    res.status(200).json(result);
  });

  router.get("/sync/blobs/:uploadId/status", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    const status = store.getBlobUploadStatus(uid, req.params.uploadId);
    if (!status) {
      res.status(404).json({ error: "Upload session not found." });
      return;
    }
    res.status(200).json(status);
  });

  router.post("/sync/blobs/:uploadId/complete", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    const done = store.completeBlobUpload(uid, req.params.uploadId);
    if (!done.ok) {
      res.status(400).json({ error: done.error });
      return;
    }
    res.status(200).json(done);
  });

  router.get("/sync/blobs/:contentHash", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;

    const blob = store.getBlob(uid, req.params.contentHash);
    if (!blob) {
      res.status(404).json({ error: "Blob not found." });
      return;
    }
    res.status(200).json(blob);
  });

  router.post("/sync/keys/transfer", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const senderDeviceId = requireEnrolledDevice(store, uid, req, res);
    if (!senderDeviceId) return;

    const { targetDeviceId, senderPublicKeyJwk, iv, wrappedDekBase64 } = req.body || {};
    if (
      typeof targetDeviceId !== "string" ||
      !senderPublicKeyJwk ||
      typeof iv !== "string" ||
      typeof wrappedDekBase64 !== "string"
    ) {
      res.status(400).json({ error: "Invalid encrypted key transfer envelope." });
      return;
    }
    const ok = store.storeKeyTransfer({
      uid,
      targetDeviceId,
      senderDeviceId,
      senderPublicKeyJwk,
      iv,
      wrappedDekBase64,
      createdAt: Date.now(),
    });
    if (!ok) {
      res.status(404).json({ error: "Target device not found or revoked." });
      return;
    }
    res.status(200).json({ ok: true });
  });

  router.get("/sync/keys/pending", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;
    const envelope = store.consumeKeyTransfer(uid, deviceId);
    res.status(200).json({ envelope });
  });

  router.get("/sync/audit", async (req, res) => {
    const uid = await requireAuthenticatedAccount(req, res);
    if (!uid) return;
    const deviceId = requireEnrolledDevice(store, uid, req, res);
    if (!deviceId) return;
    res.status(200).json({ events: store.getAuditLogs(uid) });
  });

  return router;
}

export default createSyncRouter();
