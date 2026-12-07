import { openLocalDatabase } from '@/storage/database';
import { repository } from '@/storage/repository';
import {
  RecoveryBundleError,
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
  InitialSyncState,
  SyncCategory,
  SyncCheckpoint,
  SyncConfig,
  SyncConflict,
  SyncDevice,
  SyncHistoryEntry,
  SyncMode,
  SyncOperationCounts,
  TransferProgress,
} from './sync-types';

const CONFIG_KEY_PREFIX = 'ayatrisya:sync:config:';
const DEVICE_KEY_PREFIX = 'ayatrisya:sync:device:';
const HISTORY_KEY_PREFIX = 'ayatrisya:sync:history:';
const CHECKPOINT_KEY_PREFIX = 'ayatrisya:sync:checkpoint:';
const OUTBOX_KEY_PREFIX = 'ayatrisya:sync:outbox:';
const CHUNK_SIZE_BYTES = 256 * 1024; // 256 KB chunks
const PUSH_BATCH_SIZE = 35;
const PULL_BATCH_SIZE = 50;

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
  } catch { }
  return defaultSyncConfig();
}

export function saveSyncConfig(uid: string, config: SyncConfig): void {
  try {
    localStorage.setItem(`${CONFIG_KEY_PREFIX}${uid}`, JSON.stringify(config));
  } catch { }
}

export function loadSyncHistory(uid: string): SyncHistoryEntry[] {
  try {
    const raw = localStorage.getItem(`${HISTORY_KEY_PREFIX}${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch { }
  return [];
}

function appendSyncHistory(uid: string, entry: SyncHistoryEntry): SyncHistoryEntry[] {
  const next = [entry, ...loadSyncHistory(uid)].slice(0, 30);
  try {
    localStorage.setItem(`${HISTORY_KEY_PREFIX}${uid}`, JSON.stringify(next));
  } catch { }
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
  } catch { }
  return null;
}

function saveStoredDeviceCredentials(uid: string, creds: LocalDeviceCredentials): void {
  try {
    localStorage.setItem(`${DEVICE_KEY_PREFIX}${uid}`, JSON.stringify(creds));
  } catch { }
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

export function loadSyncCheckpoint(uid: string): SyncCheckpoint {
  try {
    const raw = localStorage.getItem(`${CHECKPOINT_KEY_PREFIX}${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          uid,
          backfillCompleted: Boolean(parsed.backfillCompleted),
          lastBackfillAt: typeof parsed.lastBackfillAt === 'number' ? parsed.lastBackfillAt : undefined,
          lastIncrementalSyncAt: typeof parsed.lastIncrementalSyncAt === 'number' ? parsed.lastIncrementalSyncAt : undefined,
          lastServerSeq: typeof parsed.lastServerSeq === 'number' ? parsed.lastServerSeq : undefined,
          objectVersions: parsed.objectVersions && typeof parsed.objectVersions === 'object' ? parsed.objectVersions : {},
          objectHashes: parsed.objectHashes && typeof parsed.objectHashes === 'object' ? parsed.objectHashes : {},
          pushedObjectKeys: Array.isArray(parsed.pushedObjectKeys) ? parsed.pushedObjectKeys : [],
          pulledObjectKeys: Array.isArray(parsed.pulledObjectKeys) ? parsed.pulledObjectKeys : [],
          uploadedBlobHashes: parsed.uploadedBlobHashes && typeof parsed.uploadedBlobHashes === 'object' ? parsed.uploadedBlobHashes : {},
          verifiedBlobHashes: Array.isArray(parsed.verifiedBlobHashes) ? parsed.verifiedBlobHashes : [],
          legacyMigrationFailures: Array.isArray(parsed.legacyMigrationFailures) ? parsed.legacyMigrationFailures : [],
        };
      }
    }
  } catch { }
  return {
    uid,
    backfillCompleted: false,
    lastServerSeq: undefined,
    objectVersions: {},
    objectHashes: {},
    pushedObjectKeys: [],
    pulledObjectKeys: [],
    uploadedBlobHashes: {},
    verifiedBlobHashes: [],
    legacyMigrationFailures: [],
  };
}

export function loadSyncOutbox(uid: string): Array<{ opId: string; key: string; createdAt: number; attempts: number; nextRetryAt: number; lastError?: string }> {
  try {
    const raw = localStorage.getItem(`${OUTBOX_KEY_PREFIX}${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch { }
  return [];
}

export function saveSyncOutbox(
  uid: string,
  items: Array<{ opId: string; key: string; createdAt: number; attempts: number; nextRetryAt: number; lastError?: string }>,
): void {
  try {
    localStorage.setItem(`${OUTBOX_KEY_PREFIX}${uid}`, JSON.stringify(items));
  } catch { }
}

export function enqueueSyncOutbox(uid: string, key = `mut:${Date.now()}`): number {
  const list = loadSyncOutbox(uid);
  if (!list.some((it) => it.key === key)) {
    list.push({
      opId: `op_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
      key,
      createdAt: Date.now(),
      attempts: 0,
      nextRetryAt: Date.now(),
    });
    saveSyncOutbox(uid, list);
  }
  return list.length;
}

export function clearSyncOutbox(uid: string): void {
  saveSyncOutbox(uid, []);
}

export function saveSyncCheckpoint(uid: string, cp: SyncCheckpoint): void {
  try {
    localStorage.setItem(`${CHECKPOINT_KEY_PREFIX}${uid}`, JSON.stringify(cp));
  } catch { }
}

export function clearSyncCheckpoint(uid: string): void {
  try {
    localStorage.removeItem(`${CHECKPOINT_KEY_PREFIX}${uid}`);
  } catch { }
}

export function resolveLocalOwnerId(uid: string): string {
  if (repository.ownerId && repository.ownerId !== 'signed-out' && repository.ownerId !== 'guest') {
    return repository.ownerId;
  }
  return uid.startsWith('firebase:') ? uid : `firebase:${uid}`;
}

export function parseTimestampMs(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
    const num = Number(val);
    if (Number.isFinite(num)) return num;
  }
  return fallback;
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function readBlobBytes(blobLike: unknown): Promise<Uint8Array | null> {
  if (!blobLike) return null;
  if (blobLike instanceof Uint8Array) return blobLike;
  if (blobLike instanceof ArrayBuffer) return new Uint8Array(blobLike);
  if (typeof (blobLike as Blob).arrayBuffer === 'function') {
    return new Uint8Array(await (blobLike as Blob).arrayBuffer());
  }
  if (typeof (blobLike as { data?: unknown }).data !== 'undefined') {
    return readBlobBytes((blobLike as { data?: unknown }).data);
  }
  return null;
}

