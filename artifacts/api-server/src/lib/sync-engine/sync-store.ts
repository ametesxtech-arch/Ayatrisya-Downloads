import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type SyncCategory =
  | "conversations"
  | "memory"
  | "artifacts"
  | "projects"
  | "preferences";

export const ALL_SYNC_CATEGORIES: SyncCategory[] = [
  "conversations",
  "memory",
  "artifacts",
  "projects",
  "preferences",
];

export type DeviceType = "desktop" | "laptop" | "mobile" | "tablet" | "web";

export interface SyncDeviceRecord {
  deviceId: string;
  uid: string;
  deviceName: string;
  deviceType: DeviceType;
  os: string;
  enrolledAt: number;
  enrollmentStatus: "active" | "revoked";
  revokedAt?: number;
  syncPermissions: Record<SyncCategory, boolean>;
  lastHeartbeatAt: number;
  lastSyncAt?: number;
  syncInProgress: boolean;
  deviceTokenHash: string;
  publicKeyJwk?: Record<string, unknown>;
  publicKeyFingerprint?: string;
}

export interface PublicDeviceView {
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
  os: string;
  enrolledAt: number;
  enrollmentStatus: "active" | "revoked";
  syncPermissions: Record<SyncCategory, boolean>;
  lastHeartbeatAt: number;
  lastSyncAt?: number;
  online: boolean;
  syncAvailable: boolean;
  syncInProgress: boolean;
  publicKeyJwk?: Record<string, unknown>;
  publicKeyFingerprint?: string;
}

export interface EncryptedKeyTransferEnvelope {
  uid: string;
  targetDeviceId: string;
  senderDeviceId: string;
  senderPublicKeyJwk: Record<string, unknown>;
  iv: string;
  wrappedDekBase64: string;
  createdAt: number;
}

export interface SyncObjectRecord {
  uid: string;
  category: SyncCategory;
  objectId: string;
  version: number;
  updatedAt: number;
  deleted: boolean;
  deletedAt?: number;
  contentHash: string;
  sourceDeviceId: string;
  encrypted: boolean;
  iv?: string;
  payload: unknown;
}

export interface SyncConflictRecord {
  conflictId: string;
  uid: string;
  category: SyncCategory;
  objectId: string;
  detectedAt: number;
  localVersion: number;
  remoteVersion: number;
  localDeviceId: string;
  localPayload: unknown;
  remotePayload: unknown;
  localHash: string;
  remoteHash: string;
  resolved: boolean;
}

export interface ChunkedBlobSession {
  uploadId: string;
  uid: string;
  deviceId: string;
  contentHash: string;
  totalBytes: number;
  totalChunks: number;
  mimeType: string;
  fileName: string;
  receivedChunks: Record<number, string>; // chunkIndex -> base64
  createdAt: number;
  completed: boolean;
}

export interface StoredBlobRecord {
  uid: string;
  contentHash: string;
  totalBytes: number;
  mimeType: string;
  fileName: string;
  dataBase64: string;
  createdAt: number;
}

export interface SyncAuditEvent {
  id: string;
  uid: string;
  deviceId: string;
  action: string;
  detail: string;
  timestamp: number;
}

interface SyncStoreSchema {
  version: 1;
  devices: Record<string, SyncDeviceRecord>; // `${uid}:${deviceId}`
  objects: Record<string, SyncObjectRecord>; // `${uid}:${category}:${objectId}`
  blobs: Record<string, StoredBlobRecord>; // `${uid}:${contentHash}`
  uploads: Record<string, ChunkedBlobSession>; // uploadId
  conflicts: Record<string, SyncConflictRecord>; // conflictId
  keyTransfers: Record<string, EncryptedKeyTransferEnvelope>; // `${uid}:${targetDeviceId}`
  usedNonces: Record<string, number>; // `${uid}:${nonce}` -> expiresAt
  auditLogs: SyncAuditEvent[];
}

export const PRESENCE_TTL_MS = 45_000;

const SECRET_KEY_PATTERN = /(api[_-]?key|secret|password|passwd|private[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?secret)/i;

export function containsSensitiveSecretKey(obj: unknown): boolean {
  if (!obj || typeof obj !== "object") return false;
  if (Array.isArray(obj)) return obj.some(containsSensitiveSecretKey);
  for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
    if (SECRET_KEY_PATTERN.test(key) && typeof val === "string" && val.trim().length > 0) {
      return true;
    }
    if (containsSensitiveSecretKey(val)) return true;
  }
  return false;
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function defaultPermissions(): Record<SyncCategory, boolean> {
  return {
    conversations: true,
    memory: true,
    artifacts: true,
    projects: true,
    preferences: true,
  };
}

function parseTsMs(val: unknown, fallback = 0): number {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim()) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
    const num = Number(val);
    if (Number.isFinite(num)) return num;
  }
  return fallback;
}

