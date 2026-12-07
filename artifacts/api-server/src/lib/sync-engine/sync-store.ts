import crypto from "node:crypto";
import { EventEmitter } from "node:events";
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
  seq: number;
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
  nextSeq?: number;
  devices: Record<string, SyncDeviceRecord>; // `${uid}:${deviceId}`
  objects: Record<string, SyncObjectRecord>; // `${uid}:${category}:${objectId}`
  blobs: Record<string, StoredBlobRecord>; // `${uid}:${contentHash}`
  uploads: Record<string, ChunkedBlobSession>; // uploadId
  conflicts: Record<string, SyncConflictRecord>; // conflictId
  keyTransfers: Record<string, EncryptedKeyTransferEnvelope>; // `${uid}:${targetDeviceId}`
  usedNonces: Record<string, number>; // `${uid}:${nonce}` -> expiresAt
  usedOpIds?: Record<string, { category: SyncCategory; objectId: string; version: number; contentHash: string; expiresAt: number }>;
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
  private emitter = new EventEmitter();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private persistInFlight: Promise<void> | null = null;
  private persistQueued = false;
  private nextSeq = 1;

  // Secondary in-memory indexes for O(k_user) lookups instead of O(N_total) scans
  private devicesByUid = new Map<string, Set<string>>();
  private objectsByUid = new Map<string, Set<string>>();
  private conflictsByUid = new Map<string, Set<string>>();

  private data: SyncStoreSchema = {
    version: 1,
    nextSeq: 1,
    devices: {},
    objects: {},
    blobs: {},
    uploads: {},
    conflicts: {},
    keyTransfers: {},
    usedNonces: {},
    usedOpIds: {},
    auditLogs: [],
  };

  constructor(customPath?: string) {
    this.emitter.setMaxListeners(200);
    const dataDir = customPath ? path.dirname(customPath) : path.resolve(process.cwd(), "data");
    if (!fs.existsSync(dataDir)) {
      try {
        fs.mkdirSync(dataDir, { recursive: true });
      } catch {}
    }
    this.filePath = customPath || path.resolve(dataDir, "ayatrisya-sync.json");
    this.load();
  }

  subscribeUid(uid: string, listener: (event: { type: string; sourceDeviceId?: string; latestSeq: number; timestamp: number }) => void): () => void {
    const channel = `uid:${uid}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  private emitUidEvent(uid: string, type: string, sourceDeviceId?: string): void {
    this.emitter.emit(`uid:${uid}`, {
      type,
      sourceDeviceId,
      latestSeq: this.nextSeq - 1,
      timestamp: Date.now(),
    });
  }

  private rebuildIndexes(): void {
    this.devicesByUid.clear();
    this.objectsByUid.clear();
    this.conflictsByUid.clear();
    let maxSeq = this.data.nextSeq ? Number(this.data.nextSeq) - 1 : 0;

    for (const [key, dev] of Object.entries(this.data.devices)) {
      let set = this.devicesByUid.get(dev.uid);
      if (!set) {
        set = new Set();
        this.devicesByUid.set(dev.uid, set);
      }
      set.add(key);
    }
    for (const [key, obj] of Object.entries(this.data.objects)) {
      if (typeof obj.seq !== "number") obj.seq = ++maxSeq;
      if (obj.seq > maxSeq) maxSeq = obj.seq;
      let set = this.objectsByUid.get(obj.uid);
      if (!set) {
        set = new Set();
        this.objectsByUid.set(obj.uid, set);
      }
      set.add(key);
    }
    for (const [key, c] of Object.entries(this.data.conflicts)) {
      let set = this.conflictsByUid.get(c.uid);
      if (!set) {
        set = new Set();
        this.conflictsByUid.set(c.uid, set);
      }
      set.add(key);
    }
    this.nextSeq = Math.max(1, maxSeq + 1);
    this.data.nextSeq = this.nextSeq;
  }

  private indexDevice(key: string, uid: string): void {
    let set = this.devicesByUid.get(uid);
    if (!set) {
      set = new Set();
      this.devicesByUid.set(uid, set);
    }
    set.add(key);
  }

  private indexObject(key: string, uid: string): void {
    let set = this.objectsByUid.get(uid);
    if (!set) {
      set = new Set();
      this.objectsByUid.set(uid, set);
    }
    set.add(key);
  }

  private indexConflict(key: string, uid: string): void {
    let set = this.conflictsByUid.get(uid);
    if (!set) {
      set = new Set();
      this.conflictsByUid.set(uid, set);
    }
    set.add(key);
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          this.data = {
            version: 1,
            nextSeq: typeof parsed.nextSeq === "number" ? parsed.nextSeq : 1,
            devices: parsed.devices || {},
            objects: parsed.objects || {},
            blobs: parsed.blobs || {},
            uploads: parsed.uploads || {},
            conflicts: parsed.conflicts || {},
            keyTransfers: parsed.keyTransfers || {},
            usedNonces: parsed.usedNonces || {},
            usedOpIds: parsed.usedOpIds || {},
            auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
          };
        }
      }
    } catch {}
    this.rebuildIndexes();
  }

  private async writeSnapshotAsync(): Promise<void> {
    if (this.persistInFlight) {
      this.persistQueued = true;
      return this.persistInFlight;
    }
    this.data.nextSeq = this.nextSeq;
    const payload = JSON.stringify(this.data);
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    this.persistInFlight = (async () => {
      try {
        await fs.promises.writeFile(tmp, payload, "utf8");
        await fs.promises.rename(tmp, this.filePath);
      } catch {
      } finally {
        this.persistInFlight = null;
        if (this.persistQueued) {
          this.persistQueued = false;
          void this.writeSnapshotAsync();
        }
      }
    })();
    return this.persistInFlight;
  }

  private persist(immediate = false): void {
    this.data.nextSeq = this.nextSeq;
    if (immediate) {
      if (this.persistTimer) {
        clearTimeout(this.persistTimer);
        this.persistTimer = null;
      }
      try {
        const tmp = `${this.filePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(this.data), "utf8");
        fs.renameSync(tmp, this.filePath);
      } catch {}
      return;
    }
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.writeSnapshotAsync();
    }, 100);
    if (typeof (this.persistTimer as any)?.unref === "function") {
      (this.persistTimer as any).unref();
    }
  }

  async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    await this.writeSnapshotAsync();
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
    this.indexDevice(key, params.uid);
    this.logAudit(params.uid, params.deviceId, "device_enrolled", `Enrolled "${record.deviceName}" (${record.os})`);
    this.persist(true);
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
    const keys = this.devicesByUid.get(uid);
    if (!keys || keys.size === 0) return [];
    const list: PublicDeviceView[] = [];
    for (const key of keys) {
      const d = this.data.devices[key];
      if (d) list.push(this.toPublicDevice(d, now));
    }
    return list.sort((a, b) => Number(b.online) - Number(a.online) || b.lastHeartbeatAt - a.lastHeartbeatAt);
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
      this.devicesByUid.get(uid)?.delete(key);
      this.logAudit(uid, targetDeviceId, "device_removed", `Removed device "${device.deviceName}"`);
    } else {
      device.enrollmentStatus = "revoked";
      device.revokedAt = Date.now();
      device.lastHeartbeatAt = 0;
      device.syncInProgress = false;
      this.logAudit(uid, targetDeviceId, "device_revoked", `Revoked device "${device.deviceName}"`);
    }
    this.persist(true);
    this.emitUidEvent(uid, "device_revoked", targetDeviceId);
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

  getLatestSeq(uid: string): number {
    const keys = this.objectsByUid.get(uid);
    if (!keys || keys.size === 0) return 0;
    let latest = 0;
    for (const key of keys) {
      const obj = this.data.objects[key];
      if (obj && obj.seq > latest) latest = obj.seq;
    }
    return latest;
  }

  getManifest(
    uid: string,
    categories?: SyncCategory[],
    sinceSeq?: number,
  ): Array<Omit<SyncObjectRecord, "payload">> {
    const allowed = categories ? new Set(categories) : null;
    const keys = this.objectsByUid.get(uid);
    if (!keys || keys.size === 0) return [];
    const out: Array<Omit<SyncObjectRecord, "payload">> = [];
    for (const key of keys) {
      const o = this.data.objects[key];
      if (!o) continue;
      if (allowed && !allowed.has(o.category)) continue;
      if (typeof sinceSeq === "number" && sinceSeq >= 0 && o.seq <= sinceSeq) continue;
      const { payload: _p, ...meta } = o;
      out.push(meta);
    }
    return out;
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
      opId?: string;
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
    applied: Array<{ category: SyncCategory; objectId: string; version: number; seq: number; contentHash: string; opId?: string }>;
    conflicts: SyncConflictRecord[];
    rejectedSecrets: string[];
    latestSeq: number;
  } {
    const applied: Array<{ category: SyncCategory; objectId: string; version: number; seq: number; contentHash: string; opId?: string }> = [];
    const conflicts: SyncConflictRecord[] = [];
    const rejectedSecrets: string[] = [];
    const now = Date.now();
    if (!this.data.usedOpIds) this.data.usedOpIds = {};

    // Prune expired opIds periodically
    for (const [opKey, entry] of Object.entries(this.data.usedOpIds)) {
      if (entry.expiresAt < now) delete this.data.usedOpIds[opKey];
    }

    for (const ch of params.changes) {
      if (ch.opId) {
        const opKey = `${params.uid}:${params.deviceId}:${ch.opId}`;
        const prevOp = this.data.usedOpIds[opKey];
        if (prevOp) {
          const existingObj = this.data.objects[`${params.uid}:${prevOp.category}:${prevOp.objectId}`];
          applied.push({
            category: prevOp.category,
            objectId: prevOp.objectId,
            version: existingObj?.version ?? prevOp.version,
            seq: existingObj?.seq ?? 0,
            contentHash: prevOp.contentHash,
            opId: ch.opId,
          });
          continue;
        }
      }

      if (!ch.encrypted && containsSensitiveSecretKey(ch.payload)) {
        rejectedSecrets.push(`${ch.category}:${ch.objectId}`);
        continue;
      }

      const key = `${params.uid}:${ch.category}:${ch.objectId}`;
      const existing = this.data.objects[key];

      // Idempotent duplicate push
      if (existing && existing.contentHash === ch.contentHash && existing.deleted === Boolean(ch.deleted)) {
        if (ch.opId) {
          this.data.usedOpIds[`${params.uid}:${params.deviceId}:${ch.opId}`] = {
            category: ch.category,
            objectId: ch.objectId,
            version: existing.version,
            contentHash: existing.contentHash,
            expiresAt: now + 24 * 60 * 60 * 1000,
          };
        }
        applied.push({
          category: ch.category,
          objectId: ch.objectId,
          version: existing.version,
          seq: existing.seq,
          contentHash: existing.contentHash,
          opId: ch.opId,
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
          const nextObjSeq = this.nextSeq++;
          this.data.objects[key] = {
            uid: params.uid,
            category: ch.category,
            objectId: ch.objectId,
            version: nextVersion,
            seq: nextObjSeq,
            updatedAt: Math.max(now, ch.updatedAt),
            deleted: false,
            contentHash: mergedHash,
            sourceDeviceId: params.deviceId,
            encrypted: false,
            payload: merged,
          };
          this.indexObject(key, params.uid);
          if (ch.opId) {
            this.data.usedOpIds[`${params.uid}:${params.deviceId}:${ch.opId}`] = {
              category: ch.category,
              objectId: ch.objectId,
              version: nextVersion,
              contentHash: mergedHash,
              expiresAt: now + 24 * 60 * 60 * 1000,
            };
          }
          applied.push({ category: ch.category, objectId: ch.objectId, version: nextVersion, seq: nextObjSeq, contentHash: mergedHash, opId: ch.opId });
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
        this.indexConflict(conflict.conflictId, params.uid);
        conflicts.push(conflict);
        continue;
      }

      const nextVersion = (existing?.version || 0) + 1;
      const nextObjSeq = this.nextSeq++;
      this.data.objects[key] = {
        uid: params.uid,
        category: ch.category,
        objectId: ch.objectId,
        version: nextVersion,
        seq: nextObjSeq,
        updatedAt: Math.max(now, ch.updatedAt),
        deleted: Boolean(ch.deleted),
        deletedAt: ch.deleted ? now : undefined,
        contentHash: ch.contentHash,
        sourceDeviceId: params.deviceId,
        encrypted: ch.encrypted,
        iv: ch.iv,
        payload: ch.payload,
      };
      this.indexObject(key, params.uid);
      if (ch.opId) {
        this.data.usedOpIds[`${params.uid}:${params.deviceId}:${ch.opId}`] = {
          category: ch.category,
          objectId: ch.objectId,
          version: nextVersion,
          contentHash: ch.contentHash,
          expiresAt: now + 24 * 60 * 60 * 1000,
        };
      }
      applied.push({ category: ch.category, objectId: ch.objectId, version: nextVersion, seq: nextObjSeq, contentHash: ch.contentHash, opId: ch.opId });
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
    this.persist(true);
    if (applied.length > 0) {
      this.emitUidEvent(params.uid, "sync_delta", params.deviceId);
    }
    return { applied, conflicts, rejectedSecrets, latestSeq: this.getLatestSeq(params.uid) };
  }

  listConflicts(uid: string): SyncConflictRecord[] {
    const keys = this.conflictsByUid.get(uid);
    if (!keys || keys.size === 0) return [];
    const out: SyncConflictRecord[] = [];
    for (const id of keys) {
      const c = this.data.conflicts[id];
      if (c && !c.resolved) out.push(c);
    }
    return out;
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
      seq: this.nextSeq++,
      updatedAt: now,
      deleted: false,
      contentHash,
      sourceDeviceId: deviceId,
      encrypted: existing?.encrypted ?? false,
      payload: chosenPayload,
    };
    this.data.objects[key] = updated;
    this.indexObject(key, uid);
    conflict.resolved = true;
    this.logAudit(uid, deviceId, "conflict_resolved", `Resolved ${conflict.category}:${conflict.objectId} (${resolution})`);
    this.persist(true);
    this.emitUidEvent(uid, "sync_delta", deviceId);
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
