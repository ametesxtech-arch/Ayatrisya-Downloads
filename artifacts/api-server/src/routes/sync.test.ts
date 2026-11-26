import { once } from "node:events";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRESENCE_TTL_MS, SyncStore, sha256Hex } from "../lib/sync-engine/sync-store";
import { createSyncRouter } from "./sync";

vi.mock("jose", () => ({
  createRemoteJWKSet: () => ({}),
  jwtVerify: async (token: string) => {
    if (token === "token-user-a") return { payload: { sub: "user-alpha" } };
    if (token === "token-user-b") return { payload: { sub: "user-beta" } };
    throw new Error("Invalid token");
  },
}));

describe("Ayatrisya Sync — Multi-Device Synchronization, Security & Conflict Tests (A-L)", () => {
  let server: Server | undefined;
  let origin = "";
  let tempDir = "";
  let storeFile = "";
  let store: SyncStore;

  beforeEach(async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("FIREBASE_PROJECT_ID", "ayatrisya-test");
    vi.stubEnv("SESSION_SECRET", "super-secure-secret-key-for-jwt-testing-32-bytes");
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ayatrisya-sync-test-"));
    storeFile = path.join(tempDir, "sync.json");
    store = new SyncStore(storeFile);

    const app = express();
    app.use(express.json({ limit: "10mb" }));
    app.use("/api", createSyncRouter(store));
    server = createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("No server address");
    origin = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    if (server) {
      await once(server.close(), "close");
      server = undefined;
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  async function enroll(token: string, deviceId: string, deviceName: string, osName = "Windows") {
    const res = await fetch(`${origin}/api/sync/devices/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ deviceId, deviceName, deviceType: "laptop", os: osName }),
    });
    expect(res.status).toBe(200);
    return res.json() as Promise<{ device: { deviceId: string; deviceName: string; online: boolean }; deviceToken: string }>;
  }

  it("TEST A & C: Two devices on same account sync conversations (with deterministic merge) and AI memory", async () => {
    const devA = await enroll("token-user-a", "device_laptop_01", "My Laptop", "Windows");
    const devB = await enroll("token-user-a", "device_phone_02", "My Phone", "Android");

    // Device A pushes conversation + memory
    const convPayloadA = {
      conversation: { id: "conv-1", title: "Project Plan", updatedAt: 1000 },
      messages: [{ id: "m1", createdAt: 1000, role: "user", content: "Hello from Laptop" }],
    };
    const memPayload = { kind: "memory", record: { id: "mem-1", text: "User prefers TypeScript", updatedAt: 1001 } };

    const pushA = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
      body: JSON.stringify({
        nonce: "nonce-1",
        timestampMs: Date.now(),
        changes: [
          {
            category: "conversations",
            objectId: "conv-1",
            baseVersion: 0,
            updatedAt: 1000,
            contentHash: sha256Hex(JSON.stringify(convPayloadA)),
            encrypted: false,
            payload: convPayloadA,
          },
          {
            category: "memory",
            objectId: "mem:mem-1",
            baseVersion: 0,
            updatedAt: 1001,
            contentHash: sha256Hex(JSON.stringify(memPayload)),
            encrypted: false,
            payload: memPayload,
          },
        ],
      }),
    });
    expect(pushA.status).toBe(200);
    const pushAData = (await pushA.json()) as any;
    expect(pushAData.applied).toHaveLength(2);

    // Device B appends a message offline (baseVersion: 0) -> should deterministically merge, not overwrite!
    const convPayloadB = {
      conversation: { id: "conv-1", title: "Project Plan", updatedAt: 1005 },
      messages: [{ id: "m2", createdAt: 1005, role: "assistant", content: "Reply on Phone" }],
    };
    const pushB = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devB.device.deviceId,
        "x-ayatrisya-device-token": devB.deviceToken,
      },
      body: JSON.stringify({
        nonce: "nonce-2",
        timestampMs: Date.now(),
        changes: [
          {
            category: "conversations",
            objectId: "conv-1",
            baseVersion: 0,
            updatedAt: 1005,
            contentHash: sha256Hex(JSON.stringify(convPayloadB)),
            encrypted: false,
            payload: convPayloadB,
          },
        ],
      }),
    });
    expect(pushB.status).toBe(200);
    const pushBData = (await pushB.json()) as any;
    expect(pushBData.conflicts).toHaveLength(0);

    // Device B pulls both conversation and memory
    const pullB = await fetch(`${origin}/api/sync/pull`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devB.device.deviceId,
        "x-ayatrisya-device-token": devB.deviceToken,
      },
      body: JSON.stringify({
        keys: [
          { category: "conversations", objectId: "conv-1" },
          { category: "memory", objectId: "mem:mem-1" },
        ],
      }),
    });
    const pullData = (await pullB.json()) as any;
    expect(pullData.records).toHaveLength(2);
    const convRec = pullData.records.find((r: any) => r.category === "conversations");
    expect(convRec.payload.messages.map((m: any) => m.id)).toEqual(["m1", "m2"]);
    const memRec = pullData.records.find((r: any) => r.category === "memory");
    expect(memRec.payload.record.text).toBe("User prefers TypeScript");
  });

  it("TEST B & H: Chunked large-file transfer interrupted, resumed, deduplicated, and retrieved by Device B", async () => {
    const devA = await enroll("token-user-a", "device_laptop_01", "My Laptop");
    const devB = await enroll("token-user-a", "device_phone_02", "My Phone");

    const fileBytes = Buffer.from("A".repeat(400_000), "utf8"); // 400 KB -> 2 chunks
    const contentHash = sha256Hex(fileBytes);
    const chunk0 = fileBytes.subarray(0, 262_144).toString("base64");
    const chunk1 = fileBytes.subarray(262_144).toString("base64");

    // 1. Init chunked upload
    const initRes = await fetch(`${origin}/api/sync/blobs/init`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
      body: JSON.stringify({
        contentHash,
        totalBytes: fileBytes.length,
        totalChunks: 2,
        mimeType: "application/pdf",
        fileName: "report.pdf",
      }),
    });
    const { uploadId, deduplicated } = (await initRes.json()) as any;
    expect(deduplicated).toBe(false);

    // 2. Upload chunk 0, then simulate interruption
    const c0Res = await fetch(`${origin}/api/sync/blobs/${uploadId}/chunk/0`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
      body: JSON.stringify({ dataBase64: chunk0 }),
    });
    expect(c0Res.status).toBe(200);

    // 3. Resume: check status, upload missing chunk 1, complete
    const statusRes = await fetch(`${origin}/api/sync/blobs/${uploadId}/status`, {
      headers: {
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
    });
    const statusData = (await statusRes.json()) as any;
    expect(statusData.receivedChunks).toEqual([0]);

    await fetch(`${origin}/api/sync/blobs/${uploadId}/chunk/1`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
      body: JSON.stringify({ dataBase64: chunk1 }),
    });

    const completeRes = await fetch(`${origin}/api/sync/blobs/${uploadId}/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
      body: "{}",
    });
    expect(completeRes.status).toBe(200);

    // 4. Duplicate check: re-initializing same hash deduplicates immediately
    const dupInit = await fetch(`${origin}/api/sync/blobs/init`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
      body: JSON.stringify({ contentHash, totalBytes: fileBytes.length, totalChunks: 2, mimeType: "application/pdf", fileName: "report.pdf" }),
    });
    expect(((await dupInit.json()) as any).deduplicated).toBe(true);

    // 5. Device B downloads and verifies SHA-256
    const dlRes = await fetch(`${origin}/api/sync/blobs/${contentHash}`, {
      headers: {
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devB.device.deviceId,
        "x-ayatrisya-device-token": devB.deviceToken,
      },
    });
    expect(dlRes.status).toBe(200);
    const dlBlob = (await dlRes.json()) as any;
    expect(sha256Hex(Buffer.from(dlBlob.dataBase64, "base64"))).toBe(contentHash);
  });

  it("TEST G: Conflicting offline edits to same project file are detected and preserved for explicit resolution", async () => {
    const devA = await enroll("token-user-a", "device_laptop_01", "My Laptop");
    const devB = await enroll("token-user-a", "device_phone_02", "My Phone");

    const v1 = { kind: "projectItem", record: { id: "file-app", content: "console.log('v1')" } };
    await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
      body: JSON.stringify({
        nonce: "n-proj-1",
        timestampMs: Date.now(),
        changes: [
          {
            category: "projects",
            objectId: "item:file-app",
            baseVersion: 0,
            updatedAt: 2000,
            contentHash: sha256Hex(JSON.stringify(v1)),
            encrypted: false,
            payload: v1,
          },
        ],
      }),
    });

    // Device B pushes conflicting edit with stale baseVersion: 0
    const vB = { kind: "projectItem", record: { id: "file-app", content: "console.log('edit B')" } };
    const conflictPush = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devB.device.deviceId,
        "x-ayatrisya-device-token": devB.deviceToken,
      },
      body: JSON.stringify({
        nonce: "n-proj-2",
        timestampMs: Date.now(),
        changes: [
          {
            category: "projects",
            objectId: "item:file-app",
            baseVersion: 0,
            updatedAt: 2100,
            contentHash: sha256Hex(JSON.stringify(vB)),
            encrypted: false,
            payload: vB,
          },
        ],
      }),
    });
    const cData = (await conflictPush.json()) as any;
    expect(cData.conflicts).toHaveLength(1);
    const conflictId = cData.conflicts[0].conflictId;

    // Resolve explicitly by keeping local (Device B) version
    const resRes = await fetch(`${origin}/api/sync/conflicts/${conflictId}/resolve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devB.device.deviceId,
        "x-ayatrisya-device-token": devB.deviceToken,
      },
      body: JSON.stringify({ resolution: "keep_local" }),
    });
    expect(resRes.status).toBe(200);
    const resolved = (await resRes.json()) as any;
    expect(resolved.record.payload.record.content).toBe("console.log('edit B')");
  });

  it("TEST E, I, J, K, L: Presence expiration, device revocation, cross-account isolation, replay protection, secret scrubbing, and restart persistence", async () => {
    const devA = await enroll("token-user-a", "device_laptop_01", "My Laptop");
    const devB = await enroll("token-user-a", "device_desktop_02", "My Desktop");
    const devOther = await enroll("token-user-b", "device_other_99", "Other User Device");

    // TEST L: Heartbeat TTL expiration marks device offline
    const futureDevices = store.listDevices("user-alpha", Date.now() + PRESENCE_TTL_MS + 5000);
    expect(futureDevices.every((d) => d.online === false)).toBe(true);

    // Explicit offline signal
    await fetch(`${origin}/api/sync/presence/offline`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devB.device.deviceId,
        "x-ayatrisya-device-token": devB.deviceToken,
      },
      body: "{}",
    });
    const listAfterOffline = store.listDevices("user-alpha");
    expect(listAfterOffline.find((d) => d.deviceId === devB.device.deviceId)?.online).toBe(false);

    // TEST J: Cross-account access rejected (User B tries to use User A's deviceId or read User A's manifest)
    const crossRes = await fetch(`${origin}/api/sync/manifest`, {
      headers: {
        Authorization: "Bearer token-user-b",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
    });
    expect(crossRes.status).toBe(403);
    expect(store.listDevices("user-beta").some((d) => d.deviceId === devA.device.deviceId)).toBe(false);
    expect(devOther.device.deviceId).toBe("device_other_99");

    // TEST I: Revoke Device A -> subsequent sync push/heartbeat returns 403
    const revRes = await fetch(`${origin}/api/sync/devices/${devA.device.deviceId}/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-user-a" },
      body: JSON.stringify({ remove: false }),
    });
    expect(revRes.status).toBe(200);

    const revokedPush = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
      body: JSON.stringify({ nonce: "n-rev", timestampMs: Date.now(), changes: [] }),
    });
    expect(revokedPush.status).toBe(403);

    // Replay protection & secret rejection on active Device B
    const ts = Date.now();
    const secretPush = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devB.device.deviceId,
        "x-ayatrisya-device-token": devB.deviceToken,
      },
      body: JSON.stringify({
        nonce: "n-unique-1",
        timestampMs: ts,
        changes: [
          {
            category: "preferences",
            objectId: "pref-1",
            baseVersion: 0,
            updatedAt: ts,
            contentHash: "abc",
            encrypted: false,
            payload: { theme: "dark", apiKey: "sk-secret-must-not-sync" },
          },
        ],
      }),
    });
    expect(secretPush.status).toBe(200);
    expect(((await secretPush.json()) as any).rejectedSecrets).toContain("preferences:pref-1");

    // Replay same nonce -> 409
    const replayPush = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devB.device.deviceId,
        "x-ayatrisya-device-token": devB.deviceToken,
      },
      body: JSON.stringify({ nonce: "n-unique-1", timestampMs: ts, changes: [] }),
    });
    expect(replayPush.status).toBe(409);

    // TEST K: Simulate server restart by reloading SyncStore from disk
    const restartedStore = new SyncStore(storeFile);
    expect(restartedStore.listDevices("user-alpha")).toHaveLength(2);
    expect(restartedStore.listDevices("user-alpha").find((d) => d.deviceId === devA.device.deviceId)?.enrollmentStatus).toBe("revoked");
  });

  it("3-Device Sync, ECDH Key Transfer Inbox, and 2,000-Message Performance Measurement", async () => {
    const devA = await enroll("token-user-a", "device_laptop_01", "Laptop A", "Windows");
    const devB = await enroll("token-user-a", "device_phone_02", "Phone B", "Android");
    const devC = await enroll("token-user-a", "device_tablet_03", "Tablet C", "iPadOS");

    // Key transfer envelope from Laptop A to Tablet C (ciphertext only; server never sees plaintext DEK)
    const ktRes = await fetch(`${origin}/api/sync/keys/transfer`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
      body: JSON.stringify({
        targetDeviceId: devC.device.deviceId,
        senderPublicKeyJwk: { kty: "EC", crv: "P-256", x: "abc", y: "def" },
        iv: "iv123",
        wrappedDekBase64: "wrappedCiphertext",
      }),
    });
    expect(ktRes.status).toBe(200);

    const pendingRes = await fetch(`${origin}/api/sync/keys/pending`, {
      headers: {
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devC.device.deviceId,
        "x-ayatrisya-device-token": devC.deviceToken,
      },
    });
    const pendingData = (await pendingRes.json()) as any;
    expect(pendingData.envelope?.wrappedDekBase64).toBe("wrappedCiphertext");

    // Push 2,000 messages and measure real elapsed time
    const messages = Array.from({ length: 2000 }, (_, i) => ({
      id: `msg-${i}`,
      createdAt: 10_000 + i,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Benchmark message ${i} across multi-device sync.`,
    }));
    const largeConv = { conversation: { id: "conv-2k", title: "2K Benchmark", updatedAt: 99_999 }, messages };
    const t0 = performance.now();
    const pushRes = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devA.device.deviceId,
        "x-ayatrisya-device-token": devA.deviceToken,
      },
      body: JSON.stringify({
        nonce: "n-2k",
        timestampMs: Date.now(),
        changes: [
          {
            category: "conversations",
            objectId: "conv-2k",
            baseVersion: 0,
            updatedAt: 99_999,
            contentHash: sha256Hex(JSON.stringify(largeConv)),
            encrypted: false,
            payload: largeConv,
          },
        ],
      }),
    });
    expect(pushRes.status).toBe(200);
    const manifestRes = await fetch(`${origin}/api/sync/manifest`, {
      headers: {
        Authorization: "Bearer token-user-a",
        "x-ayatrisya-device-id": devB.device.deviceId,
        "x-ayatrisya-device-token": devB.deviceToken,
      },
    });
    expect(manifestRes.status).toBe(200);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(5000);
  });
});
