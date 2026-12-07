import 'fake-indexeddb/auto';
import React from 'react';
// @ts-ignore
globalThis.React = React;
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  RecoveryBundleError,
  decryptSyncPayload,
  encryptSyncPayload,
  exportWrappedSyncKey,
  getLocalSyncKeyOrThrow,
  getOrCreateDeviceKeyPair,
  getOrCreateLocalSyncKey,
  getSyncKeyFingerprint,
  importWrappedSyncKey,
  unwrapDekFromPeerDevice,
  wrapDekForPeerDevice,
} from '@/lib/sync/sync-crypto';
import {
  AyatrisyaSyncClient,
  applyRemoteSyncRecord,
  clearSyncCheckpoint,
  collectLocalSyncRecords,
  defaultSyncConfig,
  discoverHistoricalLocalRecords,
  loadSyncCheckpoint,
  migrateLegacyRecord,
  parseTimestampMs,
  resolveLocalOwnerId,
  stripSensitiveFields,
} from '@/lib/sync/sync-engine';
import { openLocalDatabase } from '@/storage/database';
import { repository } from '@/storage/repository';
import { SyncProvider } from '@/lib/sync/use-sync';
import { SyncTopBarButton } from '@/components/sync/SyncTopBarButton';
import { SyncPanel } from '@/components/sync/SyncPanel';
import { SyncManual } from '@/components/sync/SyncManual';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => store.set(key, String(value)),
  removeItem: (key: string) => store.delete(key),
  clear: () => store.clear(),
  get length() { return store.size; },
  key: (index: number) => Array.from(store.keys())[index] ?? null,
});

vi.mock('@/integrations/firebase/AuthProvider', () => ({
  useAuth: () => ({
    user: { uid: 'uid-sync-1', email: 'user@example.com', displayName: 'Niharika', getIdToken: async () => 'tok' },
    guest: false,
    loading: false,
    configured: true,
    signOut: vi.fn(),
  }),
}));

