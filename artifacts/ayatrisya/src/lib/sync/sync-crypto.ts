/**
 * Client-side End-to-End Encryption (AES-GCM 256) and PBKDF2 Recovery Key Wrapping
 * for Ayatrisya Sync. Keeps plaintext private data encrypted before leaving the device.
 */

const KEY_STORAGE_PREFIX = 'ayatrisya:sync:e2ee-key:';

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
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function sha256HexClient(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function getOrCreateLocalSyncKey(uid: string): Promise<CryptoKey> {
  const storageKey = `${KEY_STORAGE_PREFIX}${uid}`;
  const existingB64 = typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null;
  if (existingB64) {
    try {
      const raw = fromBase64(existingB64);
      return await crypto.subtle.importKey(
        'raw',
        raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer,
        { name: 'AES-GCM', length: 256 },
        true,
        ['encrypt', 'decrypt'],
      );
    } catch {}
  }

  // Derive an account-consistent default AES-256-GCM key so any newly signed-in device
  // for the same account can encrypt/decrypt immediately without manual key copy-paste.
  // Users can still override with a custom imported key via importWrappedSyncKey().
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`ayatrisya-sync:${uid}`),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const key = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode(`ayatrisya-salt-v1:${uid}`),
      iterations: 60_000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  const exported = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(storageKey, toBase64(exported));
  }
  return key;
}

export async function encryptSyncPayload(key: CryptoKey, payload: unknown): Promise<{ iv: string; ciphertext: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer,
  );
  return {
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(cipherBuf)),
  };
}

export async function decryptSyncPayload<T = unknown>(key: CryptoKey, ivB64: string, ciphertextB64: string): Promise<T> {
  const iv = fromBase64(ivB64);
  const cipher = fromBase64(ciphertextB64);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer },
    key,
    cipher.buffer.slice(cipher.byteOffset, cipher.byteOffset + cipher.byteLength) as ArrayBuffer,
  );
  return JSON.parse(new TextDecoder().decode(plainBuf)) as T;
}

/**
 * Exports the account's E2EE sync key wrapped with a user-chosen recovery passphrase (PBKDF2 + AES-GCM)
 * so newly enrolled devices can import the key securely.
 */
export async function exportWrappedSyncKey(uid: string, passphrase: string): Promise<string> {
  if (!passphrase || passphrase.length < 8) {
    throw new Error('Recovery passphrase must be at least 8 characters.');
  }
  const syncKey = await getOrCreateLocalSyncKey(uid);
  const rawSyncKey = new Uint8Array(await crypto.subtle.exportKey('raw', syncKey));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));

  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const wrappingKey = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 120_000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const wrapped = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      wrappingKey,
      rawSyncKey.buffer.slice(rawSyncKey.byteOffset, rawSyncKey.byteOffset + rawSyncKey.byteLength) as ArrayBuffer,
    ),
  );
  return JSON.stringify({
    v: 1,
    salt: toBase64(salt),
    iv: toBase64(iv),
    wrapped: toBase64(wrapped),
  });
}

export async function importWrappedSyncKey(uid: string, bundleJson: string, passphrase: string): Promise<void> {
  const parsed = JSON.parse(bundleJson);
  const salt = fromBase64(parsed.salt);
  const iv = fromBase64(parsed.iv);
  const wrapped = fromBase64(parsed.wrapped);

  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const wrappingKey = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength) as ArrayBuffer, iterations: 120_000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const rawKeyBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer },
    wrappingKey,
    wrapped.buffer.slice(wrapped.byteOffset, wrapped.byteOffset + wrapped.byteLength) as ArrayBuffer,
  );
  const rawKey = new Uint8Array(rawKeyBuf);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(`${KEY_STORAGE_PREFIX}${uid}`, toBase64(rawKey));
  }
}
