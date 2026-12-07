import { once } from "node:events";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SyncStore, sha256Hex } from "../lib/sync-engine/sync-store";
import { createSyncRouter } from "./sync";

let authExpired = false;

vi.mock("jose", () => ({
  createRemoteJWKSet: () => ({}),
  jwtVerify: async (token: string) => {
    if (authExpired || token === "expired-token") throw new Error("Token expired");
    if (token === "token-user-a") return { payload: { sub: "user-alpha" } };
    if (token === "token-user-b") return { payload: { sub: "user-beta" } };
    throw new Error("Invalid token");
  },
}));

describe("Ayatrisya Sync Engine — 10-Scenario Multi-Device Reliability & Performance Suite", () => {
  let server: Server | undefined;
  let origin = "";
  let tempDir = "";
  let storeFile = "";
  let store: SyncStore;

  beforeEach(async () => {
    authExpired = false;
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("FIREBASE_PROJECT_ID", "ayatrisya-test");
    vi.stubEnv("SESSION_SECRET", "super-secure-secret-key-for-jwt-testing-32-bytes");
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ayatrisya-sync-rel-"));
    storeFile = path.join(tempDir, "sync.json");
    store = new SyncStore(storeFile);

    const app = express();
    app.use(express.json({ limit: "25mb" }));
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

  async function enroll(token: string, deviceId: string, deviceName: string) {
    const res = await fetch(`${origin}/api/sync/devices/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ deviceId, deviceName, deviceType: "laptop", os: "Windows" }),
    });
    expect(res.status).toBe(200);
    return res.json() as Promise<{ device: { deviceId: string }; deviceToken: string }>;
  }

  function authHeaders(token: string, dev: { device: { deviceId: string }; deviceToken: string }) {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "x-ayatrisya-device-id": dev.device.deviceId,
      "x-ayatrisya-device-token": dev.deviceToken,
    };
  }

  it("1 & 2 & 3: Two devices online, one offline then reconnecting hours later via delta sinceSeq + tombstones", async () => {
    const devA = await enroll("token-user-a", "dev_online_A1", "Laptop A");
    const devB = await enroll("token-user-a", "dev_offline_B2", "Phone B");

    // Device A pushes 2 objects while B is online, then B records latestSeq
    const p1 = { kind: "memory", record: { id: "m1", content: "Initial memory", updatedAt: 1000 } };
    const p2 = { kind: "memory", record: { id: "m2", content: "To be deleted", updatedAt: 1001 } };
    const push1 = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: authHeaders("token-user-a", devA),
      body: JSON.stringify({
        nonce: "n1",
        timestampMs: Date.now(),
        changes: [
          { opId: "op1", category: "memory", objectId: "mem:m1", baseVersion: 0, updatedAt: 1000, contentHash: sha256Hex(JSON.stringify(p1)), encrypted: false, payload: p1 },
          { opId: "op2", category: "memory", objectId: "mem:m2", baseVersion: 0, updatedAt: 1001, contentHash: sha256Hex(JSON.stringify(p2)), encrypted: false, payload: p2 },
        ],
      }),
    });
    const d1 = (await push1.json()) as any;
    expect(d1.applied).toHaveLength(2);
    const seqAtB = d1.latestSeq;

    // Device B goes offline for hours; Device A adds m3 and deletes m2
    const p3 = { kind: "memory", record: { id: "m3", content: "Added hours later", updatedAt: Date.now() } };
    await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: authHeaders("token-user-a", devA),
      body: JSON.stringify({
        nonce: "n2",
        timestampMs: Date.now(),
        changes: [
          { opId: "op3", category: "memory", objectId: "mem:m3", baseVersion: 0, updatedAt: Date.now(), contentHash: sha256Hex(JSON.stringify(p3)), encrypted: false, payload: p3 },
          { opId: "op4", category: "memory", objectId: "mem:m2", baseVersion: 1, updatedAt: Date.now(), deleted: true, contentHash: sha256Hex("deleted:m2"), encrypted: false, payload: { deleted: true } },
        ],
      }),
    });

    // Device B reconnects and asks for delta manifest ?sinceSeq=seqAtB
    const deltaRes = await fetch(`${origin}/api/sync/manifest?sinceSeq=${seqAtB}`, {
      headers: authHeaders("token-user-a", devB),
    });
    const deltaData = (await deltaRes.json()) as any;
    expect(deltaData.delta).toBe(true);
    expect(deltaData.items).toHaveLength(2);
    const ids = deltaData.items.map((x: any) => x.objectId).sort();
    expect(ids).toEqual(["mem:m2", "mem:m3"]);
    expect(deltaData.items.find((x: any) => x.objectId === "mem:m2").deleted).toBe(true);
  });

  it("4: Simultaneous editing on two devices detects conflict without silent overwrite", async () => {
    const devA = await enroll("token-user-a", "dev_edit_A1", "Desktop A");
    const devB = await enroll("token-user-a", "dev_edit_B2", "Tablet B");

    const basePayload = { kind: "memory", record: { id: "shared-1", content: "v1" } };
    await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: authHeaders("token-user-a", devA),
      body: JSON.stringify({
        nonce: "n-base",
        timestampMs: Date.now(),
        changes: [{ opId: "op-base", category: "memory", objectId: "mem:shared-1", baseVersion: 0, updatedAt: 1000, contentHash: sha256Hex(JSON.stringify(basePayload)), encrypted: false, payload: basePayload }],
      }),
    });

    // Device A updates from baseVersion 1 -> becomes version 2
    const editA = { kind: "memory", record: { id: "shared-1", content: "v2-from-A" } };
    const rA = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: authHeaders("token-user-a", devA),
      body: JSON.stringify({
        nonce: "n-edA",
        timestampMs: Date.now(),
        changes: [{ opId: "op-edA", category: "memory", objectId: "mem:shared-1", baseVersion: 1, updatedAt: 2000, contentHash: sha256Hex(JSON.stringify(editA)), encrypted: false, payload: editA }],
      }),
    });
    expect(((await rA.json()) as any).applied).toHaveLength(1);

    // Device B simultaneously edits based on stale baseVersion 1 -> must raise conflict, not overwrite A
    const editB = { kind: "memory", record: { id: "shared-1", content: "v2-from-B" } };
    const rB = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: authHeaders("token-user-a", devB),
      body: JSON.stringify({
        nonce: "n-edB",
        timestampMs: Date.now(),
        changes: [{ opId: "op-edB", category: "memory", objectId: "mem:shared-1", baseVersion: 1, updatedAt: 2005, contentHash: sha256Hex(JSON.stringify(editB)), encrypted: false, payload: editB }],
      }),
    });
    const dB = (await rB.json()) as any;
    expect(dB.applied).toHaveLength(0);
    expect(dB.conflicts).toHaveLength(1);
    expect(dB.conflicts[0].remoteVersion).toBe(2);
  });

  it("5 & 6: Large conversation (250 messages) & multiple rapid updates + SSE notification", async () => {
    const devA = await enroll("token-user-a", "dev_large_A1", "Desktop A");
    const devB = await enroll("token-user-a", "dev_large_B2", "Phone B");

    const receivedSse: any[] = [];
    const unsub = store.subscribeUid("user-alpha", (ev) => receivedSse.push(ev));

    const messages = Array.from({ length: 250 }, (_, i) => ({
      id: `msg-${i}`,
      createdAt: 1000 + i,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Message #${i} payload `.repeat(10),
    }));
    const largeConv = { conversation: { id: "conv-large", title: "Large Thread", updatedAt: 5000 }, messages };

    const t0 = performance.now();
    const res = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: authHeaders("token-user-a", devA),
      body: JSON.stringify({
        nonce: "n-large",
        timestampMs: Date.now(),
        changes: [{ opId: "op-large", category: "conversations", objectId: "conv-large", baseVersion: 0, updatedAt: 5000, contentHash: sha256Hex(JSON.stringify(largeConv)), encrypted: false, payload: largeConv }],
      }),
    });
    expect(res.status).toBe(200);
    const pushMs = performance.now() - t0;
    expect(pushMs).toBeLessThan(1000);
    expect(receivedSse.length).toBe(1);
    expect(receivedSse[0].type).toBe("sync_delta");
    unsub();

    // Multiple rapid updates from Device B
    for (let k = 1; k <= 10; k++) {
      const rapid = { kind: "memory", record: { id: `rapid-${k}`, content: `Rapid ${k}` } };
      const r = await fetch(`${origin}/api/sync/push`, {
        method: "POST",
        headers: authHeaders("token-user-a", devB),
        body: JSON.stringify({
          nonce: `n-rapid-${k}`,
          timestampMs: Date.now(),
          changes: [{ opId: `op-rapid-${k}`, category: "memory", objectId: `mem:rapid-${k}`, baseVersion: 0, updatedAt: 6000 + k, contentHash: sha256Hex(JSON.stringify(rapid)), encrypted: false, payload: rapid }],
        }),
      });
      expect(r.status).toBe(200);
    }
    expect(store.getManifest("user-alpha")).toHaveLength(11);
  });

  it("7 & 8 & 9 & 10: Restart persistence, auth expiration (401), server reload, and duplicate opId idempotency", async () => {
    const devA = await enroll("token-user-a", "dev_restart_A1", "Desktop A");
    const payload = { kind: "memory", record: { id: "persist-1", content: "Survives restart" } };
    const hash = sha256Hex(JSON.stringify(payload));

    // Push with opId
    const first = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: authHeaders("token-user-a", devA),
      body: JSON.stringify({
        nonce: "n-p1",
        timestampMs: Date.now(),
        changes: [{ opId: "op-idempotent-1", category: "memory", objectId: "mem:persist-1", baseVersion: 0, updatedAt: 1000, contentHash: hash, encrypted: false, payload }],
      }),
    });
    expect(first.status).toBe(200);
    const firstData = (await first.json()) as any;
    expect(firstData.applied[0].version).toBe(1);

    // Duplicate retry with different nonce but SAME opId -> idempotent, version stays 1
    const dup = await fetch(`${origin}/api/sync/push`, {
      method: "POST",
      headers: authHeaders("token-user-a", devA),
      body: JSON.stringify({
        nonce: "n-p1-retry",
        timestampMs: Date.now(),
        changes: [{ opId: "op-idempotent-1", category: "memory", objectId: "mem:persist-1", baseVersion: 0, updatedAt: 1000, contentHash: hash, encrypted: false, payload }],
      }),
    });
    expect(dup.status).toBe(200);
    const dupData = (await dup.json()) as any;
    expect(dupData.applied[0].version).toBe(1);

    // Simulate server restart by flushing & loading a fresh SyncStore from the same disk file
    await store.flush();
    const restartedStore = new SyncStore(storeFile);
    const itemsAfterRestart = restartedStore.getManifest("user-alpha");
    expect(itemsAfterRestart).toHaveLength(1);
    expect(itemsAfterRestart[0].objectId).toBe("mem:persist-1");

    // Simulate auth expiration -> 401
    authExpired = true;
    const expiredRes = await fetch(`${origin}/api/sync/manifest`, {
      headers: authHeaders("expired-token", devA),
    });
    expect(expiredRes.status).toBe(401);
  });
});