function getCandidateOwnerIds(uid: string): string[] {
  const active = resolveLocalOwnerId(uid);
  const raw = uid.replace(/^firebase:/, '');
  return Array.from(new Set([active, `firebase:${raw}`, raw, 'guest', 'local', 'default', 'anonymous']));
}

async function readAllByOwner(storeName: string, ownerId: string): Promise<Array<Record<string, unknown>>> {
  const db = await openLocalDatabase();
  if (!db.objectStoreNames.contains(storeName)) return [];
  const tx = db.transaction(storeName as never, 'readonly');
  const idx = tx.objectStore(storeName as never).index('ownerId');
  const rows = (await idx.getAll(ownerId)) as Array<Record<string, unknown>>;
  await tx.done;
  return rows;
}

async function readAllHistoricalRows(
  storeName: string,
  uid: string,
): Promise<Array<Record<string, unknown>>> {
  const db = await openLocalDatabase();
  if (!db.objectStoreNames.contains(storeName)) return [];
  const candidateOwners = new Set(getCandidateOwnerIds(uid));
  const tx = db.transaction(storeName as never, 'readonly');
  const allRows = (await tx.objectStore(storeName as never).getAll()) as Array<Record<string, unknown>>;
  await tx.done;

  const activeOwner = resolveLocalOwnerId(uid);
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of allRows) {
    if (!row || typeof row !== 'object') continue;
    const rowOwner = typeof row.ownerId === 'string' ? row.ownerId : '';
    // Include records belonging to this account, legacy pre-auth owners, or missing ownerId
    if (rowOwner && !candidateOwners.has(rowOwner)) continue;
    const id = String(row.id || '');
    const key = id || JSON.stringify(row).slice(0, 64);
    const prev = byId.get(key);
    if (!prev || rowOwner === activeOwner || parseTimestampMs(row.updatedAt ?? row.createdAt) > parseTimestampMs(prev.updatedAt ?? prev.createdAt)) {
      byId.set(key, row);
    }
  }
  return Array.from(byId.values());
}

async function putRecordByOwner(storeName: string, ownerId: string, record: Record<string, unknown>): Promise<void> {
  const db = await openLocalDatabase();
  if (!db.objectStoreNames.contains(storeName)) return;
  const tx = db.transaction(storeName as never, 'readwrite');
  await tx.objectStore(storeName as never).put({ ...record, ownerId });
  await tx.done;
}

async function deleteRecordById(storeName: string, id: string): Promise<void> {
  const db = await openLocalDatabase();
  if (!db.objectStoreNames.contains(storeName)) return;
  const tx = db.transaction(storeName as never, 'readwrite');
  await tx.objectStore(storeName as never).delete(id as never);
  await tx.done;
}

export async function applyRemoteDeletion(
  uid: string,
  category: SyncCategory,
  objectId: string,
): Promise<void> {
  if (category === 'conversations') {
    await deleteRecordById('conversations', objectId);
    const db = await openLocalDatabase();
    if (db.objectStoreNames.contains('messages')) {
      const msgs = await readAllHistoricalRows('messages', uid);
      for (const m of msgs) {
        if (String(m.conversationId || '') === objectId && m.id) {
          await deleteRecordById('messages', String(m.id));
        }
      }
    }
    repository.notify();
    return;
  }
  if (category === 'memory') {
    if (objectId.startsWith('sum:')) await deleteRecordById('aiMemorySummaries', objectId.slice(4));
    else await deleteRecordById('aiMemories', objectId.replace(/^mem:/, ''));
    repository.notify();
    return;
  }
  if (category === 'projects') {
    if (objectId.startsWith('item:')) await deleteRecordById('projectItems', objectId.slice(5));
    else if (objectId.startsWith('kb:')) await deleteRecordById('knowledgeBases', objectId.slice(3));
    else if (objectId.startsWith('kbdoc:')) await deleteRecordById('knowledgeDocuments', objectId.slice(6));
    else await deleteRecordById('projects', objectId.replace(/^proj:/, ''));
    repository.notify();
    return;
  }
  if (category === 'artifacts') {
    const attId = objectId.replace(/^att:/, '');
    await deleteRecordById('attachments', attId);
    await deleteRecordById('blobs', attId);
    repository.notify();
  }
}

export function migrateLegacyRecord(
  storeName: string,
  raw: Record<string, unknown>,
  targetOwnerId: string,
): { record: Record<string, unknown>; migrated: boolean; failure?: string } {
  try {
    let migrated = false;
    const rec: Record<string, unknown> = { ...raw };

    if (!rec.ownerId || rec.ownerId !== targetOwnerId) {
      rec.ownerId = targetOwnerId;
      migrated = true;
    }

    if (!rec.id || typeof rec.id !== 'string') {
      const basis = `${storeName}:${String(rec.title || rec.name || rec.content || rec.createdAt || '')}`;
      let h = 0;
      for (let i = 0; i < basis.length; i++) h = ((h << 5) - h + basis.charCodeAt(i)) | 0;
      rec.id = `legacy_${storeName}_${Math.abs(h).toString(36)}`;
      migrated = true;
    }

    // Preserve original timestamps; convert numeric timestamps to ISO strings if needed
    if (typeof rec.createdAt === 'number') {
      rec.createdAt = new Date(rec.createdAt).toISOString();
      migrated = true;
    } else if (!rec.createdAt) {
      rec.createdAt = typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date(0).toISOString();
      migrated = true;
    }
    if (typeof rec.updatedAt === 'number') {
      rec.updatedAt = new Date(rec.updatedAt).toISOString();
      migrated = true;
    } else if (!rec.updatedAt) {
      rec.updatedAt = rec.createdAt;
      migrated = true;
    }

    if (storeName === 'conversations') {
      if (rec.pinned === undefined) { rec.pinned = false; migrated = true; }
      if (rec.archived === undefined) { rec.archived = false; migrated = true; }
      if (!rec.title) { rec.title = 'Untitled conversation'; migrated = true; }
    } else if (storeName === 'messages') {
      if (rec.content === undefined && typeof rec.text === 'string') { rec.content = rec.text; migrated = true; }
      if (!rec.role && typeof rec.sender === 'string') {
        rec.role = rec.sender === 'ai' || rec.sender === 'bot' ? 'assistant' : 'user';
        migrated = true;
      }
      if (!Array.isArray(rec.attachmentIds)) {
        rec.attachmentIds = Array.isArray(rec.attachments) ? rec.attachments : [];
        migrated = true;
      }
    } else if (storeName === 'aiMemories') {
      if (rec.content === undefined && (typeof rec.text === 'string' || typeof rec.fact === 'string')) {
        rec.content = rec.text ?? rec.fact;
        migrated = true;
      }
      if (!rec.category) { rec.category = 'general'; migrated = true; }
    } else if (storeName === 'projects') {
      if (!rec.title && typeof rec.name === 'string') { rec.title = rec.name; migrated = true; }
      if (!Array.isArray(rec.tags)) { rec.tags = []; migrated = true; }
      if (rec.pinned === undefined) { rec.pinned = false; migrated = true; }
      if (rec.archived === undefined) { rec.archived = false; migrated = true; }
    }

    return { record: rec, migrated };
  } catch (err) {
    return {
      record: raw,
      migrated: false,
      failure: err instanceof Error ? err.message : 'Legacy migration failed',
    };
  }
}

