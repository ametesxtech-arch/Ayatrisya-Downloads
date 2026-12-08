import { describe, it, expect, vi } from 'vitest';
import { MAX_FILE_BYTES, MAX_ATTACHMENTS_COUNT, validateFile, validateFilesBatch } from '@/storage/files';
import { uploadFileHighSpeed, type UploadProgressSnapshot } from '@/lib/high-speed-upload';

describe('Ayatrisya High-Speed 800 MB Upload Pipeline', () => {
  it('enforces 800 MB per-file / aggregate limit and max 10 files per batch', () => {
    expect(MAX_FILE_BYTES).toBe(800 * 1024 * 1024);
    expect(MAX_ATTACHMENTS_COUNT).toBe(10);
    expect(() => validateFile({ name: 'video.mp4', size: MAX_FILE_BYTES, type: 'video/mp4' })).not.toThrow();
    expect(() => validateFile({ name: 'too-big.mp4', size: MAX_FILE_BYTES + 1, type: 'video/mp4' })).toThrow(/800 MB/);
    expect(() =>
      validateFilesBatch([
        { name: 'a.mp4', size: 450 * 1024 * 1024, type: 'video/mp4' },
        { name: 'b.mp4', size: 450 * 1024 * 1024, type: 'video/mp4' },
      ]),
    ).toThrow(/800 MB/);
    expect(() =>
      validateFilesBatch(
        Array.from({ length: 11 }, (_, i) => ({ name: `photo-${i}.png`, size: 1024, type: 'image/png' })),
      ),
    ).toThrow(/10 files/);
  });

  it('uses single-request direct upload for small files (2.2 MB / 6.5 MB) with real progress', async () => {
    const buf = new Uint8Array(2.2 * 1024 * 1024);
    const file = new File([buf], 'photo.png', { type: 'image/png' });
    const stages: UploadProgressSnapshot['stage'][] = [];

    const mockFetch = vi.fn(async (url: RequestInfo | URL) => {
      expect(String(url)).toContain('/api/uploads/direct');
      return new Response(
        JSON.stringify({ success: true, uploadId: 'upl_small', sha256: 'abc', deduplicated: false }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const res = await uploadFileHighSpeed({
      file,
      apiBaseUrl: 'https://api.example.com',
      getIdToken: async () => 'tok',
      fetchImpl: mockFetch as any,
      onProgress: (snap) => stages.push(snap.stage),
    });

    expect(res.uploadId).toBe('upl_small');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(stages).toEqual(['preparing', 'uploading', 'completed']);
  });

  it('uses parallel chunked resumable upload for files > 8 MB', async () => {
    const buf = new Uint8Array(10 * 1024 * 1024); // 10 MB -> 3 chunks of 4 MB/4 MB/2 MB
    const file = new File([buf], 'clip.mp4', { type: 'video/mp4' });
    const stages = new Set<string>();
    let chunkCalls = 0;

    const mockFetch = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.endsWith('/api/uploads/init')) {
        return new Response(JSON.stringify({ uploadId: 'upl_big', deduplicated: false }), { status: 201 });
      }
      if (u.includes('/chunk')) {
        chunkCalls++;
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (u.endsWith('/complete')) {
        return new Response(JSON.stringify({ success: true, sha256: 'deadbeef' }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${u}`);
    });

    const res = await uploadFileHighSpeed({
      file,
      apiBaseUrl: 'https://api.example.com',
      getIdToken: async () => 'tok',
      fetchImpl: mockFetch as any,
      onProgress: (snap) => stages.add(snap.stage),
    });

    expect(res.uploadId).toBe('upl_big');
    expect(chunkCalls).toBe(3);
    expect(stages.has('preparing')).toBe(true);
    expect(stages.has('uploading')).toBe(true);
    expect(stages.has('verifying')).toBe(true);
    expect(stages.has('completed')).toBe(true);
  });
});
