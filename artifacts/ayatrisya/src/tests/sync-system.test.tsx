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
  applyRemoteSyncRecord,
  collectLocalSyncRecords,
  defaultSyncConfig,
  parseTimestampMs,
  resolveLocalOwnerId,
  stripSensitiveFields,
} from '@/lib/sync/sync-engine';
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
    expect(html).toContain('Synced');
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
});