export interface HistoricalDiscoveryResult {
  records: LocalSyncRecord[];
  blobBytesByAttachmentId: Map<string, { bytes: Uint8Array; mimeType: string; fileName: string }>;
  historicalDiscovered: number;
  recordsMigrated: number;
  excludedBySettings: number;
  migrationFailures: Array<{ store: string; id: string; reason: string }>;
}

export async function discoverHistoricalLocalRecords(
  uid: string,
  categories: Record<SyncCategory, boolean>,
): Promise<HistoricalDiscoveryResult> {
  const ownerId = resolveLocalOwnerId(uid);
  const records: LocalSyncRecord[] = [];
  const blobBytesByAttachmentId = new Map<string, { bytes: Uint8Array; mimeType: string; fileName: string }>();
  const migrationFailures: Array<{ store: string; id: string; reason: string }> = [];
  let historicalDiscovered = 0;
  let recordsMigrated = 0;
  let excludedBySettings = 0;

  const trackMigrate = (store: string, row: Record<string, unknown>): Record<string, unknown> => {
    const res = migrateLegacyRecord(store, row, ownerId);
    if (res.migrated) recordsMigrated++;
    if (res.failure) {
      migrationFailures.push({ store, id: String(row.id || 'unknown'), reason: res.failure });
    }
    return res.record;
  };

  // 1. Conversations & Messages
  const [rawConvs, rawMsgs] = await Promise.all([
    readAllHistoricalRows('conversations', uid),
    readAllHistoricalRows('messages', uid),
  ]);
  historicalDiscovered += rawConvs.length;
  if (categories.conversations) {
    const msgsByConv = new Map<string, Array<Record<string, unknown>>>();
    for (const rawM of rawMsgs) {
      const m = trackMigrate('messages', rawM);
      const cid = String(m.conversationId || '');
      if (!msgsByConv.has(cid)) msgsByConv.set(cid, []);
      msgsByConv.get(cid)!.push(m);
    }
    for (const rawC of rawConvs) {
      const c = trackMigrate('conversations', rawC);
      const cid = String(c.id || '');
      if (!cid) continue;
      records.push({
        category: 'conversations',
        objectId: cid,
        updatedAt: parseTimestampMs(c.updatedAt ?? c.createdAt, Date.now()),
        deleted: Boolean(c.deleted),
        payload: stripSensitiveFields({
          conversation: c,
          messages: msgsByConv.get(cid) || [],
        }),
      });
    }
  } else {
    excludedBySettings += rawConvs.length;
  }

  // 2. AI Memory & Summaries
  const [rawMemories, rawSummaries] = await Promise.all([
    readAllHistoricalRows('aiMemories', uid),
    readAllHistoricalRows('aiMemorySummaries', uid),
  ]);
  historicalDiscovered += rawMemories.length + rawSummaries.length;
  if (categories.memory) {
    for (const rawMem of rawMemories) {
      const mem = trackMigrate('aiMemories', rawMem);
      const id = String(mem.id || '');
      if (!id) continue;
      records.push({
        category: 'memory',
        objectId: `mem:${id}`,
        updatedAt: parseTimestampMs(mem.updatedAt ?? mem.createdAt, Date.now()),
        deleted: Boolean(mem.deleted),
        payload: stripSensitiveFields({ kind: 'memory', record: mem }),
      });
    }
    for (const rawSum of rawSummaries) {
      const sum = trackMigrate('aiMemorySummaries', rawSum);
      const id = String(sum.id || '');
      if (!id) continue;
      records.push({
        category: 'memory',
        objectId: `sum:${id}`,
        updatedAt: parseTimestampMs(sum.updatedAt, Date.now()),
        payload: stripSensitiveFields({ kind: 'summary', record: sum }),
      });
    }
  } else {
    excludedBySettings += rawMemories.length + rawSummaries.length;
  }

  // 3. Projects, Project Items, Knowledge Bases & Canvas Projects
  const [rawProjects, rawItems, rawKbs, rawKbDocs] = await Promise.all([
    readAllHistoricalRows('projects', uid),
    readAllHistoricalRows('projectItems', uid),
    readAllHistoricalRows('knowledgeBases', uid),
    readAllHistoricalRows('knowledgeDocuments', uid),
  ]);
  historicalDiscovered += rawProjects.length + rawItems.length + rawKbs.length + rawKbDocs.length;
  if (categories.projects) {
    for (const rawP of rawProjects) {
      const p = trackMigrate('projects', rawP);
      const id = String(p.id || '');
      if (!id) continue;
      records.push({
        category: 'projects',
        objectId: `proj:${id}`,
        updatedAt: parseTimestampMs(p.updatedAt ?? p.createdAt, Date.now()),
        deleted: Boolean(p.deleted),
        payload: stripSensitiveFields({ kind: 'project', record: p }),
      });
    }
    for (const rawIt of rawItems) {
      const it = trackMigrate('projectItems', rawIt);
      const id = String(it.id || '');
      if (!id) continue;
      records.push({
        category: 'projects',
        objectId: `item:${id}`,
        updatedAt: parseTimestampMs(it.updatedAt ?? it.createdAt, Date.now()),
        deleted: Boolean(it.deleted),
        payload: stripSensitiveFields({ kind: 'projectItem', record: it }),
      });
    }
    for (const rawKb of rawKbs) {
      const kb = trackMigrate('knowledgeBases', rawKb);
      const id = String(kb.id || '');
      if (!id) continue;
      records.push({
        category: 'projects',
        objectId: `kb:${id}`,
        updatedAt: parseTimestampMs(kb.updatedAt ?? kb.createdAt, Date.now()),
        payload: stripSensitiveFields({ kind: 'knowledgeBase', record: kb }),
      });
    }
    for (const rawDoc of rawKbDocs) {
      const doc = trackMigrate('knowledgeDocuments', rawDoc);
      const id = String(doc.id || '');
      if (!id) continue;
      records.push({
        category: 'projects',
        objectId: `kbdoc:${id}`,
        updatedAt: parseTimestampMs(doc.updatedAt ?? doc.createdAt, Date.now()),
        payload: stripSensitiveFields({ kind: 'knowledgeDocument', record: doc }),
      });
    }
  } else {
    excludedBySettings += rawProjects.length + rawItems.length + rawKbs.length + rawKbDocs.length;
  }

  // 4. Attachments & Actual Binary Blobs
  const [rawAttachments, rawBlobs] = await Promise.all([
    readAllHistoricalRows('attachments', uid),
    readAllHistoricalRows('blobs', uid),
  ]);
  const blobMap = new Map<string, Record<string, unknown>>();
  for (const b of rawBlobs) {
    if (b.id) blobMap.set(String(b.id), b);
  }
  historicalDiscovered += rawAttachments.length;
  if (categories.artifacts) {
    for (const rawAtt of rawAttachments) {
      const att = trackMigrate('attachments', rawAtt);
      const id = String(att.id || '');
      if (!id) continue;
      const blobRow = blobMap.get(id);
      const bytes = blobRow ? await readBlobBytes(blobRow.data ?? blobRow) : null;
      if (bytes && bytes.length > 0) {
        blobBytesByAttachmentId.set(id, {
          bytes,
          mimeType: String(att.mimeType || 'application/octet-stream'),
          fileName: String(att.name || id),
        });
      }
      records.push({
        category: 'artifacts',
        objectId: `att:${id}`,
        updatedAt: parseTimestampMs(att.updatedAt ?? att.createdAt, Date.now()),
        payload: stripSensitiveFields({ kind: 'attachment', record: att }),
      });
    }
  } else {
    excludedBySettings += rawAttachments.length;
  }

  // 5. Preferences & Profiles
  const [rawPrefs, rawProfiles] = await Promise.all([
    readAllHistoricalRows('preferences', uid),
    readAllHistoricalRows('profiles', uid),
  ]);
  historicalDiscovered += rawPrefs.length + rawProfiles.length;
  if (categories.preferences) {
    for (const rawPr of rawPrefs) {
      const pr = trackMigrate('preferences', rawPr);
      const id = String(pr.id || 'ui');
      records.push({
        category: 'preferences',
        objectId: id,
        updatedAt: parseTimestampMs(pr.updatedAt, Date.now()),
        payload: stripSensitiveFields(pr),
      });
    }
    for (const rawProf of rawProfiles) {
      const prof = trackMigrate('profiles', rawProf);
      const id = String(prof.id || 'profile');
      records.push({
        category: 'preferences',
        objectId: `profile:${id}`,
        updatedAt: parseTimestampMs(prof.updatedAt ?? prof.createdAt, Date.now()),
        payload: stripSensitiveFields({ kind: 'profile', record: prof }),
      });
    }
  } else {
    excludedBySettings += rawPrefs.length + rawProfiles.length;
  }

  return {
    records,
    blobBytesByAttachmentId,
    historicalDiscovered,
    recordsMigrated,
    excludedBySettings,
    migrationFailures,
  };
}