/**
 * Deterministic merge for append-only conversation payloads.
 */
function mergeConversationPayloads(remotePayload: unknown, localPayload: unknown): unknown {
  if (
    !remotePayload ||
    typeof remotePayload !== "object" ||
    !localPayload ||
    typeof localPayload !== "object"
  ) {
    return localPayload;
  }
  const remoteObj = remotePayload as Record<string, unknown>;
  const localObj = localPayload as Record<string, unknown>;
  if (!Array.isArray(remoteObj.messages) || !Array.isArray(localObj.messages)) {
    return {
      ...remoteObj,
      ...localObj,
      updatedAt: Math.max(parseTsMs(remoteObj.updatedAt), parseTsMs(localObj.updatedAt)),
    };
  }
  const byId = new Map<string, Record<string, unknown>>();
  for (const msg of [...remoteObj.messages, ...localObj.messages]) {
    if (msg && typeof msg === "object" && typeof (msg as Record<string, unknown>).id === "string") {
      const m = msg as Record<string, unknown>;
      const prev = byId.get(m.id as string);
      if (!prev || parseTsMs(m.updatedAt ?? m.createdAt) >= parseTsMs(prev.updatedAt ?? prev.createdAt)) {
        byId.set(m.id as string, m);
      }
    }
  }
  const mergedMessages = Array.from(byId.values()).sort((a, b) => {
    const ta = parseTsMs(a.createdAt);
    const tb = parseTsMs(b.createdAt);
    if (ta !== tb) return ta - tb;
    return String(a.id).localeCompare(String(b.id));
  });
  return {
    ...remoteObj,
    ...localObj,
    messages: mergedMessages,
    updatedAt: Math.max(parseTsMs(remoteObj.updatedAt), parseTsMs(localObj.updatedAt)),
  };
}

export class SyncStore {
  private filePath: string;
  private data: SyncStoreSchema = {
    version: 1,
    devices: {},
    objects: {},
    blobs: {},
    uploads: {},
    conflicts: {},
    keyTransfers: {},
    usedNonces: {},
    auditLogs: [],
  };

