import { openLocalDatabase } from '@/storage/database';
import {
  decryptSyncPayload,
  encryptSyncPayload,
  getOrCreateDeviceKeyPair,
  getOrCreateLocalSyncKey,
  hasLocalSyncKey,
  sha256HexClient,
  unwrapDekFromPeerDevice,
  wrapDekForPeerDevice,
} from './sync-crypto';
import type {
  DeviceType,
  SyncCategory,
  SyncConfig,
  SyncConflict,
  SyncDevice,
  SyncHistoryEntry,
  TransferProgress,
} from './sync-types';

const CONFIG_KEY_PREFIX = 'ayatrisya:sync:config:';
const DEVICE_KEY_PREFIX = 'ayatrisya:sync:device:';
const HISTORY_KEY_PREFIX = 'ayatrisya:sync:history:';
const CHUNK_SIZE_BYTES = 256 * 1024; // 256 KB chunks

const SECRET_KEY_RE = /(api[_-]?key|secret|password|passwd|private[_-]?key|access[_-]?token|refresh[_-]?token)/i;

export function stripSensitiveFields(val: unknown): unknown {
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(stripSensitiveFields);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (SECRET_KEY_RE.test(k)) continue;
    out[k] = stripSensitiveFields(v);
  }
  return out;
}

export function detectDeviceProfile(): { deviceName: string; deviceType: DeviceType; os: string } {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const platform = typeof navigator !== 'undefined' ? navigator.platform || '' : '';
  let os = 'Unknown OS';
  if (/Windows/i.test(ua) || /Win/i.test(platform)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let deviceType: DeviceType = 'desktop';
  if (/iPhone|Android.*Mobile/i.test(ua)) deviceType = 'mobile';
  else if (/iPad|Android(?!.*Mobile)|Tablet/i.test(ua)) deviceType = 'tablet';
  else if (typeof window !== 'undefined' && (window as unknown as { __AYATRISYA_DESKTOP__?: unknown }).__AYATRISYA_DESKTOP__) {
    deviceType = 'desktop';
  } else if (os === 'macOS' || os === 'Windows' || os === 'Linux') {
    deviceType = 'laptop';
  }

  const label = deviceType === 'mobile' ? 'Phone' : deviceType === 'tablet' ? 'Tablet' : deviceType === 'laptop' ? 'Laptop' : 'Desktop';
  return {
    deviceName: `My ${os} ${label}`,
    deviceType,
    os,
  };
}

export function defaultSyncConfig(): SyncConfig {
  return {
    autoSyncEnabled: false, // Must never activate without explicit user consent
    autoSyncConsentGiven: false,
    e2eeEnabled: true,
    categories: {
      conversations: true,
      memory: true,
      artifacts: true,
      projects: true,
      preferences: true,
    },
    requireTargetOnlineForManualSync: false,
  };
}

export function loadSyncConfig(uid: string): SyncConfig {
  try {
    const raw = localStorage.getItem(`${CONFIG_KEY_PREFIX}${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...defaultSyncConfig(),
        ...parsed,
        categories: {
          ...defaultSyncConfig().categories,
          ...(parsed.categories || {}),
        },
      };
    }
  } catch {}
  return defaultSyncConfig();
}

export function saveSyncConfig(uid: string, config: SyncConfig): void {
  try {
    localStorage.setItem(`${CONFIG_KEY_PREFIX}${uid}`, JSON.stringify(config));
  } catch {}
}

export function loadSyncHistory(uid: string): SyncHistoryEntry[] {
  try {
    const raw = localStorage.getItem(`${HISTORY_KEY_PREFIX}${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

function appendSyncHistory(uid: string, entry: SyncHistoryEntry): SyncHistoryEntry[] {
  const next = [entry, ...loadSyncHistory(uid)].slice(0, 30);
  try {
    localStorage.setItem(`${HISTORY_KEY_PREFIX}${uid}`, JSON.stringify(next));
  } catch {}
  return next;
}

export interface LocalDeviceCredentials {
  deviceId: string;
  deviceToken: string;
  deviceName: string;
  deviceType: DeviceType;
  os: string;
}

export function getStoredDeviceCredentials(uid: string): LocalDeviceCredentials | null {
  try {
    const raw = localStorage.getItem(`${DEVICE_KEY_PREFIX}${uid}`);
    if (raw) return JSON.parse(raw);
  } catch {}
  return null;
}

function saveStoredDeviceCredentials(uid: string, creds: LocalDeviceCredentials): void {
  try {
    localStorage.setItem(`${DEVICE_KEY_PREFIX}${uid}`, JSON.stringify(creds));
  } catch {}
}

export interface SyncAuthContext {
  uid: string;
  getIdToken: () => Promise<string>;
  apiBaseUrl: string;
  fetchImpl?: typeof fetch;
}

interface LocalSyncRecord {
  category: SyncCategory;
  objectId: string;
  updatedAt: number;
  deleted?: boolean;
  payload: unknown;
}

async function readAllByOwner(storeName: string, uid: string): Promise<Array<Record<string, unknown>>> {
  const db = await openLocalDatabase();
  const tx = db.transaction(storeName as never, 'readonly');
  const idx = tx.objectStore(storeName as never).index('ownerId');
  const rows = (await idx.getAll(uid)) as Array<Record<string, unknown>>;
  await tx.done;
  return rows;
}

async function putRecordByOwner(storeName: string, uid: string, record: Record<string, unknown>): Promise<void> {
  const db = await openLocalDatabase();
  const tx = db.transaction(storeName as never, 'readwrite');
  await tx.objectStore(storeName as never).put({ ...record, ownerId: uid });
  await tx.done;
}

export async function collectLocalSyncRecords(
  uid: string,
  categories: Record<SyncCategory, boolean>,
): Promise<LocalSyncRecord[]> {
  const records: LocalSyncRecord[] = [];

  if (categories.conversations) {
    const [convs, msgs] = await Promise.all([
      readAllByOwner('conversations', uid),
      readAllByOwner('messages', uid),
    ]);
    const msgsByConv = new Map<string, Array<Record<string, unknown>>>();
    for (const m of msgs) {
      const cid = String(m.conversationId || '');
      if (!msgsByConv.has(cid)) msgsByConv.set(cid, []);
      msgsByConv.get(cid)!.push(m);
    }
    for (const c of convs) {
      const cid = String(c.id || '');
      if (!cid) continue;
      records.push({
        category: 'conversations',
        objectId: cid,
        updatedAt: Number(c.updatedAt || c.createdAt || Date.now()),
        deleted: Boolean(c.deleted),
        payload: stripSensitiveFields({
          conversation: c,
          messages: msgsByConv.get(cid) || [],
        }),
      });
    }
  }

  if (categories.memory) {
    const [memories, summaries] = await Promise.all([
      readAllByOwner('aiMemories', uid),
      readAllByOwner('aiMemorySummaries', uid),
    ]);
    for (const mem of memories) {
      const id = String(mem.id || '');
      if (!id) continue;
      records.push({
        category: 'memory',
        objectId: `mem:${id}`,
        updatedAt: Number(mem.updatedAt || mem.createdAt || Date.now()),
        deleted: Boolean(mem.deleted),
        payload: stripSensitiveFields({ kind: 'memory', record: mem }),
      });
    }
    for (const sum of summaries) {
      const id = String(sum.id || '');
      if (!id) continue;
      records.push({
        category: 'memory',
        objectId: `sum:${id}`,
        updatedAt: Number(sum.updatedAt || Date.now()),
        payload: stripSensitiveFields({ kind: 'summary', record: sum }),
      });
    }
  }

  if (categories.projects) {
    const [projects, items] = await Promise.all([
      readAllByOwner('projects', uid),
      readAllByOwner('projectItems', uid),
    ]);
    for (const p of projects) {
      const id = String(p.id || '');
      if (!id) continue;
      records.push({
        category: 'projects',
        objectId: `proj:${id}`,
        updatedAt: Number(p.updatedAt || p.createdAt || Date.now()),
        deleted: Boolean(p.deleted),
        payload: stripSensitiveFields({ kind: 'project', record: p }),
      });
    }
    for (const it of items) {
      const id = String(it.id || '');
      if (!id) continue;
      records.push({
        category: 'projects',
        objectId: `item:${id}`,
        updatedAt: Number(it.updatedAt || it.createdAt || Date.now()),
        deleted: Boolean(it.deleted),
        payload: stripSensitiveFields({ kind: 'projectItem', record: it }),
      });
    }
  }

  if (categories.artifacts) {
    const attachments = await readAllByOwner('attachments', uid);
    for (const att of attachments) {
      const id = String(att.id || '');
      if (!id) continue;
      records.push({
        category: 'artifacts',
        objectId: `att:${id}`,
        updatedAt: Number(att.updatedAt || att.createdAt || Date.now()),
        payload: stripSensitiveFields({ kind: 'attachment', record: att }),
      });
    }
  }

  if (categories.preferences) {
    const prefs = await readAllByOwner('preferences', uid);
    for (const pr of prefs) {
      const id = String(pr.id || 'default');
      records.push({
        category: 'preferences',
        objectId: id,
        updatedAt: Number(pr.updatedAt || Date.now()),
        payload: stripSensitiveFields(pr),
      });
    }
  }

  return records;
}

export async function applyRemoteSyncRecord(
  uid: string,
  category: SyncCategory,
  objectId: string,
  payload: unknown,
): Promise<void> {
  if (!payload || typeof payload !== 'object') return;
  const obj = payload as Record<string, unknown>;

  if (category === 'conversations') {
    const conv = obj.conversation as Record<string, unknown> | undefined;
    const msgs = Array.isArray(obj.messages) ? (obj.messages as Array<Record<string, unknown>>) : [];
    if (conv && conv.id) await putRecordByOwner('conversations', uid, conv);
    for (const m of msgs) {
      if (m && m.id) await putRecordByOwner('messages', uid, m);
    }
    return;
  }

  if (category === 'memory') {
    const rec = obj.record as Record<string, unknown> | undefined;
    if (!rec || !rec.id) return;
    if (obj.kind === 'summary' || objectId.startsWith('sum:')) {
      await putRecordByOwner('aiMemorySummaries', uid, rec);
    } else {
      await putRecordByOwner('aiMemories', uid, rec);
    }
    return;
  }

  if (category === 'projects') {
    const rec = obj.record as Record<string, unknown> | undefined;
    if (!rec || !rec.id) return;
    if (obj.kind === 'projectItem' || objectId.startsWith('item:')) {
      await putRecordByOwner('projectItems', uid, rec);
    } else {
      await putRecordByOwner('projects', uid, rec);
    }
    return;
  }

  if (category === 'artifacts') {
    const rec = obj.record as Record<string, unknown> | undefined;
    if (rec && rec.id) await putRecordByOwner('attachments', uid, rec);
    return;
  }

  if (category === 'preferences') {
    await putRecordByOwner('preferences', uid, { ...obj, id: obj.id || objectId });
  }
}

export class AyatrisyaSyncClient {
  private ctx: SyncAuthContext;

  constructor(ctx: SyncAuthContext) {
    this.ctx = ctx;
  }

  private callFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (this.ctx.fetchImpl) {
      return this.ctx.fetchImpl(input, init);
    }
    return globalThis.fetch(input, init);
  }

  private async request(path: string, init: RequestInit = {}, includeDevice = true): Promise<Response> {
    const token = await this.ctx.getIdToken();
    const creds = getStoredDeviceCredentials(this.ctx.uid);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init.headers as Record<string, string> | undefined),
    };
    if (includeDevice && creds) {
      headers['x-ayatrisya-device-id'] = creds.deviceId;
      headers['x-ayatrisya-device-token'] = creds.deviceToken;
    }
    const base = this.ctx.apiBaseUrl.replace(/\/+$/, '');
    return this.callFetch(`${base}${path}`, { ...init, headers });
  }

  async ensureEnrolled(customName?: string): Promise<LocalDeviceCredentials> {
    const existing = getStoredDeviceCredentials(this.ctx.uid);
    const profile = detectDeviceProfile();
    const deviceId = existing?.deviceId || `dev_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const kp = await getOrCreateDeviceKeyPair(this.ctx.uid);

    const res = await this.request(
      '/api/sync/devices/enroll',
      {
        method: 'POST',
        body: JSON.stringify({
          deviceId,
          deviceName: customName || existing?.deviceName || profile.deviceName,
          deviceType: existing?.deviceType || profile.deviceType,
          os: existing?.os || profile.os,
          publicKeyJwk: kp.publicKeyJwk,
        }),
      },
      false,
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Device enrollment failed (${res.status}).`);
    }
    const data = await res.json();
    const creds: LocalDeviceCredentials = {
      deviceId: data.device.deviceId,
      deviceToken: data.deviceToken,
      deviceName: data.device.deviceName,
      deviceType: data.device.deviceType,
      os: data.device.os,
    };
    saveStoredDeviceCredentials(this.ctx.uid, creds);
    return creds;
  }

  async sendHeartbeat(syncInProgress = false): Promise<{ device: SyncDevice; devices: SyncDevice[] }> {
    let res = await this.request('/api/sync/presence/heartbeat', {
      method: 'POST',
      body: JSON.stringify({ syncInProgress }),
    });
    if (res.status === 401) {
      await this.ensureEnrolled();
      res = await this.request('/api/sync/presence/heartbeat', {
        method: 'POST',
        body: JSON.stringify({ syncInProgress }),
      });
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Heartbeat failed (${res.status}).`);
    }
    return res.json();
  }

  async markOffline(): Promise<void> {
    try {
      await this.request('/api/sync/presence/offline', { method: 'POST', body: '{}' });
    } catch {}
  }

  async listDevices(): Promise<SyncDevice[]> {
    const res = await this.request('/api/sync/devices', { method: 'GET' }, false);
    if (!res.ok) throw new Error(`Could not list devices (${res.status}).`);
    const data = await res.json();
    return data.devices || [];
  }

  async renameDevice(deviceId: string, deviceName: string): Promise<SyncDevice> {
    const res = await this.request(`/api/sync/devices/${encodeURIComponent(deviceId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ deviceName }),
    });
    if (!res.ok) throw new Error('Could not rename device.');
    const data = await res.json();
    const creds = getStoredDeviceCredentials(this.ctx.uid);
    if (creds && creds.deviceId === deviceId) {
      saveStoredDeviceCredentials(this.ctx.uid, { ...creds, deviceName: data.device.deviceName });
    }
    return data.device;
  }

  async revokeDevice(deviceId: string, remove = false): Promise<SyncDevice[]> {
    const res = await this.request(`/api/sync/devices/${encodeURIComponent(deviceId)}/revoke`, {
      method: 'POST',
      body: JSON.stringify({ remove }),
    });
    if (!res.ok) throw new Error('Could not revoke device.');
    const data = await res.json();
    return data.devices || [];
  }

  async uploadBlobChunked(
    bytes: Uint8Array,
    mimeType: string,
    fileName: string,
    onProgress?: (transferred: number, total: number) => void,
    resumeUploadId?: string,
  ): Promise<{ contentHash: string; deduplicated: boolean; uploadId?: string }> {
    const contentHash = await sha256HexClient(bytes);
    const totalChunks = Math.max(1, Math.ceil(bytes.length / CHUNK_SIZE_BYTES));

    let uploadId = resumeUploadId;
    let receivedSet = new Set<number>();

    if (uploadId) {
      const statusRes = await this.request(`/api/sync/blobs/${encodeURIComponent(uploadId)}/status`, { method: 'GET' });
      if (statusRes.ok) {
        const statusData = await statusRes.json();
        receivedSet = new Set<number>(statusData.receivedChunks || []);
      } else {
        uploadId = undefined;
      }
    }

    if (!uploadId) {
      const initRes = await this.request('/api/sync/blobs/init', {
        method: 'POST',
        body: JSON.stringify({
          contentHash,
          totalBytes: bytes.length,
          totalChunks,
          mimeType,
          fileName,
        }),
      });
      if (!initRes.ok) throw new Error('Failed to initialize chunked blob transfer.');
      const initData = await initRes.json();
      if (initData.deduplicated) {
        onProgress?.(bytes.length, bytes.length);
        return { contentHash, deduplicated: true };
      }
      uploadId = initData.uploadId;
    }

    let transferred = receivedSet.size * CHUNK_SIZE_BYTES;
    onProgress?.(Math.min(transferred, bytes.length), bytes.length);

    for (let idx = 0; idx < totalChunks; idx++) {
      if (receivedSet.has(idx)) continue;
      const slice = bytes.subarray(idx * CHUNK_SIZE_BYTES, Math.min(bytes.length, (idx + 1) * CHUNK_SIZE_BYTES));
      const b64 =
        typeof Buffer !== 'undefined'
          ? Buffer.from(slice).toString('base64')
          : btoa(Array.from(slice, (b) => String.fromCharCode(b)).join(''));

      const chunkRes = await this.request(`/api/sync/blobs/${encodeURIComponent(uploadId!)}/chunk/${idx}`, {
        method: 'PUT',
        body: JSON.stringify({ dataBase64: b64 }),
      });
      if (!chunkRes.ok) {
        throw new Error(`Chunk ${idx + 1}/${totalChunks} upload interrupted (${chunkRes.status}).`);
      }
      transferred += slice.length;
      onProgress?.(Math.min(transferred, bytes.length), bytes.length);
    }

    const completeRes = await this.request(`/api/sync/blobs/${encodeURIComponent(uploadId!)}/complete`, {
      method: 'POST',
      body: '{}',
    });
    if (!completeRes.ok) {
      const err = await completeRes.json().catch(() => ({}));
      throw new Error(err.error || 'Blob completion integrity check failed.');
    }

    return { contentHash, deduplicated: false, uploadId };
  }

  async shareKeyWithPeerDevice(targetDevice: SyncDevice): Promise<boolean> {
    if (!targetDevice.publicKeyJwk || !hasLocalSyncKey(this.ctx.uid)) return false;
    const dek = await getOrCreateLocalSyncKey(this.ctx.uid);
    const { publicKeyJwk, privateKey } = await getOrCreateDeviceKeyPair(this.ctx.uid);
    const wrapped = await wrapDekForPeerDevice(dek, privateKey, targetDevice.publicKeyJwk);
    const res = await this.request('/api/sync/keys/transfer', {
      method: 'POST',
      body: JSON.stringify({
        targetDeviceId: targetDevice.deviceId,
        senderPublicKeyJwk: publicKeyJwk,
        iv: wrapped.iv,
        wrappedDekBase64: wrapped.wrappedDekBase64,
      }),
    });
    return res.ok;
  }

  async claimPendingKeyTransfer(): Promise<boolean> {
    const res = await this.request('/api/sync/keys/pending', { method: 'GET' });
    if (!res.ok) return false;
    const data = await res.json();
    const env = data.envelope;
    if (!env) return false;
    await unwrapDekFromPeerDevice(this.ctx.uid, env.senderPublicKeyJwk, env.iv, env.wrappedDekBase64);
    return true;
  }

  async resolveConflict(
    conflictId: string,
    resolution: 'keep_local' | 'keep_remote' | 'keep_both',
  ): Promise<void> {
    const res = await this.request(`/api/sync/conflicts/${encodeURIComponent(conflictId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ resolution }),
    });
    if (!res.ok) throw new Error('Failed to resolve conflict.');
    const data = await res.json();
    if (data.record) {
      const rec = data.record;
      let payload = rec.payload;
      if (rec.encrypted && rec.iv && typeof payload === 'string') {
        const key = await getOrCreateLocalSyncKey(this.ctx.uid);
        payload = await decryptSyncPayload(key, rec.iv, payload);
      }
      await applyRemoteSyncRecord(this.ctx.uid, rec.category, rec.objectId, payload);
    }
  }

  async runSync(params: {
    mode: 'manual' | 'auto';
    config: SyncConfig;
    onProgress?: (progress: TransferProgress) => void;
    targetDeviceId?: string;
  }): Promise<{
    status: 'success' | 'waiting_for_device' | 'failed';
    pushedCount: number;
    pulledCount: number;
    bytesTransferred: number;
    conflicts: SyncConflict[];
    devices: SyncDevice[];
    historyEntry: SyncHistoryEntry;
    unavailableDeviceName?: string;
  }> {
    const { mode, config, onProgress, targetDeviceId } = params;
    let bytesTransferred = 0;

    onProgress?.({ active: true, phase: 'authenticating', bytesTransferred: 0, totalBytes: 0 });
    await this.ensureEnrolled();
    const hb = await this.sendHeartbeat(true);
    const devices = hb.devices;
    const creds = getStoredDeviceCredentials(this.ctx.uid)!;

    // If a specific peer device is required (two-device manual sync check) and offline, refuse false success
    if (targetDeviceId) {
      const target = devices.find((d) => d.deviceId === targetDeviceId);
      if (!target || !target.online) {
        const unavailableName = target?.deviceName || targetDeviceId;
        const entry: SyncHistoryEntry = {
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          mode,
          status: 'failed',
          pushedCount: 0,
          pulledCount: 0,
          bytesTransferred: 0,
          summary: `Waiting for ${unavailableName} (offline)`,
          error: `Target device "${unavailableName}" is offline. Pending local changes were preserved.`,
        };
        appendSyncHistory(this.ctx.uid, entry);
        await this.sendHeartbeat(false);
        return {
          status: 'waiting_for_device',
          pushedCount: 0,
          pulledCount: 0,
          bytesTransferred: 0,
          conflicts: [],
          devices,
          historyEntry: entry,
          unavailableDeviceName: unavailableName,
        };
      }
    }

    const enabledCategories = (Object.entries(config.categories) as Array<[SyncCategory, boolean]>)
      .filter(([, v]) => v)
      .map(([k]) => k);

    onProgress?.({ active: true, phase: 'comparing', bytesTransferred: 0, totalBytes: 0 });
    const [manifestRes, localRecords] = await Promise.all([
      this.request(`/api/sync/manifest?categories=${encodeURIComponent(enabledCategories.join(','))}`, { method: 'GET' }),
      collectLocalSyncRecords(this.ctx.uid, config.categories),
    ]);
    if (!manifestRes.ok) throw new Error(`Manifest fetch failed (${manifestRes.status}).`);
    const manifestData = await manifestRes.json();
    const remoteItems = (manifestData.items || []) as Array<{
      category: SyncCategory;
      objectId: string;
      version: number;
      contentHash: string;
      updatedAt: number;
      deleted: boolean;
    }>;

    const remoteMap = new Map(remoteItems.map((it) => [`${it.category}:${it.objectId}`, it]));
    const localMap = new Map(localRecords.map((r) => [`${r.category}:${r.objectId}`, r]));

    // Determine local -> remote pushes
    const syncKey = config.e2eeEnabled ? await getOrCreateLocalSyncKey(this.ctx.uid) : null;
    const toPush: Array<{
      category: SyncCategory;
      objectId: string;
      baseVersion: number;
      updatedAt: number;
      deleted?: boolean;
      contentHash: string;
      encrypted: boolean;
      iv?: string;
      payload: unknown;
    }> = [];

    for (const local of localRecords) {
      const key = `${local.category}:${local.objectId}`;
      const remote = remoteMap.get(key);
      const plainHash = await sha256HexClient(JSON.stringify(local.payload));
      if (remote && remote.contentHash === plainHash && !local.deleted) {
        continue; // Unchanged
      }
      if (syncKey) {
        const aad = `${this.ctx.uid}:${local.category}:${local.objectId}`;
        const enc = await encryptSyncPayload(syncKey, local.payload, aad);
        toPush.push({
          category: local.category,
          objectId: local.objectId,
          baseVersion: remote?.version || 0,
          updatedAt: local.updatedAt,
          deleted: local.deleted,
          contentHash: plainHash,
          encrypted: true,
          iv: enc.iv,
          payload: enc.ciphertext,
        });
      } else {
        toPush.push({
          category: local.category,
          objectId: local.objectId,
          baseVersion: remote?.version || 0,
          updatedAt: local.updatedAt,
          deleted: local.deleted,
          contentHash: plainHash,
          encrypted: false,
          payload: local.payload,
        });
      }
    }

    // Determine remote -> local pulls
    const toPullKeys: Array<{ category: SyncCategory; objectId: string }> = [];
    for (const remote of remoteItems) {
      if (remote.deleted) continue;
      const key = `${remote.category}:${remote.objectId}`;
      const local = localMap.get(key);
      if (!local) {
        toPullKeys.push({ category: remote.category, objectId: remote.objectId });
      } else {
        const localHash = await sha256HexClient(JSON.stringify(local.payload));
        if (localHash !== remote.contentHash && remote.updatedAt >= local.updatedAt) {
          toPullKeys.push({ category: remote.category, objectId: remote.objectId });
        }
      }
    }

    const estimatedTotal = toPush.reduce((acc, item) => acc + JSON.stringify(item.payload).length, 0) + toPullKeys.length * 512;

    let pushedCount = 0;
    let conflicts: SyncConflict[] = [];
    if (toPush.length > 0) {
      onProgress?.({ active: true, phase: 'uploading', bytesTransferred, totalBytes: estimatedTotal });
      const pushRes = await this.request('/api/sync/push', {
        method: 'POST',
        body: JSON.stringify({
          nonce: crypto.randomUUID(),
          timestampMs: Date.now(),
          changes: toPush,
        }),
      });
      if (!pushRes.ok) {
        const err = await pushRes.json().catch(() => ({}));
        throw new Error(err.error || `Sync push failed (${pushRes.status}).`);
      }
      const pushData = await pushRes.json();
      pushedCount = (pushData.applied || []).length;
      conflicts = pushData.conflicts || [];
      bytesTransferred += toPush.reduce((acc, item) => acc + JSON.stringify(item.payload).length, 0);
    }

    let pulledCount = 0;
    if (toPullKeys.length > 0) {
      onProgress?.({ active: true, phase: 'downloading', bytesTransferred, totalBytes: estimatedTotal });
      const pullRes = await this.request('/api/sync/pull', {
        method: 'POST',
        body: JSON.stringify({ keys: toPullKeys }),
      });
      if (!pullRes.ok) throw new Error(`Sync pull failed (${pullRes.status}).`);
      const pullData = await pullRes.json();
      onProgress?.({ active: true, phase: 'verifying', bytesTransferred, totalBytes: estimatedTotal });

      for (const rec of pullData.records || []) {
        let decoded = rec.payload;
        if (rec.encrypted && rec.iv && typeof decoded === 'string') {
          const k = syncKey || (await getOrCreateLocalSyncKey(this.ctx.uid));
          const aad = `${this.ctx.uid}:${rec.category}:${rec.objectId}`;
          try {
            decoded = await decryptSyncPayload(k, rec.iv, decoded, aad);
          } catch {
            decoded = await decryptSyncPayload(k, rec.iv, decoded);
          }
        }
        const verifiedHash = await sha256HexClient(JSON.stringify(decoded));
        if (verifiedHash !== rec.contentHash) {
          throw new Error(`Integrity check failed for ${rec.category}:${rec.objectId}`);
        }
        await applyRemoteSyncRecord(this.ctx.uid, rec.category, rec.objectId, decoded);
        bytesTransferred += JSON.stringify(decoded).length;
        pulledCount++;
      }
    }

    // Also pull any open conflicts
    const conflictRes = await this.request('/api/sync/conflicts', { method: 'GET' });
    if (conflictRes.ok) {
      const cData = await conflictRes.json();
      conflicts = cData.conflicts || conflicts;
    }

    const doneHb = await this.sendHeartbeat(false);
    onProgress?.({ active: false, phase: 'idle', bytesTransferred, totalBytes: bytesTransferred });

    const entry: SyncHistoryEntry = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      mode,
      status: conflicts.length > 0 ? 'partial' : 'success',
      pushedCount,
      pulledCount,
      bytesTransferred,
      summary: `Pushed ${pushedCount}, pulled ${pulledCount}${conflicts.length ? `, ${conflicts.length} conflict(s)` : ''}`,
    };
    appendSyncHistory(this.ctx.uid, entry);

    // Ensure current device timestamp updates locally
    saveStoredDeviceCredentials(this.ctx.uid, creds);

    return {
      status: 'success',
      pushedCount,
      pulledCount,
      bytesTransferred,
      conflicts,
      devices: doneHb.devices,
      historyEntry: entry,
    };
  }
}