export async function collectLocalSyncRecords(
  uid: string,
  categories: Record<SyncCategory, boolean>,
): Promise<LocalSyncRecord[]> {
  const discovery = await discoverHistoricalLocalRecords(uid, categories);
  return discovery.records;
}

export async function applyRemoteSyncRecord(
  uid: string,
  category: SyncCategory,
  objectId: string,
  payload: unknown,
): Promise<{ messagesWritten: number; migrated: number }> {
  if (!payload || typeof payload !== 'object') return { messagesWritten: 0, migrated: 0 };
  const ownerId = resolveLocalOwnerId(uid);
  const obj = payload as Record<string, unknown>;
  let messagesWritten = 0;
  let migrated = 0;

  if (category === 'conversations') {
    const rawConv = obj.conversation as Record<string, unknown> | undefined;
    const msgs = Array.isArray(obj.messages) ? (obj.messages as Array<Record<string, unknown>>) : [];
    if (rawConv && rawConv.id) {
      const mConv = migrateLegacyRecord('conversations', rawConv, ownerId);
      if (mConv.migrated) migrated++;
      await putRecordByOwner('conversations', ownerId, mConv.record);
    }
    for (const rawM of msgs) {
      if (rawM && rawM.id) {
        const mMsg = migrateLegacyRecord('messages', rawM, ownerId);
        if (mMsg.migrated) migrated++;
        await putRecordByOwner('messages', ownerId, mMsg.record);
        messagesWritten++;
      }
    }
    repository.notify();
    return { messagesWritten, migrated };
  }

  if (category === 'memory') {
    const rec = obj.record as Record<string, unknown> | undefined;
    if (!rec || !rec.id) return { messagesWritten: 0, migrated: 0 };
    if (obj.kind === 'summary' || objectId.startsWith('sum:')) {
      await putRecordByOwner('aiMemorySummaries', ownerId, rec);
    } else {
      const mMem = migrateLegacyRecord('aiMemories', rec, ownerId);
      if (mMem.migrated) migrated++;
      await putRecordByOwner('aiMemories', ownerId, mMem.record);
    }
    repository.notify();
    return { messagesWritten: 0, migrated };
  }

  if (category === 'projects') {
    const rec = obj.record as Record<string, unknown> | undefined;
    if (!rec || !rec.id) return { messagesWritten: 0, migrated: 0 };
    if (obj.kind === 'projectItem' || objectId.startsWith('item:')) {
      await putRecordByOwner('projectItems', ownerId, rec);
    } else if (obj.kind === 'knowledgeBase' || objectId.startsWith('kb:')) {
      await putRecordByOwner('knowledgeBases', ownerId, rec);
    } else if (obj.kind === 'knowledgeDocument' || objectId.startsWith('kbdoc:')) {
      await putRecordByOwner('knowledgeDocuments', ownerId, rec);
    } else {
      const mProj = migrateLegacyRecord('projects', rec, ownerId);
      if (mProj.migrated) migrated++;
      await putRecordByOwner('projects', ownerId, mProj.record);
    }
    repository.notify();
    return { messagesWritten: 0, migrated };
  }

  if (category === 'artifacts') {
    const rec = obj.record as Record<string, unknown> | undefined;
    if (rec && rec.id) {
      await putRecordByOwner('attachments', ownerId, rec);
      repository.notify();
    }
    return { messagesWritten: 0, migrated: 0 };
  }

  if (category === 'preferences') {
    if (obj.kind === 'profile' || objectId.startsWith('profile:')) {
      const rec = (obj.record as Record<string, unknown>) || obj;
      await putRecordByOwner('profiles', ownerId, rec);
    } else {
      await putRecordByOwner('preferences', ownerId, { ...obj, id: obj.id || objectId });
    }
    repository.notify();
  }
  return { messagesWritten: 0, migrated: 0 };
}