  constructor(customPath?: string) {
    const dataDir = customPath ? path.dirname(customPath) : path.resolve(process.cwd(), "data");
    if (!fs.existsSync(dataDir)) {
      try {
        fs.mkdirSync(dataDir, { recursive: true });
      } catch {}
    }
    this.filePath = customPath || path.resolve(dataDir, "ayatrisya-sync.json");
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          this.data = {
            version: 1,
            devices: parsed.devices || {},
            objects: parsed.objects || {},
            blobs: parsed.blobs || {},
            uploads: parsed.uploads || {},
            conflicts: parsed.conflicts || {},
            keyTransfers: parsed.keyTransfers || {},
            usedNonces: parsed.usedNonces || {},
            auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
          };
        }
      }
    } catch {}
  }

  private persist(): void {
    try {
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data), "utf8");
      fs.renameSync(tmp, this.filePath);
    } catch {}
  }

  private logAudit(uid: string, deviceId: string, action: string, detail: string): void {
    this.data.auditLogs.push({
      id: crypto.randomUUID(),
      uid,
      deviceId,
      action,
      detail,
      timestamp: Date.now(),
    });
    if (this.data.auditLogs.length > 500) {
      this.data.auditLogs = this.data.auditLogs.slice(-500);
    }
  }

  enrollDevice(params: {
    uid: string;
    deviceId: string;
    deviceName: string;
    deviceType: DeviceType;
    os: string;
    syncPermissions?: Partial<Record<SyncCategory, boolean>>;
    publicKeyJwk?: Record<string, unknown>;
  }): { device: PublicDeviceView; deviceToken: string } {
    const key = `${params.uid}:${params.deviceId}`;
    const now = Date.now();
    const deviceToken = crypto.randomBytes(32).toString("hex");
    const existing = this.data.devices[key];
    const pubJwk = params.publicKeyJwk || existing?.publicKeyJwk;
    const pubFp = pubJwk ? sha256Hex(JSON.stringify(pubJwk)).slice(0, 16) : existing?.publicKeyFingerprint;

    const record: SyncDeviceRecord = {
      deviceId: params.deviceId,
      uid: params.uid,
      deviceName: params.deviceName.trim().slice(0, 80) || "Ayatrisya Device",
      deviceType: params.deviceType,
      os: params.os.trim().slice(0, 60) || "Unknown OS",
      enrolledAt: existing?.enrolledAt || now,
      enrollmentStatus: "active",
      syncPermissions: {
        ...defaultPermissions(),
        ...(existing?.syncPermissions || {}),
        ...(params.syncPermissions || {}),
      },
      lastHeartbeatAt: now,
      lastSyncAt: existing?.lastSyncAt,
      syncInProgress: false,
      deviceTokenHash: sha256Hex(deviceToken),
      publicKeyJwk: pubJwk,
      publicKeyFingerprint: pubFp,
    };

    this.data.devices[key] = record;
    this.logAudit(params.uid, params.deviceId, "device_enrolled", `Enrolled "${record.deviceName}" (${record.os})`);
    this.persist();
    return { device: this.toPublicDevice(record, now), deviceToken };
  }

  authenticateDevice(uid: string, deviceId: string, deviceToken: string): { ok: true; device: SyncDeviceRecord } | { ok: false; status: number; error: string } {
    const key = `${uid}:${deviceId}`;
    const device = this.data.devices[key];
    if (!device) {
      // Check if deviceId belongs to a different account
      const crossAccount = Object.values(this.data.devices).some((d) => d.deviceId === deviceId && d.uid !== uid);
      if (crossAccount) {
        return { ok: false, status: 403, error: "Cross-account device access denied." };
      }
      return { ok: false, status: 401, error: "Device is not enrolled for this account." };
    }
    if (device.enrollmentStatus === "revoked") {
      return { ok: false, status: 403, error: "Device access has been revoked." };
    }
    if (!deviceToken || sha256Hex(deviceToken) !== device.deviceTokenHash) {
      return { ok: false, status: 401, error: "Invalid device authentication token." };
    }
    return { ok: true, device };
  }

  heartbeat(uid: string, deviceId: string, syncInProgress = false, now = Date.now()): PublicDeviceView | null {
    const key = `${uid}:${deviceId}`;
    const device = this.data.devices[key];
    if (!device || device.enrollmentStatus === "revoked") return null;
    device.lastHeartbeatAt = now;
    device.syncInProgress = syncInProgress;
    this.persist();
    return this.toPublicDevice(device, now);
  }

  markOffline(uid: string, deviceId: string): PublicDeviceView | null {
    const key = `${uid}:${deviceId}`;
    const device = this.data.devices[key];
    if (!device) return null;
    device.lastHeartbeatAt = 0;
    device.syncInProgress = false;
    this.persist();
    return this.toPublicDevice(device, Date.now());
  }

  listDevices(uid: string, now = Date.now()): PublicDeviceView[] {
    return Object.values(this.data.devices)
      .filter((d) => d.uid === uid)
      .map((d) => this.toPublicDevice(d, now))
      .sort((a, b) => Number(b.online) - Number(a.online) || b.lastHeartbeatAt - a.lastHeartbeatAt);
  }

  renameDevice(uid: string, targetDeviceId: string, newName: string): PublicDeviceView | null {
    const key = `${uid}:${targetDeviceId}`;
    const device = this.data.devices[key];
    if (!device) return null;
    device.deviceName = newName.trim().slice(0, 80) || device.deviceName;
    this.logAudit(uid, targetDeviceId, "device_renamed", `Renamed device to "${device.deviceName}"`);
    this.persist();
    return this.toPublicDevice(device, Date.now());
  }

  updatePermissions(uid: string, targetDeviceId: string, permissions: Partial<Record<SyncCategory, boolean>>): PublicDeviceView | null {
    const key = `${uid}:${targetDeviceId}`;
    const device = this.data.devices[key];
    if (!device) return null;
    device.syncPermissions = { ...device.syncPermissions, ...permissions };
    this.logAudit(uid, targetDeviceId, "permissions_updated", `Updated sync categories`);
    this.persist();
    return this.toPublicDevice(device, Date.now());
  }

  revokeDevice(uid: string, targetDeviceId: string, remove = false): boolean {
    const key = `${uid}:${targetDeviceId}`;
    const device = this.data.devices[key];
    if (!device) return false;
    if (remove) {
      delete this.data.devices[key];
      this.logAudit(uid, targetDeviceId, "device_removed", `Removed device "${device.deviceName}"`);
    } else {
      device.enrollmentStatus = "revoked";
      device.revokedAt = Date.now();
      device.lastHeartbeatAt = 0;
      device.syncInProgress = false;
      this.logAudit(uid, targetDeviceId, "device_revoked", `Revoked device "${device.deviceName}"`);
    }
    this.persist();
    return true;
  }

  verifyAndRecordNonce(uid: string, nonce: string, timestampMs: number): boolean {
    const now = Date.now();
    if (!nonce || Math.abs(now - timestampMs) > 5 * 60 * 1000) return false;
    const key = `${uid}:${nonce}`;
    if (this.data.usedNonces[key]) return false;
    this.data.usedNonces[key] = now + 10 * 60 * 1000;
    for (const [k, exp] of Object.entries(this.data.usedNonces)) {
      if (exp < now) delete this.data.usedNonces[k];
    }
    return true;
  }

  getManifest(uid: string, categories?: SyncCategory[]): Array<Omit<SyncObjectRecord, "payload">> {
    const allowed = categories ? new Set(categories) : null;
    return Object.values(this.data.objects)
      .filter((o) => o.uid === uid && (!allowed || allowed.has(o.category)))
      .map(({ payload: _p, ...meta }) => meta);
  }

  pullObjects(uid: string, keys: Array<{ category: SyncCategory; objectId: string }>): SyncObjectRecord[] {
    const out: SyncObjectRecord[] = [];
    for (const k of keys) {
      const rec = this.data.objects[`${uid}:${k.category}:${k.objectId}`];
      if (rec) out.push(rec);
    }
    return out;
  }

  pushChanges(params: {
    uid: string;
    deviceId: string;
    changes: Array<{
      category: SyncCategory;
      objectId: string;
      baseVersion: number;
      updatedAt: number;
      deleted?: boolean;
      contentHash: string;
      encrypted: boolean;
      iv?: string;
      payload: unknown;
    }>;
  }): {
    applied: Array<{ category: SyncCategory; objectId: string; version: number; contentHash: string }>;
    conflicts: SyncConflictRecord[];
    rejectedSecrets: string[];
  } {
    const applied: Array<{ category: SyncCategory; objectId: string; version: number; contentHash: string }> = [];
    const conflicts: SyncConflictRecord[] = [];
    const rejectedSecrets: string[] = [];
    const now = Date.now();

    for (const ch of params.changes) {
      if (!ch.encrypted && containsSensitiveSecretKey(ch.payload)) {
        rejectedSecrets.push(`${ch.category}:${ch.objectId}`);
        continue;
      }

      const key = `${params.uid}:${ch.category}:${ch.objectId}`;
      const existing = this.data.objects[key];

      // Idempotent duplicate push
      if (existing && existing.contentHash === ch.contentHash && existing.deleted === Boolean(ch.deleted)) {
        applied.push({
          category: ch.category,
          objectId: ch.objectId,
          version: existing.version,
          contentHash: existing.contentHash,
        });
        continue;
      }

      // Conflict detection: remote changed since client's baseVersion
      if (existing && ch.baseVersion < existing.version && existing.contentHash !== ch.contentHash) {
        if (ch.category === "conversations" && !ch.encrypted && !existing.encrypted && !ch.deleted && !existing.deleted) {
          // Safe deterministic merge for append-only conversation messages
          const merged = mergeConversationPayloads(existing.payload, ch.payload);
          const mergedHash = sha256Hex(JSON.stringify(merged));
          const nextVersion = existing.version + 1;
          this.data.objects[key] = {
            uid: params.uid,
            category: ch.category,
            objectId: ch.objectId,
            version: nextVersion,
            updatedAt: Math.max(now, ch.updatedAt),
            deleted: false,
            contentHash: mergedHash,
            sourceDeviceId: params.deviceId,
            encrypted: false,
            payload: merged,
          };
          applied.push({ category: ch.category, objectId: ch.objectId, version: nextVersion, contentHash: mergedHash });
          continue;
        }

        const conflict: SyncConflictRecord = {
          conflictId: crypto.randomUUID(),
          uid: params.uid,
          category: ch.category,
          objectId: ch.objectId,
          detectedAt: now,
          localVersion: ch.baseVersion,
          remoteVersion: existing.version,
          localDeviceId: params.deviceId,
          localPayload: ch.payload,
          remotePayload: existing.payload,
          localHash: ch.contentHash,
          remoteHash: existing.contentHash,
          resolved: false,
        };
        this.data.conflicts[conflict.conflictId] = conflict;
        conflicts.push(conflict);
        continue;
      }

      const nextVersion = (existing?.version || 0) + 1;
      this.data.objects[key] = {
        uid: params.uid,
        category: ch.category,
        objectId: ch.objectId,
        version: nextVersion,
        updatedAt: Math.max(now, ch.updatedAt),
        deleted: Boolean(ch.deleted),
        deletedAt: ch.deleted ? now : undefined,
        contentHash: ch.contentHash,
        sourceDeviceId: params.deviceId,
        encrypted: ch.encrypted,
        iv: ch.iv,
        payload: ch.payload,
      };
      applied.push({ category: ch.category, objectId: ch.objectId, version: nextVersion, contentHash: ch.contentHash });
    }

    const dev = this.data.devices[`${params.uid}:${params.deviceId}`];
    if (dev) {
      dev.lastSyncAt = now;
      dev.syncInProgress = false;
    }
    this.logAudit(
      params.uid,
      params.deviceId,
      "sync_push",
      `Applied ${applied.length} change(s), ${conflicts.length} conflict(s)`,
    );
    this.persist();
    return { applied, conflicts, rejectedSecrets };
  }

  listConflicts(uid: string): SyncConflictRecord[] {
    return Object.values(this.data.conflicts).filter((c) => c.uid === uid && !c.resolved);
  }

  resolveConflict(
    uid: string,
    deviceId: string,
    conflictId: string,
    resolution: "keep_local" | "keep_remote" | "keep_both",
    mergedPayload?: unknown,
  ): SyncObjectRecord | null {
    const conflict = this.data.conflicts[conflictId];
    if (!conflict || conflict.uid !== uid) return null;
    const key = `${uid}:${conflict.category}:${conflict.objectId}`;
    const existing = this.data.objects[key];
    const now = Date.now();

    if (resolution === "keep_remote" && existing) {
      conflict.resolved = true;
      this.persist();
      return existing;
    }

    const chosenPayload =
      resolution === "keep_both" && mergedPayload !== undefined
        ? mergedPayload
        : resolution === "keep_local"
          ? conflict.localPayload
          : conflict.remotePayload;
    const nextVersion = (existing?.version || conflict.remoteVersion) + 1;
    const contentHash = sha256Hex(JSON.stringify(chosenPayload));
    const updated: SyncObjectRecord = {
      uid,
      category: conflict.category,
      objectId: conflict.objectId,
      version: nextVersion,
      updatedAt: now,
      deleted: false,
      contentHash,
      sourceDeviceId: deviceId,
      encrypted: existing?.encrypted ?? false,
      payload: chosenPayload,
    };
    this.data.objects[key] = updated;
    conflict.resolved = true;
    this.logAudit(uid, deviceId, "conflict_resolved", `Resolved ${conflict.category}:${conflict.objectId} (${resolution})`);
    this.persist();
    return updated;
  }

  initBlobUpload(params: {
    uid: string;
    deviceId: string;
    contentHash: string;
    totalBytes: number;
    totalChunks: number;
    mimeType: string;
    fileName: string;
  }): { deduplicated: boolean; uploadId?: string; receivedChunks: number[] } {
    const existing = this.data.blobs[`${params.uid}:${params.contentHash}`];
    if (existing) {
      return { deduplicated: true, receivedChunks: [] };
    }
    const uploadId = crypto.randomUUID();
    this.data.uploads[uploadId] = {
      uploadId,
      uid: params.uid,
      deviceId: params.deviceId,
      contentHash: params.contentHash,
      totalBytes: params.totalBytes,
      totalChunks: params.totalChunks,
      mimeType: params.mimeType,
      fileName: params.fileName,
      receivedChunks: {},
      createdAt: Date.now(),
      completed: false,
    };
    this.persist();
    return { deduplicated: false, uploadId, receivedChunks: [] };
  }

  uploadBlobChunk(uid: string, uploadId: string, chunkIndex: number, dataBase64: string): { ok: boolean; receivedCount: number; totalChunks: number } {
    const session = this.data.uploads[uploadId];
    if (!session || session.uid !== uid || session.completed) {
      return { ok: false, receivedCount: 0, totalChunks: 0 };
    }
    if (chunkIndex < 0 || chunkIndex >= session.totalChunks) {
      return { ok: false, receivedCount: Object.keys(session.receivedChunks).length, totalChunks: session.totalChunks };
    }
    session.receivedChunks[chunkIndex] = dataBase64;
    this.persist();
    return {
      ok: true,
      receivedCount: Object.keys(session.receivedChunks).length,
      totalChunks: session.totalChunks,
    };
  }

  getBlobUploadStatus(uid: string, uploadId: string): { receivedChunks: number[]; totalChunks: number; completed: boolean } | null {
    const session = this.data.uploads[uploadId];
    if (!session || session.uid !== uid) return null;
    return {
      receivedChunks: Object.keys(session.receivedChunks).map(Number).sort((a, b) => a - b),
      totalChunks: session.totalChunks,
      completed: session.completed,
    };
  }

  completeBlobUpload(uid: string, uploadId: string): { ok: true; contentHash: string } | { ok: false; error: string } {
    const session = this.data.uploads[uploadId];
    if (!session || session.uid !== uid) {
      return { ok: false, error: "Upload session not found." };
    }
    const buffers: Buffer[] = [];
    for (let i = 0; i < session.totalChunks; i++) {
      const chunkB64 = session.receivedChunks[i];
      if (!chunkB64) {
        return { ok: false, error: `Missing chunk ${i} of ${session.totalChunks}.` };
      }
      buffers.push(Buffer.from(chunkB64, "base64"));
    }
    const full = Buffer.concat(buffers);
    const actualHash = sha256Hex(full);
    if (actualHash !== session.contentHash) {
      return { ok: false, error: "Blob integrity verification failed (SHA-256 mismatch)." };
    }
    this.data.blobs[`${uid}:${session.contentHash}`] = {
      uid,
      contentHash: session.contentHash,
      totalBytes: full.length,
      mimeType: session.mimeType,
      fileName: session.fileName,
      dataBase64: full.toString("base64"),
      createdAt: Date.now(),
    };
    session.completed = true;
    delete this.data.uploads[uploadId];
    this.persist();
    return { ok: true, contentHash: session.contentHash };
  }

  getBlob(uid: string, contentHash: string): StoredBlobRecord | null {
    return this.data.blobs[`${uid}:${contentHash}`] || null;
  }

  storeKeyTransfer(envelope: EncryptedKeyTransferEnvelope): boolean {
    const target = this.data.devices[`${envelope.uid}:${envelope.targetDeviceId}`];
    if (!target || target.enrollmentStatus !== "active") return false;
    this.data.keyTransfers[`${envelope.uid}:${envelope.targetDeviceId}`] = envelope;
    this.logAudit(
      envelope.uid,
      envelope.senderDeviceId,
      "key_transfer_sent",
      `Sent encrypted DEK envelope to device ${envelope.targetDeviceId}`,
    );
    this.persist();
    return true;
  }

  consumeKeyTransfer(uid: string, deviceId: string): EncryptedKeyTransferEnvelope | null {
    const key = `${uid}:${deviceId}`;
    const env = this.data.keyTransfers[key];
    if (!env) return null;
    delete this.data.keyTransfers[key];
    this.logAudit(uid, deviceId, "key_transfer_claimed", `Claimed encrypted DEK envelope`);
    this.persist();
    return env;
  }

  getAuditLogs(uid: string): SyncAuditEvent[] {
    return this.data.auditLogs.filter((e) => e.uid === uid).slice(-50).reverse();
  }

  private toPublicDevice(d: SyncDeviceRecord, now: number): PublicDeviceView {
    const online = d.enrollmentStatus === "active" && now - d.lastHeartbeatAt <= PRESENCE_TTL_MS;
    return {
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      deviceType: d.deviceType,
      os: d.os,
      enrolledAt: d.enrolledAt,
      enrollmentStatus: d.enrollmentStatus,
      syncPermissions: d.syncPermissions,
      lastHeartbeatAt: d.lastHeartbeatAt,
      lastSyncAt: d.lastSyncAt,
      online,
      syncAvailable: online && d.enrollmentStatus === "active",
      syncInProgress: online && d.syncInProgress,
      publicKeyJwk: d.publicKeyJwk,
      publicKeyFingerprint: d.publicKeyFingerprint,
    };
  }
}

export const defaultSyncStore = new SyncStore();
