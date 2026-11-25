import { downloadBlob } from '@/storage/backup';

// CRC-32 Lookup Table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c;
}

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipFileEntry {
  path: string;
  data: Uint8Array | string;
}

export interface ZipBuildOptions {
  /** Optional root directory prefix (e.g. "ayatrisya-project") */
  rootFolder?: string;
  /** Exclude secret/temp files like .env, .DS_Store, Thumbs.db */
  excludeSensitiveFiles?: boolean;
}

const SENSITIVE_OR_TEMP_PATTERNS = [
  /(^|\/)\.env(\.[^/]+)?$/i,
  /(^|\/)\.git(\/|$)/i,
  /(^|\/)\.DS_Store$/i,
  /(^|\/)Thumbs\.db$/i,
  /(^|\/)[^/]+\.tmp$/i,
];

/**
 * Normalizes and validates a relative ZIP archive entry path.
 * Rejects path traversal ("..") and strips leading slashes or drive letters.
 */
export function sanitizeZipEntryPath(rawPath: string): string {
  const normalized = String(rawPath ?? '')
    .replace(/\\/g, '/')
    .replace(/^[a-zA-Z]:\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/')
    .trim();

  if (!normalized || normalized.endsWith('/')) {
    throw new Error(`Invalid empty or directory-only ZIP entry path: "${rawPath}"`);
  }

  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '..' || seg === '.' || seg === '')) {
    throw new Error(`Unsafe ZIP entry path rejected (traversal or empty segment): "${rawPath}"`);
  }

  return segments.join('/');
}

/**
 * Normalizes entries: validates relative paths, removes duplicates (preserving last entry),
 * optionally wraps in a clean root folder and filters temporary/secret files.
 */
export function prepareZipEntries(
  entries: ZipFileEntry[],
  options: ZipBuildOptions = {},
): Array<{ path: string; data: Uint8Array }> {
  const encoder = new TextEncoder();
  const rootPrefix = options.rootFolder
    ? options.rootFolder.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'ayatrisya-project'
    : '';

  const deduped = new Map<string, Uint8Array>();

  for (const entry of entries) {
    const cleanRel = sanitizeZipEntryPath(entry.path);
    if (options.excludeSensitiveFiles && SENSITIVE_OR_TEMP_PATTERNS.some((re) => re.test(cleanRel))) {
      continue;
    }
    const finalPath =
      rootPrefix && !cleanRel.startsWith(`${rootPrefix}/`) ? `${rootPrefix}/${cleanRel}` : cleanRel;
    const rawData = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
    deduped.set(finalPath, rawData);
  }

  return Array.from(deduped.entries()).map(([path, data]) => ({ path, data }));
}

/**
 * Creates a standard uncompressed ZIP file (STORE mode) in memory with UTF-8 flag (0x0800),
 * validated relative paths, and accurate central directory offsets.
 */