export class AyatrisyaSyncClient {
  private ctx: SyncAuthContext;
  private enrollPromise: Promise<LocalDeviceCredentials> | null = null;
  private enrolledThisSession = false;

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
    const base = this.ctx.apiBaseUrl.replace(/\/+$/, '');
    const maxAttempts = 3;
    let lastError: unknown;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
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
        const res = await this.callFetch(`${base}${path}`, { ...init, headers });
        if ((res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxAttempts - 1) {
          const jitter = Math.floor(Math.random() * 150);
          await new Promise((r) => setTimeout(r, 300 * Math.pow(2, attempt) + jitter));
          continue;
        }
        return res;
      } catch (err) {
        lastError = err;
        if (init.signal?.aborted || attempt === maxAttempts - 1) {
          throw err;
        }
        const jitter = Math.floor(Math.random() * 150);
        await new Promise((r) => setTimeout(r, 300 * Math.pow(2, attempt) + jitter));
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Sync network request failed.');
  }

  subscribeEvents(onDelta: (ev: { type: string; latestSeq?: number }) => void): () => void {
    const controller = new AbortController();
    let closed = false;

    const connect = async () => {
      try {
        const creds = getStoredDeviceCredentials(this.ctx.uid);
        if (!creds) return;
        const res = await this.request('/api/sync/events', {
          method: 'GET',
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = 'message';
        while (!closed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              const raw = line.slice(5).trim();
              if (raw && currentEvent === 'sync_delta') {
                try {
                  onDelta(JSON.parse(raw));
                } catch {
                  onDelta({ type: 'sync_delta' });
                }
              }
            }
          }
        }
      } catch {
        // Silent close/abort; polling fallback handles offline/SSE unavailability
      }
    };

    void connect();
    return () => {
      closed = true;
      controller.abort();
    };
  }

  async ensureEnrolled(customName?: string, force = false): Promise<LocalDeviceCredentials> {
    const existing = getStoredDeviceCredentials(this.ctx.uid);
    if (!force && !customName && this.enrolledThisSession && existing?.deviceToken) {
      return existing;
    }
    if (this.enrollPromise && !force && !customName) {
      return this.enrollPromise;
    }
    const run = (async () => {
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
      this.enrolledThisSession = true;
      return creds;
    })();
    if (!force && !customName) {
      this.enrollPromise = run.finally(() => {
        this.enrollPromise = null;
      });
      return this.enrollPromise;
    }
    return run;
  }

