/**
 * Client-side Zero-Knowledge End-to-End Encryption (AES-256-GCM + AAD),
 * Per-Device ECDH P-256 Key Pairs, and Audited PBKDF2 Recovery Key Wrapping.
 * Plaintext encryption keys and recovery passphrases are never sent to the sync server.
 */

const DEK_STORAGE_PREFIX = 'ayatrisya:sync:dek:';
const DEVICE_ECDH_PREFIX = 'ayatrisya:sync:ecdh:';

export type RecoveryErrorCode =
  | 'INVALID_PASSPHRASE'
  | 'CORRUPTED_BUNDLE'
  | 'UNSUPPORTED_VERSION'
  | 'UNAUTHORIZED_DEVICE'
  | 'MISSING_KEY';

export class RecoveryBundleError extends Error {
  code: RecoveryErrorCode;
  constructor(code: RecoveryErrorCode, message: string) {
    super(message);
    this.name = 'RecoveryBundleError';
    this.code = code;
  }
}

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(b64.trim())) {
    throw new RecoveryBundleError('CORRUPTED_BUNDLE', 'Recovery bundle contains invalid base64 encoding.');
  }
  const clean = b64.trim();
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(clean, 'base64'));
  }
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function sha256HexClient(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function hasLocalSyncKey(uid: string): boolean {
  if (typeof localStorage === 'undefined') return false;
  return Boolean(localStorage.getItem(`${DEK_STORAGE_PREFIX}${uid}`));
}

export async function getSyncKeyFingerprint(uid: string): Promise<string | null> {
  if (typeof localStorage === 'undefined') return null;
  const b64 = localStorage.getItem(`${DEK_STORAGE_PREFIX}${uid}`);
  if (!b64) return null;
  try {
    const raw = fromBase64(b64);
    const hex = await sha256HexClient(raw);
    return hex.slice(0, 16);
  } catch {
    return null;
  }
}

export async function getOrCreateLocalSyncKey(uid: string): Promise<CryptoKey> {
  const storageKey = `${DEK_STORAGE_PREFIX}${uid}`;
  const existingB64 = typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null;
  if (existingB64) {
    try {
      const raw = fromBase64(existingB64);
      if (raw.byteLength === 32) {
        return await crypto.subtle.importKey(
          'raw',
          toArrayBuffer(raw),
          { name: 'AES-GCM', length: 256 },
          true,
          ['encrypt', 'decrypt'],
        );
      }
    } catch {}
  }

  // Genuine CSPRNG 256-bit Data Encryption Key
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const exported = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(storageKey, toBase64(exported));
  }
  return key;
}

export async function getLocalSyncKeyOrThrow(uid: string): Promise<CryptoKey> {
  if (!hasLocalSyncKey(uid)) {
    throw new RecoveryBundleError(
      'MISSING_KEY',
      'Encryption key is missing on this device. Import your Recovery Bundle or approve this device from an existing device.',
    );
  }
  return getOrCreateLocalSyncKey(uid);
}

export async function encryptSyncPayload(
  key: CryptoKey,
  payload: unknown,
  aad?: string,
): Promise<{ iv: string; ciphertext: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const algo: AesGcmParams = {
    name: 'AES-GCM',
    iv,
    ...(aad ? { additionalData: toArrayBuffer(new TextEncoder().encode(aad)) } : {}),
  };
  const cipherBuf = await crypto.subtle.encrypt(algo, key, toArrayBuffer(encoded));
  return {
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(cipherBuf)),
  };
}

export async function decryptSyncPayload<T = unknown>(
  key: CryptoKey,
  ivB64: string,
  ciphertextB64: string,
  aad?: string,
): Promise<T> {
  const iv = fromBase64(ivB64);
  const cipher = fromBase64(ciphertextB64);
  const algo: AesGcmParams = {
    name: 'AES-GCM',
    iv: toArrayBuffer(iv),
    ...(aad ? { additionalData: toArrayBuffer(new TextEncoder().encode(aad)) } : {}),
  };
  const plainBuf = await crypto.subtle.decrypt(algo, key, toArrayBuffer(cipher));
  return JSON.parse(new TextDecoder().decode(plainBuf)) as T;
}

/**
 * Per-device ECDH P-256 key pair for authenticated device-to-device DEK transfer.
 */
export async function getOrCreateDeviceKeyPair(uid: string): Promise<{
  publicKeyJwk: JsonWebKey;
  privateKey: CryptoKey;
  fingerprint: string;
}> {
  const storageKey = `${DEVICE_ECDH_PREFIX}${uid}`;
  const existing = typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null;
  if (existing) {
    try {
      const parsed = JSON.parse(existing) as { pub: JsonWebKey; priv: JsonWebKey };
      const privateKey = await crypto.subtle.importKey(
        'jwk',
        parsed.priv,
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveKey'],
      );
      const fingerprint = (await sha256HexClient(JSON.stringify(parsed.pub))).slice(0, 16);
      return { publicKeyJwk: parsed.pub, privateKey, fingerprint };
    } catch {}
  }

  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  const pub = await crypto.subtle.exportKey('jwk', kp.publicKey);
  const priv = await crypto.subtle.exportKey('jwk', kp.privateKey);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(storageKey, JSON.stringify({ pub, priv }));
  }
  const fingerprint = (await sha256HexClient(JSON.stringify(pub))).slice(0, 16);
  return { publicKeyJwk: pub, privateKey: kp.privateKey, fingerprint };
}