describe('Ayatrisya Sync — Client E2EE, Key Recovery, Secret Scrubbing & UI', () => {
  beforeEach(() => {
    store.clear();
  });

  it('encrypts and decrypts payloads with AES-256-GCM and supports PBKDF2 key recovery across devices', async () => {
    const key1 = await getOrCreateLocalSyncKey('uid-sync-1');
    const secretData = { title: 'Private Notes', messages: [{ id: '1', text: 'Confidential' }] };
    const encrypted = await encryptSyncPayload(key1, secretData);

    expect(encrypted.ciphertext).not.toContain('Confidential');
    const decrypted = await decryptSyncPayload<typeof secretData>(key1, encrypted.iv, encrypted.ciphertext);
    expect(decrypted).toEqual(secretData);

    // Export wrapped bundle on Device 1, clear storage (new Device 2), import bundle with passphrase
    const bundle = await exportWrappedSyncKey('uid-sync-1', 'StrongRecoveryPass123!');
    store.clear();
    await importWrappedSyncKey('uid-sync-1', bundle, 'StrongRecoveryPass123!');

    const key2 = await getOrCreateLocalSyncKey('uid-sync-1');
    const decryptedOnDevice2 = await decryptSyncPayload<typeof secretData>(key2, encrypted.iv, encrypted.ciphertext);
    expect(decryptedOnDevice2).toEqual(secretData);
  });

  it('strips sensitive credentials and keeps Auto Sync disabled by default', () => {
    const cfg = defaultSyncConfig();
    expect(cfg.autoSyncEnabled).toBe(false);
    expect(cfg.autoSyncConsentGiven).toBe(false);
    expect(cfg.e2eeEnabled).toBe(true);

    const scrubbed = stripSensitiveFields({
      theme: 'dark',
      apiKey: 'secret-key',
      nested: { accessToken: 'tok-123', model: 'ayatrisya' },
    }) as Record<string, any>;
    expect(scrubbed.theme).toBe('dark');
    expect(scrubbed.apiKey).toBeUndefined();
    expect(scrubbed.nested.accessToken).toBeUndefined();
    expect(scrubbed.nested.model).toBe('ayatrisya');
  });

  it('renders the compact Top-Bar Sync control and 23-chapter SyncManual', () => {
    const html = renderToStaticMarkup(
      <SyncProvider>
        <SyncTopBarButton />
        <SyncPanel />
        <SyncManual />
      </SyncProvider>,
    );
    expect(html).toContain('button-topbar-sync');
    expect(html).toContain('Local only');
    expect(html).toContain('Ayatrisya Sync Manual (23 Chapters)');
  });

  it('distinguishes invalid passphrase, corrupted bundle, unsupported version, missing key, and ECDH key transfer', async () => {
    // Missing key
    await expect(getLocalSyncKeyOrThrow('uid-sync-1')).rejects.toMatchObject({ code: 'MISSING_KEY' });

    const dek = await getOrCreateLocalSyncKey('uid-sync-1');
    const fpBefore = await getSyncKeyFingerprint('uid-sync-1');
    const aad = 'uid-sync-1:conversations:conv-1';
    const enc = await encryptSyncPayload(dek, { secret: 'hello' }, aad);

    // AAD mismatch fails decryption
    await expect(decryptSyncPayload(dek, enc.iv, enc.ciphertext, 'other-uid:conversations:conv-1')).rejects.toThrow();

    const bundle = await exportWrappedSyncKey('uid-sync-1', 'StrongRecoveryPass123!');

    // Corrupted JSON
    await expect(importWrappedSyncKey('uid-sync-1', '{bad-json', 'StrongRecoveryPass123!')).rejects.toMatchObject({
      code: 'CORRUPTED_BUNDLE',
    });

    // Unsupported version
    const unsupported = JSON.stringify({ ...JSON.parse(bundle), v: 99 });
    await expect(importWrappedSyncKey('uid-sync-1', unsupported, 'StrongRecoveryPass123!')).rejects.toMatchObject({
      code: 'UNSUPPORTED_VERSION',
    });

    // Invalid passphrase
    await expect(importWrappedSyncKey('uid-sync-1', bundle, 'WrongPassphrase!')).rejects.toMatchObject({
      code: 'INVALID_PASSPHRASE',
    });

    // Successful restore verifies exact fingerprint
    store.clear();
    const restored = await importWrappedSyncKey('uid-sync-1', bundle, 'StrongRecoveryPass123!');
    expect(restored.fingerprint).toBe(fpBefore);

    // Per-device ECDH P-256 key wrap/unwrap
    const devA = await getOrCreateDeviceKeyPair('uid-sync-1');
    const devB = await getOrCreateDeviceKeyPair('uid-sync-2');
    const wrappedForB = await wrapDekForPeerDevice(dek, devA.privateKey, devB.publicKeyJwk);
    const unwrappedFp = await unwrapDekFromPeerDevice('uid-sync-2', devA.publicKeyJwk, wrappedForB.iv, wrappedForB.wrappedDekBase64);
    expect(unwrappedFp).toBe(fpBefore);
    expect(RecoveryBundleError).toBeDefined();
  });

  it('resolves firebase:uid ownerId, parses ISO timestamps without NaN, and round-trips conversations & messages', async () => {
    repository.setOwner('firebase:uid-ipad-1');
    expect(resolveLocalOwnerId('uid-ipad-1')).toBe('firebase:uid-ipad-1');
    expect(parseTimestampMs('2026-11-26T15:20:00.000Z')).toBeGreaterThan(0);

    // Simulate iPad creating a conversation + 3 messages via repository
    const conv = await repository.createConversation('SYNC-TEST-IPAD-001');
    await repository.addMessage(conv.id, 'Message 1 from iPad', 'user');
    await repository.addMessage(conv.id, 'Reply 2 from Ayatrisya', 'assistant');
    await repository.addMessage(conv.id, 'Message 3 from iPad', 'user');

    const collected = await collectLocalSyncRecords('uid-ipad-1', {
      conversations: true,
      memory: false,
      artifacts: false,
      projects: false,
      preferences: false,
    });
    const convRecord = collected.find((r) => r.objectId === conv.id);
    expect(convRecord).toBeDefined();
    expect(Number.isFinite(convRecord!.updatedAt)).toBe(true);
    expect((convRecord!.payload as any).messages).toHaveLength(3);

    // Simulate Laptop (fresh ownerId) applying the remote record and verifying repository reads it back
    repository.setOwner('firebase:uid-laptop-2');
    const written = await applyRemoteSyncRecord('uid-laptop-2', 'conversations', conv.id, convRecord!.payload);
    expect(written.messagesWritten).toBe(3);

    const laptopConvs = await repository.listConversations();
    expect(laptopConvs.some((c) => c.id === conv.id && c.title === 'SYNC-TEST-IPAD-001')).toBe(true);
    const laptopMsgs = await repository.listMessagesPage(conv.id);
    expect(laptopMsgs.items).toHaveLength(3);
  });

  it('discovers & migrates legacy pre-sync records, preserves timestamps, and reports excluded categories', async () => {
    const uid = 'uid-legacy-backfill';
    const db = await openLocalDatabase();
    const oldTs = '2025-01-15T10:30:00.000Z';

    // Seed legacy records under pre-auth 'guest' and 'local' ownerIds with old schemas
    const tx = db.transaction(['conversations', 'messages', 'aiMemories', 'projects'], 'readwrite');
    await tx.objectStore('conversations').put({
      id: 'legacy-conv-1',
      ownerId: 'guest',
      title: 'Pre-Sync iPad Chat',
      createdAt: oldTs,
      updatedAt: oldTs,
    });
    await tx.objectStore('messages').put({
      id: 'legacy-msg-1',
      ownerId: 'guest',
      conversationId: 'legacy-conv-1',
      sender: 'ai',
      text: 'Legacy reply from 2025',
      createdAt: oldTs,
      updatedAt: oldTs,
    });
    await tx.objectStore('aiMemories').put({
      id: 'legacy-mem-1',
      ownerId: 'local',
      fact: 'User prefers dark mode and TypeScript',
      createdAt: oldTs,
      updatedAt: oldTs,
    });
    await tx.objectStore('projects').put({
      id: 'legacy-proj-1',
      ownerId: 'guest',
      name: 'Old Canvas Project',
      createdAt: oldTs,
      updatedAt: oldTs,
    });
    await tx.done;

    // Verify migrateLegacyRecord preserves original timestamps & adapts schema
    const migratedMsg = migrateLegacyRecord(
      'messages',
      { id: 'm1', ownerId: 'guest', conversationId: 'c1', sender: 'ai', text: 'hi', createdAt: oldTs },
      `firebase:${uid}`,
    );
    expect(migratedMsg.migrated).toBe(true);
    expect(migratedMsg.record.role).toBe('assistant');
    expect(migratedMsg.record.content).toBe('hi');
    expect(migratedMsg.record.createdAt).toBe(oldTs);

    // Discover with projects disabled -> must report excludedBySettings > 0
    repository.setOwner(`firebase:${uid}`);
    const res = await discoverHistoricalLocalRecords(uid, {
      conversations: true,
      memory: true,
      artifacts: true,
      projects: false,
      preferences: true,
    });
    expect(res.records.some((r) => r.objectId === 'legacy-conv-1')).toBe(true);
    expect(res.records.some((r) => r.objectId === 'mem:legacy-mem-1')).toBe(true);
    expect(res.recordsMigrated).toBeGreaterThanOrEqual(3);
    expect(res.excludedBySettings).toBeGreaterThanOrEqual(1);
  });

  it('performs account-wide initial backfill with encrypted blob transfer, 13-state machine, and idempotency', async () => {
    const uid = 'uid-full-backfill-e2e';
    clearSyncCheckpoint(uid);
    repository.setOwner(`firebase:${uid}`);

    // Seed historical conversation + attachment + binary blob on iPad
    const conv = await repository.createConversation('HISTORICAL-IPAD-CHAT');
    await repository.addMessage(conv.id, 'Historical iPad message', 'user');

    const db = await openLocalDatabase();
    const fileBytes = new TextEncoder().encode('%PDF-1.4\nHistorical iPad PDF Content');
    const attId = 'att-hist-pdf-1';
    const tx = db.transaction(['attachments', 'blobs'], 'readwrite');
    await tx.objectStore('attachments').put({
      id: attId,
      ownerId: `firebase:${uid}`,
      name: 'report-2025.pdf',
      mimeType: 'application/pdf',
      size: fileBytes.length,
      projectId: null,
      conversationId: conv.id,
      createdAt: '2025-06-01T00:00:00.000Z',
      updatedAt: '2025-06-01T00:00:00.000Z',
    });
    await tx.objectStore('blobs').put({
      id: attId,
      ownerId: `firebase:${uid}`,
      name: 'report-2025.pdf',
      mimeType: 'application/pdf',
      size: fileBytes.length,
      data: new Blob([fileBytes], { type: 'application/pdf' }),
      createdAt: '2025-06-01T00:00:00.000Z',
      updatedAt: '2025-06-01T00:00:00.000Z',
    });
    await tx.done;

    // In-memory mock sync relay server
    const serverObjects = new Map<string, any>();
    const serverBlobs = new Map<string, any>();
    const uploadSessions = new Map<string, { chunks: Record<number, string>; totalChunks: number; contentHash: string; mimeType: string; fileName: string }>();

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const jsonRes = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

      if (url.endsWith('/api/sync/devices/enroll')) {
        return jsonRes({
          device: {
            deviceId: body.deviceId,
            deviceName: body.deviceName,
            deviceType: body.deviceType,
            os: body.os,
            enrolledAt: Date.now(),
            enrollmentStatus: 'active',
            syncPermissions: defaultSyncConfig().categories,
            lastHeartbeatAt: Date.now(),
            online: true,
            syncAvailable: true,
            syncInProgress: false,
          },
          deviceToken: 'tok_123',
        });
      }
      if (url.endsWith('/api/sync/presence/heartbeat')) {
        return jsonRes({ device: { deviceId: 'dev_1', online: true }, devices: [] });
      }
      if (url.includes('/api/sync/manifest')) {
        return jsonRes({
          items: Array.from(serverObjects.values()).map(({ payload: _p, ...meta }) => meta),
        });
      }
      if (url.endsWith('/api/sync/blobs/init')) {
        if (serverBlobs.has(body.contentHash)) return jsonRes({ deduplicated: true, receivedChunks: [] });
        const uploadId = `up_${Math.random().toString(36).slice(2)}`;
        uploadSessions.set(uploadId, {
          chunks: {},
          totalChunks: body.totalChunks,
          contentHash: body.contentHash,
          mimeType: body.mimeType,
          fileName: body.fileName,
        });
        return jsonRes({ deduplicated: false, uploadId, receivedChunks: [] });
      }
      if (url.includes('/api/sync/blobs/') && url.includes('/chunk/')) {
        const parts = url.split('/');
        const uploadId = parts[parts.length - 3];
        const idx = Number(parts[parts.length - 1]);
        const sess = uploadSessions.get(uploadId)!;
        sess.chunks[idx] = body.dataBase64;
        return jsonRes({ ok: true });
      }
      if (url.includes('/api/sync/blobs/') && url.endsWith('/complete')) {
        const parts = url.split('/');
        const uploadId = parts[parts.length - 2];
        const sess = uploadSessions.get(uploadId)!;
        const buffers = Array.from({ length: sess.totalChunks }, (_, i) => Buffer.from(sess.chunks[i], 'base64'));
        const full = Buffer.concat(buffers);
        serverBlobs.set(sess.contentHash, {
          contentHash: sess.contentHash,
          totalBytes: full.length,
          mimeType: sess.mimeType,
          fileName: sess.fileName,
          dataBase64: full.toString('base64'),
        });
        return jsonRes({ ok: true, contentHash: sess.contentHash });
      }
      if (url.includes('/api/sync/blobs/')) {
        const hash = url.split('/').pop()!;
        const blob = serverBlobs.get(hash);
        return blob ? jsonRes(blob) : jsonRes({ error: 'Not found' }, 404);
      }
      if (url.endsWith('/api/sync/push')) {
        const applied: any[] = [];
        for (const ch of body.changes) {
          const key = `${ch.category}:${ch.objectId}`;
          const prev = serverObjects.get(key);
          const version = (prev?.version || 0) + 1;
          serverObjects.set(key, { ...ch, version });
          applied.push({ category: ch.category, objectId: ch.objectId, version, contentHash: ch.contentHash });
        }
        return jsonRes({ applied, conflicts: [] });
      }
      if (url.endsWith('/api/sync/pull')) {
        const records = (body.keys || []).map((k: any) => serverObjects.get(`${k.category}:${k.objectId}`)).filter(Boolean);
        return jsonRes({ records });
      }
      if (url.endsWith('/api/sync/conflicts')) {
        return jsonRes({ conflicts: [] });
      }
      return jsonRes({}, 200);
    }) as unknown as typeof fetch;

    const observedStates: string[] = [];
    const client = new AyatrisyaSyncClient({
      uid,
      getIdToken: async () => 'id-token',
      apiBaseUrl: 'https://sync.example.test',
      fetchImpl: mockFetch,
    });

    // 1st Run: Initial Historical Backfill
    const first = await client.runSync({
      mode: 'manual',
      config: defaultSyncConfig(),
      onProgress: (p) => {
        if (p.state && !observedStates.includes(p.state)) observedStates.push(p.state);
      },
    });

    expect(first.syncMode).toBe('initial_backfill');
    expect(first.state).toBe('COMPLETED');
    expect(first.counts.recordsUploaded).toBeGreaterThanOrEqual(2);
    expect(first.counts.filesVerified).toBe(1);
    expect(serverBlobs.size).toBe(1);
    expect(observedStates).toContain('DEVICE_DISCOVERY');
    expect(observedStates).toContain('LOCAL_DATA_INVENTORY');
    expect(observedStates).toContain('HISTORICAL_RECONCILIATION');
    expect(observedStates).toContain('ENCRYPTION');
    expect(observedStates).toContain('UPLOAD');
    expect(observedStates).toContain('INTEGRITY_VERIFICATION');
    expect(observedStates).toContain('COMPLETED');
    expect(loadSyncCheckpoint(uid).backfillCompleted).toBe(true);

    // 2nd Run: Incremental Sync -> idempotent, 0 duplicates
    const second = await client.runSync({
      mode: 'manual',
      config: defaultSyncConfig(),
    });
    expect(second.syncMode).toBe('incremental');
    expect(second.pushedCount).toBe(0);
    expect(second.pulledCount).toBe(0);
  });
});
