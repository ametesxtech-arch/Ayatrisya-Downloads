import { MAX_FILE_BYTES, validateFile } from '@/storage/files';

export type UploadStage =
  | 'preparing'
  | 'uploading'
  | 'verifying'
  | 'uploaded'
  | 'analyzing'
  | 'generating'
  | 'completed'
  | 'failed';

export interface UploadProgressSnapshot {
  uploadId?: string;
  fileName: string;
  stage: UploadStage;
  bytesUploaded: number;
  totalBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  retryCount: number;
  deduplicated?: boolean;
  error?: string;
}

export interface HighSpeedUploadResult {
  uploadId: string;
  fileName: string;
  totalBytes: number;
  sha256: string;
  deduplicated: boolean;
  durationMs: number;
  averageSpeedBps: number;
  retryCount: number;
}

const SMALL_FILE_DIRECT_LIMIT = 8 * 1024 * 1024; // 8 MB fast path
const RESUME_STORAGE_PREFIX = 'ayatrisya:upload-resume:';

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function chooseChunkSize(fileSize: number): number {
  if (fileSize <= 100 * 1024 * 1024) return 4 * 1024 * 1024; // 4 MB
  return 8 * 1024 * 1024; // 8 MB for 100–623 MB
}

function saveResumeSession(fileKey: string, uploadId: string): void {
  try {
    localStorage.setItem(`${RESUME_STORAGE_PREFIX}${fileKey}`, uploadId);
  } catch {}
}

function loadResumeSession(fileKey: string): string | null {
  try {
    return localStorage.getItem(`${RESUME_STORAGE_PREFIX}${fileKey}`);
  } catch {
    return null;
  }
}

function clearResumeSession(fileKey: string): void {
  try {
    localStorage.removeItem(`${RESUME_STORAGE_PREFIX}${fileKey}`);
  } catch {}
}

/**
 * High-speed adaptive uploader supporting up to 623 MB per file:
 * - Files <= 8 MB use single-request direct binary upload (no chunk overhead).
 * - Files > 8 MB use parallel (3x) resumable chunked uploads with per-chunk SHA-256 verification.
 * - Reports real bytes, real transfer speed, and ETA without fabricated percentages.
 */