export async function wrapDekForPeerDevice(
  dek: CryptoKey,
  myPrivateKey: CryptoKey,
  peerPublicKeyJwk: JsonWebKey,
): Promise<{ iv: string; wrappedDekBase64: string }> {
  const peerPub = await crypto.subtle.importKey(
    'jwk',
    peerPublicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const sharedAes = await crypto.subtle.deriveKey(
    { name: 'ECDH', public: peerPub },
    myPrivateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const rawDek = new Uint8Array(await crypto.subtle.exportKey('raw', dek));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, sharedAes, toArrayBuffer(rawDek)),
  );
  return { iv: toBase64(iv), wrappedDekBase64: toBase64(wrapped) };
}

export async function unwrapDekFromPeerDevice(
  uid: string,
  senderPublicKeyJwk: JsonWebKey,
  ivB64: string,
  wrappedDekBase64: string,
): Promise<string> {
  const { privateKey } = await getOrCreateDeviceKeyPair(uid);
  const senderPub = await crypto.subtle.importKey(
    'jwk',
    senderPublicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const sharedAes = await crypto.subtle.deriveKey(
    { name: 'ECDH', public: senderPub },
    privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const iv = fromBase64(ivB64);
  const wrapped = fromBase64(wrappedDekBase64);
  const rawDekBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    sharedAes,
    toArrayBuffer(wrapped),
  );
  const rawDek = new Uint8Array(rawDekBuf);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(`${DEK_STORAGE_PREFIX}${uid}`, toBase64(rawDek));
  }
  return (await sha256HexClient(rawDek)).slice(0, 16);
}

/**
 * Exports the account's DEK wrapped with a user passphrase (PBKDF2-SHA256, 310,000 iterations + AES-256-GCM).
 */
export async function exportWrappedSyncKey(uid: string, passphrase: string): Promise<string> {
  if (!passphrase || passphrase.length < 8) {
    throw new RecoveryBundleError('INVALID_PASSPHRASE', 'Recovery passphrase must be at least 8 characters.');
  }
  const syncKey = await getOrCreateLocalSyncKey(uid);
  const rawSyncKey = new Uint8Array(await crypto.subtle.exportKey('raw', syncKey));
  const keyFingerprint = (await sha256HexClient(rawSyncKey)).slice(0, 16);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const iterations = 310_000;

  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const wrappingKey = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const wrapped = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: toArrayBuffer(new TextEncoder().encode(`ayatrisya-recovery:v2:${uid}`)) },
      wrappingKey,
      toArrayBuffer(rawSyncKey),
    ),
  );
  return JSON.stringify({
    v: 2,
    kdf: 'PBKDF2-SHA256',
    iterations,
    fingerprint: keyFingerprint,
    salt: toBase64(salt),
    iv: toBase64(iv),
    wrapped: toBase64(wrapped),
  });
}

/**
 * Imports and verifies a wrapped recovery bundle, distinguishing corrupted bundles,
 * unsupported versions, and invalid passphrases.
 */
export async function importWrappedSyncKey(
  uid: string,
  bundleJson: string,
  passphrase: string,
): Promise<{ fingerprint: string }> {
  if (!passphrase) {
    throw new RecoveryBundleError('INVALID_PASSPHRASE', 'Enter your recovery passphrase.');
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(bundleJson);
  } catch {
    throw new RecoveryBundleError('CORRUPTED_BUNDLE', 'Recovery bundle is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new RecoveryBundleError('CORRUPTED_BUNDLE', 'Recovery bundle is malformed.');
  }
  const version = Number(parsed.v);
  if (version !== 1 && version !== 2) {
    throw new RecoveryBundleError(
      'UNSUPPORTED_VERSION',
      `Unsupported recovery bundle version: ${String(parsed.v ?? 'unknown')}.`,
    );
  }
  if (typeof parsed.salt !== 'string' || typeof parsed.iv !== 'string' || typeof parsed.wrapped !== 'string') {
    throw new RecoveryBundleError('CORRUPTED_BUNDLE', 'Recovery bundle is missing required cryptographic fields.');
  }

  const salt = fromBase64(parsed.salt);
  const iv = fromBase64(parsed.iv);
  const wrapped = fromBase64(parsed.wrapped);
  if (salt.byteLength < 8 || iv.byteLength !== 12 || wrapped.byteLength < 16) {
    throw new RecoveryBundleError('CORRUPTED_BUNDLE', 'Recovery bundle payload length is corrupted.');
  }

  const iterations = version === 2 ? Number(parsed.iterations || 310_000) : 120_000;
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const wrappingKey = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );

  let rawKeyBuf: ArrayBuffer;
  try {
    rawKeyBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        ...(version === 2
          ? { additionalData: toArrayBuffer(new TextEncoder().encode(`ayatrisya-recovery:v2:${uid}`)) }
          : {}),
      },
      wrappingKey,
      toArrayBuffer(wrapped),
    );
  } catch {
    throw new RecoveryBundleError(
      'INVALID_PASSPHRASE',
      'Incorrect recovery passphrase or bundle tampered (AES-GCM authentication failed).',
    );
  }

  const rawKey = new Uint8Array(rawKeyBuf);
  if (rawKey.byteLength !== 32) {
    throw new RecoveryBundleError('CORRUPTED_BUNDLE', 'Decrypted key has invalid length.');
  }
  const actualFingerprint = (await sha256HexClient(rawKey)).slice(0, 16);
  if (typeof parsed.fingerprint === 'string' && parsed.fingerprint !== actualFingerprint) {
    throw new RecoveryBundleError('CORRUPTED_BUNDLE', 'Key fingerprint mismatch.');
  }
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(`${DEK_STORAGE_PREFIX}${uid}`, toBase64(rawKey));
  }
  return { fingerprint: actualFingerprint };
}