  async sendHeartbeat(syncInProgress = false): Promise<{ device: SyncDevice; devices: SyncDevice[] }> {
    let res = await this.request('/api/sync/presence/heartbeat', {
      method: 'POST',
      body: JSON.stringify({ syncInProgress }),
    });
    if (res.status === 401) {
      await this.ensureEnrolled(undefined, true);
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
    } catch { }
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
    forceFullBackfill?: boolean;
  }): Promise<{
    syncOpId: string;
    syncMode: SyncMode;
    state: InitialSyncState;
    status: 'success' | 'partial' | 'waiting_for_device' | 'failed';
    pushedCount: number;
    pulledCount: number;
    bytesTransferred: number;
    counts: SyncOperationCounts;
    conflicts: SyncConflict[];
    devices: SyncDevice[];
    historyEntry: SyncHistoryEntry;
    unavailableDeviceName?: string;
  }> {
    const { mode, config, onProgress, targetDeviceId, forceFullBackfill } = params;
    const syncOpId = `sync_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const checkpoint = loadSyncCheckpoint(this.ctx.uid);
    const syncMode: SyncMode =
      forceFullBackfill || !checkpoint.backfillCompleted ? 'initial_backfill' : 'incremental';
    let bytesTransferred = 0;
    const counts: SyncOperationCounts = {
      historicalDiscovered: 0,
      alreadyPresent: 0,
      recordsUploaded: 0,
      recordsDownloaded: 0,
      recordsMerged: 0,
      recordsMigrated: 0,
      filesVerified: 0,
      conflictsDetected: 0,
      excludedBySettings: 0,
      failedRecords: 0,
      conversationsUploaded: 0,
      conversationsDownloaded: 0,
      messagesVerified: 0,
      memoriesUpdated: 0,
      projectsUpdated: 0,
      artifactsTransferred: 0,
    };

    const emitState = (
      state: InitialSyncState,
      phase: TransferProgress['phase'],
      totalBytes = 0,
      currentItem?: string,
      active = true,
    ) => {
      onProgress?.({
        active,
        syncOpId,
        syncMode,
        state,
        phase,
        bytesTransferred,
        totalBytes,
        currentItem,
      });
    };

    emitState('DEVICE_DISCOVERY', 'discovering');
    await this.ensureEnrolled();
    if (!hasLocalSyncKey(this.ctx.uid)) {
      await this.claimPendingKeyTransfer().catch(() => false);
    }
    const hb = await this.sendHeartbeat(true);
    const devices = hb.devices;
    const creds = getStoredDeviceCredentials(this.ctx.uid)!;

    if (targetDeviceId) {
      const target = devices.find((d) => d.deviceId === targetDeviceId);
      if (!target || !target.online) {
        const unavailableName = target?.deviceName || targetDeviceId;
        const entry: SyncHistoryEntry = {
          id: crypto.randomUUID(),
          syncOpId,
          syncMode,
          state: 'FAILED',
          timestamp: Date.now(),
          mode,
          status: 'failed',
          pushedCount: 0,
          pulledCount: 0,
          bytesTransferred: 0,
          counts,
          summary: `Waiting for ${unavailableName} (offline)`,
          error: `Target device "${unavailableName}" is offline. Pending local changes were preserved.`,
        };
        appendSyncHistory(this.ctx.uid, entry);
        await this.sendHeartbeat(false);
        emitState('FAILED', 'failed', 0, unavailableName, false);
        return {
          syncOpId,
          syncMode,
          state: 'FAILED',
          status: 'waiting_for_device',
          pushedCount: 0,
          pulledCount: 0,
          bytesTransferred: 0,
          counts,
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

    emitState('LOCAL_DATA_INVENTORY', 'preparing');
    const useDeltaCursor =
      syncMode === 'incremental' && typeof checkpoint.lastServerSeq === 'number' && checkpoint.lastServerSeq >= 0;
    const manifestQuery = useDeltaCursor
      ? `/api/sync/manifest?categories=${encodeURIComponent(enabledCategories.join(','))}&sinceSeq=${checkpoint.lastServerSeq}`
      : `/api/sync/manifest?categories=${encodeURIComponent(enabledCategories.join(','))}`;

    const [manifestRes, discovery] = await Promise.all([
      this.request(manifestQuery, { method: 'GET' }),
      discoverHistoricalLocalRecords(this.ctx.uid, config.categories),
    ]);
    if (!manifestRes.ok) throw new Error(`Manifest fetch failed (${manifestRes.status}).`);
    const manifestData = await manifestRes.json();
    const remoteItems = (manifestData.items || []) as Array<{
      category: SyncCategory;
      objectId: string;
      version: number;
      seq?: number;
      contentHash: string;
      updatedAt: number;
      deleted: boolean;
      encrypted?: boolean;
    }>;
    const serverLatestSeq = typeof manifestData.latestSeq === 'number' ? manifestData.latestSeq : undefined;

    if (!checkpoint.objectVersions) checkpoint.objectVersions = {};
    if (!checkpoint.objectHashes) checkpoint.objectHashes = {};

    const localRecords = discovery.records;
    counts.historicalDiscovered = discovery.historicalDiscovered;
    counts.recordsMigrated = discovery.recordsMigrated;
    counts.excludedBySettings = discovery.excludedBySettings;
    counts.failedRecords += discovery.migrationFailures.length;
    checkpoint.legacyMigrationFailures = discovery.migrationFailures;

    emitState('HISTORICAL_RECONCILIATION', 'comparing');
    const remoteMap = new Map(remoteItems.map((it) => [`${it.category}:${it.objectId}`, it]));
    const localMap = new Map(localRecords.map((r) => [`${r.category}:${r.objectId}`, r]));

    if (config.e2eeEnabled && !hasLocalSyncKey(this.ctx.uid) && remoteItems.some((r) => r.encrypted)) {
      await this.sendHeartbeat(false);
      emitState('FAILED', 'failed', 0, 'Missing decryption key', false);
      throw new RecoveryBundleError(
        'MISSING_KEY',
        'Encryption key is not yet on this device. Click "Send Key" from your other online device or import your Recovery Bundle in Security.',
      );
    }

    const syncKey = config.e2eeEnabled ? await getOrCreateLocalSyncKey(this.ctx.uid) : null;

    if (syncKey) {
      for (const peer of devices) {
        if (peer.deviceId !== creds.deviceId && peer.enrollmentStatus === 'active' && peer.publicKeyJwk) {
          void this.shareKeyWithPeerDevice(peer).catch(() => false);
        }
      }
    }

    // Encrypt & prepare local records + historical binary blobs
    emitState('ENCRYPTION', 'encrypting');
    const toPush: Array<{
      opId: string;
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

    const effectiveHashByKey = new Map<string, string>();
    const blobTransfersToUpload: Array<{
      attId: string;
      bytes: Uint8Array;
      mimeType: string;
      fileName: string;
      plainHash: string;
      blobContentHash: string;
    }> = [];

    for (const local of localRecords) {
      const key = `${local.category}:${local.objectId}`;
      const remote = remoteMap.get(key);

      let effectivePayload = local.payload;
      if (local.category === 'artifacts' && local.objectId.startsWith('att:')) {
        const attId = local.objectId.slice(4);
        const blobEntry = discovery.blobBytesByAttachmentId.get(attId);
        if (blobEntry) {
          const plainHash = await sha256HexClient(blobEntry.bytes);
          const cachedBlob = checkpoint.uploadedBlobHashes[plainHash];
          let uploadBytes = blobEntry.bytes;
          let blobContentHash = cachedBlob?.completed && cachedBlob.contentHash ? cachedBlob.contentHash : plainHash;
          let needsUpload = !cachedBlob?.completed;

          if (needsUpload && syncKey) {
            const aad = `${this.ctx.uid}:blob:${attId}`;
            const encBlob = await encryptSyncPayload(
              syncKey,
              {
                dataBase64: uint8ToBase64(blobEntry.bytes),
                mimeType: blobEntry.mimeType,
                fileName: blobEntry.fileName,
                plainHash,
              },
              aad,
            );
            uploadBytes = new TextEncoder().encode(
              JSON.stringify({ v: 1, encrypted: true, iv: encBlob.iv, ciphertext: encBlob.ciphertext }),
            );
            blobContentHash = await sha256HexClient(uploadBytes);
          }

          const objPayload = (local.payload && typeof local.payload === 'object' ? local.payload : {}) as Record<string, unknown>;
          effectivePayload = {
            ...objPayload,
            blobTransfer: {
              contentHash: blobContentHash,
              plainHash,
              encrypted: Boolean(syncKey),
              totalBytes: blobEntry.bytes.length,
              mimeType: blobEntry.mimeType,
              fileName: blobEntry.fileName,
            },
          };
          if (needsUpload) {
            blobTransfersToUpload.push({
              attId,
              bytes: uploadBytes,
              mimeType: syncKey ? 'application/json' : blobEntry.mimeType,
              fileName: blobEntry.fileName,
              plainHash,
              blobContentHash,
            });
          }
        }
      }

      const plainHash = await sha256HexClient(JSON.stringify(effectivePayload));
      effectiveHashByKey.set(key, plainHash);
      const syncedHash = checkpoint.objectHashes?.[key];
      const syncedVersion = checkpoint.objectVersions?.[key];
      if (
        (remote && remote.contentHash === plainHash && !local.deleted) ||
        (!remote && useDeltaCursor && syncedHash === plainHash && !local.deleted)
      ) {
        if (remote) {
          checkpoint.objectVersions![key] = remote.version;
          checkpoint.objectHashes![key] = remote.contentHash;
        }
        counts.alreadyPresent++;
        continue;
      }

      const baseVersion = syncedVersion ?? remote?.version ?? 0;
      const opId = `${creds.deviceId}:${local.category}:${local.objectId}:${plainHash.slice(0, 12)}`;

      if (syncKey) {
        const aad = `${this.ctx.uid}:${local.category}:${local.objectId}`;
        const enc = await encryptSyncPayload(syncKey, effectivePayload, aad);
        toPush.push({
          opId,
          category: local.category,
          objectId: local.objectId,
          baseVersion,
          updatedAt: local.updatedAt,
          deleted: local.deleted,
          contentHash: plainHash,
          encrypted: true,
          iv: enc.iv,
          payload: enc.ciphertext,
        });
      } else {
        toPush.push({
          opId,
          category: local.category,
          objectId: local.objectId,
          baseVersion,
          updatedAt: local.updatedAt,
          deleted: local.deleted,
          contentHash: plainHash,
          encrypted: false,
          payload: effectivePayload,
        });
      }
    }

    // Reconcile remote -> local pulls & tombstones
    const toPullKeys: Array<{ category: SyncCategory; objectId: string }> = [];
    const toDeleteRemote: Array<{ category: SyncCategory; objectId: string; version: number }> = [];
    for (const remote of remoteItems) {
      const key = `${remote.category}:${remote.objectId}`;
      const local = localMap.get(key);
      if (remote.deleted) {
        if (local && !local.deleted) {
          toDeleteRemote.push({ category: remote.category, objectId: remote.objectId, version: remote.version });
        } else {
          checkpoint.objectVersions![key] = remote.version;
          delete checkpoint.objectHashes![key];
        }
        continue;
      }
      if (!local) {
        toPullKeys.push({ category: remote.category, objectId: remote.objectId });
      } else {
        const localHash = effectiveHashByKey.get(key) ?? (await sha256HexClient(JSON.stringify(local.payload)));
        const syncedVersion = checkpoint.objectVersions?.[key] ?? 0;
        const localDirty = checkpoint.objectHashes?.[key] !== localHash;
        if (localHash !== remote.contentHash && (!localDirty || remote.version > syncedVersion || remote.updatedAt >= local.updatedAt)) {
          toPullKeys.push({ category: remote.category, objectId: remote.objectId });
        } else if (localHash === remote.contentHash) {
          checkpoint.objectVersions![key] = remote.version;
          checkpoint.objectHashes![key] = remote.contentHash;
        }
      }
    }

    let pulledCount = 0;
    for (const delItem of toDeleteRemote) {
      await applyRemoteDeletion(this.ctx.uid, delItem.category, delItem.objectId);
      const k = `${delItem.category}:${delItem.objectId}`;
      checkpoint.objectVersions![k] = delItem.version;
      delete checkpoint.objectHashes![k];
      counts.recordsDownloaded++;
      pulledCount++;
    }

    const estimatedTotal =
      toPush.reduce((acc, item) => acc + JSON.stringify(item.payload).length, 0) +
      blobTransfersToUpload.reduce((acc, b) => acc + b.bytes.length, 0) +
      toPullKeys.length * 512;

    let pushedCount = 0;
    let latestObservedSeq = serverLatestSeq ?? checkpoint.lastServerSeq ?? 0;
    let conflicts: SyncConflict[] = [];

    if (blobTransfersToUpload.length > 0 || toPush.length > 0) {
      emitState('UPLOAD', 'uploading', estimatedTotal);
      for (const blobItem of blobTransfersToUpload) {
        try {
          const prevUploadId = checkpoint.uploadedBlobHashes[blobItem.plainHash]?.uploadId;
          const upRes = await this.uploadBlobChunked(
            blobItem.bytes,
            blobItem.mimeType,
            blobItem.fileName,
            (transferred) => {
              emitState('UPLOAD', 'uploading', estimatedTotal, blobItem.fileName);
              void transferred;
            },
            prevUploadId,
          );
          checkpoint.uploadedBlobHashes[blobItem.plainHash] = {
            uploadId: upRes.uploadId,
            contentHash: blobItem.blobContentHash,
            completed: true,
          };
          bytesTransferred += blobItem.bytes.length;
          counts.filesVerified++;
          saveSyncCheckpoint(this.ctx.uid, checkpoint);
        } catch {
          counts.failedRecords++;
        }
      }

      if (toPush.length > 0) {
        for (let offset = 0; offset < toPush.length; offset += PUSH_BATCH_SIZE) {
          const batch = toPush.slice(offset, offset + PUSH_BATCH_SIZE);
          const pushRes = await this.request('/api/sync/push', {
            method: 'POST',
            body: JSON.stringify({
              nonce: crypto.randomUUID(),
              timestampMs: Date.now(),
              changes: batch,
            }),
          });
          if (!pushRes.ok) {
            const err = await pushRes.json().catch(() => ({}));
            emitState('FAILED', 'failed', estimatedTotal, err.error || 'Push failed', false);
            throw new Error(err.error || `Sync push failed (${pushRes.status}).`);
          }
          const pushData = await pushRes.json();
          if (typeof pushData.latestSeq === 'number' && pushData.latestSeq > latestObservedSeq) {
            latestObservedSeq = pushData.latestSeq;
          }
          const applied = (pushData.applied || []) as Array<{ category: SyncCategory; objectId: string; version?: number; contentHash?: string }>;
          pushedCount += applied.length;
          counts.recordsUploaded += applied.length;
          for (const a of applied) {
            const k = `${a.category}:${a.objectId}`;
            if (!checkpoint.pushedObjectKeys.includes(k)) checkpoint.pushedObjectKeys.push(k);
            if (typeof a.version === 'number') checkpoint.objectVersions![k] = a.version;
            if (typeof a.contentHash === 'string') checkpoint.objectHashes![k] = a.contentHash;
            if (a.category === 'conversations') counts.conversationsUploaded++;
            else if (a.category === 'memory') counts.memoriesUpdated++;
            else if (a.category === 'projects') counts.projectsUpdated++;
            else if (a.category === 'artifacts') counts.artifactsTransferred++;
          }
          if (Array.isArray(pushData.conflicts) && pushData.conflicts.length > 0) {
            conflicts = [...conflicts, ...pushData.conflicts];
          }
          bytesTransferred += batch.reduce((acc, item) => acc + JSON.stringify(item.payload).length, 0);
          saveSyncCheckpoint(this.ctx.uid, checkpoint);
        }
        counts.conflictsDetected = conflicts.length;
      }
    }

    const ownerId = resolveLocalOwnerId(this.ctx.uid);
    if (toPullKeys.length > 0) {
      emitState('DOWNLOAD', 'downloading', estimatedTotal);
      const allPulledRecords: any[] = [];
      for (let offset = 0; offset < toPullKeys.length; offset += PULL_BATCH_SIZE) {
        const keyBatch = toPullKeys.slice(offset, offset + PULL_BATCH_SIZE);
        const pullRes = await this.request('/api/sync/pull', {
          method: 'POST',
          body: JSON.stringify({ keys: keyBatch }),
        });
        if (!pullRes.ok) throw new Error(`Sync pull failed (${pullRes.status}).`);
        const pullData = await pullRes.json();
        if (Array.isArray(pullData.records)) {
          allPulledRecords.push(...pullData.records);
        }
      }

      emitState('DECRYPTION', 'decrypting', estimatedTotal);
      const decodedRecords: Array<{ rec: any; decoded: unknown }> = [];
      for (const rec of allPulledRecords) {
        let decoded = rec.payload;
        if (rec.encrypted && rec.iv && typeof decoded === 'string') {
          if (!syncKey) {
            throw new RecoveryBundleError('MISSING_KEY', 'Missing decryption key for encrypted record.');
          }
          const aad = `${this.ctx.uid}:${rec.category}:${rec.objectId}`;
          try {
            decoded = await decryptSyncPayload(syncKey, rec.iv, decoded, aad);
          } catch {
            decoded = await decryptSyncPayload(syncKey, rec.iv, decoded);
          }
        }
        const verifiedHash = await sha256HexClient(JSON.stringify(decoded));
        if (verifiedHash !== rec.contentHash) {
          counts.failedRecords++;
          continue;
        }
        decodedRecords.push({ rec, decoded });
      }

      emitState('LEGACY_MIGRATION', 'migrating', estimatedTotal);
      emitState('LOCAL_PERSISTENCE', 'applying', estimatedTotal);
      for (const { rec, decoded } of decodedRecords) {
        const written = await applyRemoteSyncRecord(this.ctx.uid, rec.category, rec.objectId, decoded);
        counts.messagesVerified += written.messagesWritten;
        counts.recordsMigrated += written.migrated;
        counts.recordsDownloaded++;

        // Download, decrypt, verify SHA-256 & persist binary blob for artifacts
        if (
          rec.category === 'artifacts' &&
          decoded &&
          typeof decoded === 'object' &&
          (decoded as Record<string, unknown>).blobTransfer
        ) {
          const bt = (decoded as { blobTransfer: { contentHash: string; plainHash: string; encrypted: boolean; mimeType: string; fileName: string } }).blobTransfer;
          const attRec = (decoded as { record?: Record<string, unknown> }).record || {};
          try {
            const blobRes = await this.request(`/api/sync/blobs/${encodeURIComponent(bt.contentHash)}`, { method: 'GET' });
            if (!blobRes.ok) throw new Error(`Blob download failed (${blobRes.status})`);
            const blobData = await blobRes.json();
            const rawBytes = base64ToUint8(String(blobData.dataBase64 || ''));
            let plainBytes = rawBytes;
            if (bt.encrypted) {
              if (!syncKey) throw new RecoveryBundleError('MISSING_KEY', 'Missing key to decrypt artifact blob.');
              const envelope = JSON.parse(new TextDecoder().decode(rawBytes));
              const attId = String(rec.objectId).replace(/^att:/, '');
              const aad = `${this.ctx.uid}:blob:${attId}`;
              const decrypted = (await decryptSyncPayload(syncKey, envelope.iv, envelope.ciphertext, aad)) as { dataBase64: string };
              plainBytes = base64ToUint8(decrypted.dataBase64);
            }
            const actualPlainHash = await sha256HexClient(plainBytes);
            if (actualPlainHash !== bt.plainHash) {
              throw new Error(`Destination hash mismatch for ${bt.fileName}`);
            }
            const blobObj = new Blob([plainBytes.slice().buffer], { type: bt.mimeType || 'application/octet-stream' });
            await putRecordByOwner('blobs', ownerId, {
              ...attRec,
              id: attRec.id || String(rec.objectId).replace(/^att:/, ''),
              data: blobObj,
            });
            repository.notify();
            counts.filesVerified++;
            if (!checkpoint.verifiedBlobHashes.includes(bt.plainHash)) {
              checkpoint.verifiedBlobHashes.push(bt.plainHash);
            }
          } catch {
            counts.failedRecords++;
          }
        }

        const k = `${rec.category}:${rec.objectId}`;
        if (!checkpoint.pulledObjectKeys.includes(k)) checkpoint.pulledObjectKeys.push(k);
        if (typeof rec.version === 'number') checkpoint.objectVersions![k] = rec.version;
        if (typeof rec.contentHash === 'string') checkpoint.objectHashes![k] = rec.contentHash;
        if (typeof rec.seq === 'number' && rec.seq > latestObservedSeq) latestObservedSeq = rec.seq;
        if (rec.category === 'conversations') counts.conversationsDownloaded++;
        else if (rec.category === 'memory') counts.memoriesUpdated++;
        else if (rec.category === 'projects') counts.projectsUpdated++;
        else if (rec.category === 'artifacts') counts.artifactsTransferred++;
        bytesTransferred += JSON.stringify(decoded).length;
        pulledCount++;
      }
      saveSyncCheckpoint(this.ctx.uid, checkpoint);
    }

    emitState('INTEGRITY_VERIFICATION', 'verifying', bytesTransferred);
    const conflictRes = await this.request('/api/sync/conflicts', { method: 'GET' });
    if (conflictRes.ok) {
      const cData = await conflictRes.json();
      conflicts = cData.conflicts || conflicts;
    }
    counts.conflictsDetected = conflicts.length;
    counts.recordsMerged = counts.recordsUploaded + counts.recordsDownloaded;

    const isPartial =
      counts.failedRecords > 0 ||
      conflicts.length > 0 ||
      counts.excludedBySettings > 0;
    const finalState: InitialSyncState = isPartial ? 'PARTIALLY_COMPLETED' : 'COMPLETED';
    const finalStatus: 'success' | 'partial' = isPartial ? 'partial' : 'success';

    if (syncMode === 'initial_backfill' && counts.failedRecords === 0) {
      checkpoint.backfillCompleted = true;
      checkpoint.lastBackfillAt = Date.now();
    }
    if (counts.failedRecords === 0) {
      clearSyncOutbox(this.ctx.uid);
    }
    if (latestObservedSeq > 0) {
      checkpoint.lastServerSeq = latestObservedSeq;
    }
    checkpoint.lastIncrementalSyncAt = Date.now();
    saveSyncCheckpoint(this.ctx.uid, checkpoint);

    const doneHb = await this.sendHeartbeat(false);
    emitState(finalState, isPartial ? 'partial' : 'completed', bytesTransferred, undefined, false);

    const parts: string[] = [];
    if (counts.historicalDiscovered) parts.push(`${counts.historicalDiscovered} discovered`);
    if (counts.recordsUploaded) parts.push(`${counts.recordsUploaded} uploaded`);
    if (counts.recordsDownloaded) parts.push(`${counts.recordsDownloaded} downloaded`);
    if (counts.filesVerified) parts.push(`${counts.filesVerified} files verified`);
    if (counts.excludedBySettings) parts.push(`${counts.excludedBySettings} excluded`);
    if (counts.failedRecords) parts.push(`${counts.failedRecords} failed`);
    if (parts.length === 0) parts.push('Up to date (0 changes)');

    const entry: SyncHistoryEntry = {
      id: crypto.randomUUID(),
      syncOpId,
      syncMode,
      state: finalState,
      timestamp: Date.now(),
      mode,
      status: finalStatus,
      pushedCount,
      pulledCount,
      bytesTransferred,
      counts,
      summary: `${parts.join(', ')}${conflicts.length ? ` · ${conflicts.length} conflict(s)` : ''}`,
    };
    appendSyncHistory(this.ctx.uid, entry);
    saveStoredDeviceCredentials(this.ctx.uid, creds);

    return {
      syncOpId,
      syncMode,
      state: finalState,
      status: finalStatus,
      pushedCount,
      pulledCount,
      bytesTransferred,
      counts,
      conflicts,
      devices: doneHb.devices,
      historyEntry: entry,
    };
  }
}