export function buildZipArchive(entries: ZipFileEntry[], options: ZipBuildOptions = {}): Uint8Array {
  const prepared = prepareZipEntries(entries, options);
  const encoder = new TextEncoder();
  const fileHeaders: Uint8Array[] = [];
  const fileRecords: Uint8Array[] = [];

  let currentOffset = 0;

  for (const entry of prepared) {
    const rawData = entry.data;
    const filenameBytes = encoder.encode(entry.path);
    const uncompressedSize = rawData.length;
    const fileCrc = crc32(rawData);

    // Local file header (30 bytes + name). Flag 0x0800 = UTF-8 filename encoding.
    const localHeader = new Uint8Array(30 + filenameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed to extract (2.0)
    lv.setUint16(6, 0x0800, true); // General purpose bit flag: UTF-8 filename
    lv.setUint16(8, 0, true); // Compression method (0 = store)
    lv.setUint16(10, 0, true); // Last mod file time
    lv.setUint16(12, 0x5421, true); // Last mod file date
    lv.setUint32(14, fileCrc, true); // CRC-32
    lv.setUint32(18, uncompressedSize, true); // Compressed size
    lv.setUint32(22, uncompressedSize, true); // Uncompressed size
    lv.setUint16(26, filenameBytes.length, true); // File name length
    lv.setUint16(28, 0, true); // Extra field length
    localHeader.set(filenameBytes, 30);

    // Central directory header (46 bytes + name)
    const centralHeader = new Uint8Array(46 + filenameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory file header signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed to extract (2.0)
    cv.setUint16(8, 0x0800, true); // General purpose bit flag: UTF-8 filename
    cv.setUint16(10, 0, true); // Compression method (0 = store)
    cv.setUint16(12, 0, true); // Last mod file time
    cv.setUint16(14, 0x5421, true); // Last mod file date
    cv.setUint32(16, fileCrc, true); // CRC-32
    cv.setUint32(20, uncompressedSize, true); // Compressed size
    cv.setUint32(24, uncompressedSize, true); // Uncompressed size
    cv.setUint16(28, filenameBytes.length, true); // File name length
    cv.setUint16(30, 0, true); // Extra field length
    cv.setUint16(32, 0, true); // File comment length
    cv.setUint16(34, 0, true); // Disk number start
    cv.setUint16(36, 0, true); // Internal file attributes
    cv.setUint32(38, 0, true); // External file attributes
    cv.setUint32(42, currentOffset, true); // Relative offset of local header
    centralHeader.set(filenameBytes, 46);

    fileRecords.push(localHeader, rawData);
    fileHeaders.push(centralHeader);

    currentOffset += localHeader.length + rawData.length;
  }

  // End of central directory record (22 bytes)
  const centralDirSize = fileHeaders.reduce((acc, h) => acc + h.length, 0);
  const endRecord = new Uint8Array(22);
  const ev = new DataView(endRecord.buffer);
  ev.setUint32(0, 0x06054b50, true); // End of central dir signature
  ev.setUint16(4, 0, true); // Number of this disk
  ev.setUint16(6, 0, true); // Disk where central directory starts
  ev.setUint16(8, prepared.length, true); // Number of central directory records on this disk
  ev.setUint16(10, prepared.length, true); // Total number of central directory records
  ev.setUint32(12, centralDirSize, true); // Size of central directory
  ev.setUint32(16, currentOffset, true); // Offset of start of central directory
  ev.setUint16(20, 0, true); // Comment length

  const totalLength = currentOffset + centralDirSize + 22;
  const result = new Uint8Array(totalLength);
  let pos = 0;

  for (const part of fileRecords) {
    result.set(part, pos);
    pos += part.length;
  }
  for (const part of fileHeaders) {
    result.set(part, pos);
    pos += part.length;
  }
  result.set(endRecord, pos);

  return result;
}

export interface ParsedZipValidationResult {
  valid: boolean;
  entryCount: number;
  entries: Array<{ path: string; size: number; crc32: number; data: Uint8Array }>;
  errors: string[];
}

/**
 * Validates and parses a STORE-mode ZIP archive, verifying EOCD, central directory,
 * local headers, path safety, duplicate entries, and CRC-32 checksums.
 */
export function parseAndValidateZipArchive(bytes: Uint8Array): ParsedZipValidationResult {
  const errors: string[] = [];
  const entries: Array<{ path: string; size: number; crc32: number; data: Uint8Array }> = [];

  if (!(bytes instanceof Uint8Array) || bytes.length < 22) {
    return { valid: false, entryCount: 0, entries, errors: ['Archive is smaller than minimum 22-byte EOCD record.'] };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    return { valid: false, entryCount: 0, entries, errors: ['Missing ZIP End of Central Directory (EOCD) signature.'] };
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (cdOffset + cdSize > eocdOffset) {
    return { valid: false, entryCount: 0, entries, errors: ['ZIP central directory bounds exceed archive size.'] };
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const seenPaths = new Set<string>();
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > eocdOffset) {
      errors.push(`Central directory entry ${i} truncated.`);
      break;
    }
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      errors.push(`Invalid central directory signature at entry ${i}.`);
      break;
    }
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);

    const path = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    if (seenPaths.has(path)) {
      errors.push(`Duplicate archive path detected: ${path}`);
    }
    seenPaths.add(path);

    if (path.startsWith('/') || path.includes('..')) {
      errors.push(`Unsafe path in archive: ${path}`);
    }

    if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== 0x04034b50) {
      errors.push(`Invalid local file header for "${path}".`);
      continue;
    }
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      errors.push(`File payload out of bounds for "${path}".`);
      continue;
    }

    const payload = bytes.subarray(dataStart, dataEnd);
    if (method === 0) {
      const actualCrc = crc32(payload);
      if (actualCrc !== expectedCrc || payload.length !== uncompressedSize) {
        errors.push(`CRC-32 or size mismatch for "${path}".`);
      }
    }

    entries.push({ path, size: uncompressedSize, crc32: expectedCrc, data: payload });
  }

  return {
    valid: errors.length === 0 && entries.length === totalEntries,
    entryCount: entries.length,
    entries,
    errors,
  };
}

export function downloadZip(filename: string, entries: ZipFileEntry[], options: ZipBuildOptions = {}): void {
  const bytes = buildZipArchive(entries, options);
  const validation = parseAndValidateZipArchive(bytes);
  if (!validation.valid) {
    throw new Error(`ZIP validation failed: ${validation.errors.join('; ')}`);
  }
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/zip' });
  downloadBlob(blob, filename.endsWith('.zip') ? filename : `${filename}.zip`);
}