export async function uploadFileHighSpeed(params: {
  file: File;
  apiBaseUrl: string;
  getIdToken: () => Promise<string>;
  onProgress?: (snapshot: UploadProgressSnapshot) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<HighSpeedUploadResult> {
  const { file, apiBaseUrl, getIdToken, onProgress, signal, fetchImpl } = params;
  const doFetch = fetchImpl || ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const base = apiBaseUrl.replace(/\/+$/, '');
  const startedAt = Date.now();
  let retryCount = 0;

  validateFile(file);
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`File exceeds maximum 623 MB limit.`);
  }

  onProgress?.({
    fileName: file.name,
    stage: 'preparing',
    bytesUploaded: 0,
    totalBytes: file.size,
    speedBytesPerSec: 0,
    etaSeconds: null,
    retryCount: 0,
  });

  const token = await getIdToken();

  // ------------------------------------------------------------------
  // Fast Path: Small Files (<= 8 MB) — single binary request
  // ------------------------------------------------------------------
  if (file.size <= SMALL_FILE_DIRECT_LIMIT) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const fileHash = await sha256Hex(bytes);

    onProgress?.({
      fileName: file.name,
      stage: 'uploading',
      bytesUploaded: 0,
      totalBytes: file.size,
      speedBytesPerSec: 0,
      etaSeconds: null,
      retryCount: 0,
    });

    const res = await doFetch(`${base}/api/uploads/direct`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'x-file-name': file.name,
        'x-mime-type': file.type || 'application/octet-stream',
        'x-file-hash': fileHash,
      },
      body: bytes,
      signal,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Upload failed (HTTP ${res.status}).`);
    }

    const data = await res.json();
    const durationMs = Math.max(1, Date.now() - startedAt);
    const avgSpeed = Math.round((file.size / durationMs) * 1000);

    onProgress?.({
      uploadId: data.uploadId,
      fileName: file.name,
      stage: 'completed',
      bytesUploaded: file.size,
      totalBytes: file.size,
      speedBytesPerSec: avgSpeed,
      etaSeconds: 0,
      retryCount: 0,
      deduplicated: Boolean(data.deduplicated),
    });

    return {
      uploadId: data.uploadId,
      fileName: file.name,
      totalBytes: file.size,
      sha256: data.sha256 || fileHash,
      deduplicated: Boolean(data.deduplicated),
      durationMs,
      averageSpeedBps: avgSpeed,
      retryCount: 0,
    };
  }

  // ------------------------------------------------------------------
  // Multipart Resumable Parallel Path: Large Files (> 8 MB up to 623 MB)
  // ------------------------------------------------------------------
  const chunkSize = chooseChunkSize(file.size);
  const totalChunks = Math.ceil(file.size / chunkSize);
  const fileKey = `${file.name}:${file.size}:${file.lastModified}`;
  let uploadId = loadResumeSession(fileKey);
  const alreadyUploaded = new Set<number>();

  if (uploadId) {
    const statusRes = await doFetch(`${base}/api/uploads/${encodeURIComponent(uploadId)}/status`, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
    if (statusRes.ok) {
      const st = await statusRes.json();
      for (const idx of st.uploadedChunks || []) {
        alreadyUploaded.add(idx);
      }
    } else {
      uploadId = null;
    }
  }

  if (!uploadId) {
    const initRes = await doFetch(`${base}/api/uploads/init`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type || 'application/octet-stream',
        totalChunks,
      }),
      signal,
    });
    if (!initRes.ok) {
      const err = await initRes.json().catch(() => ({}));
      throw new Error(err.error || `Failed to initialize upload (${initRes.status}).`);
    }
    const initData = await initRes.json();
    uploadId = initData.uploadId as string;
    if (initData.deduplicated) {
      const durationMs = Math.max(1, Date.now() - startedAt);
      onProgress?.({
        uploadId,
        fileName: file.name,
        stage: 'completed',
        bytesUploaded: file.size,
        totalBytes: file.size,
        speedBytesPerSec: Math.round((file.size / durationMs) * 1000),
        etaSeconds: 0,
        retryCount: 0,
        deduplicated: true,
      });
      return {
        uploadId,
        fileName: file.name,
        totalBytes: file.size,
        sha256: initData.sha256 || '',
        deduplicated: true,
        durationMs,
        averageSpeedBps: Math.round((file.size / durationMs) * 1000),
        retryCount: 0,
      };
    }
    saveResumeSession(fileKey, uploadId);
  }

  let bytesUploaded = alreadyUploaded.size * chunkSize;
  const pendingIndices: number[] = [];
  for (let i = 0; i < totalChunks; i++) {
    if (!alreadyUploaded.has(i)) pendingIndices.push(i);
  }

  const concurrency = 3;
  let cursor = 0;

  const uploadSingleChunk = async (chunkIndex: number) => {
    const start = chunkIndex * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    const slice = new Uint8Array(await file.slice(start, end).arrayBuffer());
    const checksum = await sha256Hex(slice);

    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) throw new DOMException('Upload cancelled', 'AbortError');
      try {
        const chunkRes = await doFetch(`${base}/api/uploads/${encodeURIComponent(uploadId!)}/chunk`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/octet-stream',
            'x-chunk-index': String(chunkIndex),
            'x-chunk-checksum': checksum,
          },
          body: slice,
          signal,
        });
        if (!chunkRes.ok) {
          throw new Error(`Chunk ${chunkIndex} failed (HTTP ${chunkRes.status}).`);
        }
        bytesUploaded = Math.min(file.size, bytesUploaded + slice.length);
        const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
        const speed = Math.round(bytesUploaded / elapsedSec);
        const remaining = Math.max(0, file.size - bytesUploaded);
        onProgress?.({
          uploadId: uploadId!,
          fileName: file.name,
          stage: 'uploading',
          bytesUploaded,
          totalBytes: file.size,
          speedBytesPerSec: speed,
          etaSeconds: speed > 0 ? Math.ceil(remaining / speed) : null,
          retryCount,
        });
        return;
      } catch (err) {
        if (signal?.aborted) throw err;
        if (attempt === 2) throw err;
        retryCount++;
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
  };

  const workers = Array.from({ length: Math.min(concurrency, pendingIndices.length) }, async () => {
    while (cursor < pendingIndices.length) {
      const idx = pendingIndices[cursor++];
      await uploadSingleChunk(idx);
    }
  });
  await Promise.all(workers);

  onProgress?.({
    uploadId: uploadId!,
    fileName: file.name,
    stage: 'verifying',
    bytesUploaded: file.size,
    totalBytes: file.size,
    speedBytesPerSec: 0,
    etaSeconds: 0,
    retryCount,
  });

  const completeRes = await doFetch(`${base}/api/uploads/${encodeURIComponent(uploadId!)}/complete`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
    signal,
  });
  if (!completeRes.ok) {
    const err = await completeRes.json().catch(() => ({}));
    throw new Error(err.error || 'Upload verification failed.');
  }

  const completeData = await completeRes.json();
  clearResumeSession(fileKey);

  const durationMs = Math.max(1, Date.now() - startedAt);
  const averageSpeedBps = Math.round((file.size / durationMs) * 1000);

  onProgress?.({
    uploadId: uploadId!,
    fileName: file.name,
    stage: 'completed',
    bytesUploaded: file.size,
    totalBytes: file.size,
    speedBytesPerSec: averageSpeedBps,
    etaSeconds: 0,
    retryCount,
  });

  return {
    uploadId: uploadId!,
    fileName: file.name,
    totalBytes: file.size,
    sha256: completeData.sha256 || '',
    deduplicated: false,
    durationMs,
    averageSpeedBps,
    retryCount,
  };
}
