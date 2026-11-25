import { MAX_UPLOAD } from '@/lib/format';
import type { ActivityEvent, MessageAttachment, VideoFrameAttachment } from './types';

export type AttachmentKind = 'image' | 'video' | 'audio' | 'document' | 'unsupported';

const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const VIDEO_EXTENSIONS = /\.(mp4|webm|mov|m4v|mkv|avi)$/i;
const AUDIO_EXTENSIONS = /\.(mp3|wav|ogg|m4a|aac|flac|webm)$/i;
const TEXT_DOC_EXTENSIONS = /\.(txt|md|csv|json|ts|tsx|js|jsx|py|html|css|yaml|yml|xml|sql|rs|go|c|cpp|h)$/i;

export function classifyAttachmentKind(file: Pick<File, 'name' | 'type'>): AttachmentKind {
  const mime = (file.type || '').toLowerCase();
  const name = file.name || '';
  if (mime.startsWith('image/') || (!mime && IMAGE_EXTENSIONS.test(name))) return 'image';
  if (mime.startsWith('video/') || (!mime && VIDEO_EXTENSIONS.test(name))) return 'video';
  if (mime.startsWith('audio/') || (!mime && AUDIO_EXTENSIONS.test(name))) return 'audio';
  if (
    mime === 'application/pdf' ||
    name.toLowerCase().endsWith('.pdf') ||
    mime.startsWith('text/') ||
    TEXT_DOC_EXTENSIONS.test(name)
  ) {
    return 'document';
  }
  return 'unsupported';
}

export function formatTimestampLabel(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Attachment inspection cancelled', 'AbortError');
  }
}

async function readMagicBytes(file: File, count = 12): Promise<Uint8Array | null> {
  if (typeof file.slice !== 'function') return null;
  try {
    const slice = file.slice(0, count);
    if (typeof slice.arrayBuffer !== 'function') return null;
    const buf = await slice.arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

export async function validateAttachment(file: File, signal?: AbortSignal): Promise<AttachmentKind> {
  throwIfAborted(signal);
  if (!file || file.size <= 0) {
    throw new Error(`"${file?.name || 'Attachment'}" is empty (0 bytes) or corrupted.`);
  }
  if (file.size > MAX_UPLOAD) {
    throw new Error(`"${file.name}" exceeds the maximum supported attachment size.`);
  }

  const kind = classifyAttachmentKind(file);
  if (kind === 'unsupported') {
    throw new Error(`Unsupported attachment format for "${file.name}" (${file.type || 'unknown'}).`);
  }

  // Basic magic-byte integrity check for binary images & PDFs when bytes are readable
  const header = await readMagicBytes(file, 12);
  if (header && header.length >= 4) {
    const mime = (file.type || '').toLowerCase();
    if (mime === 'image/png' && !(header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47)) {
      throw new Error(`"${file.name}" appears corrupted (invalid PNG signature).`);
    }
    if ((mime === 'image/jpeg' || mime === 'image/jpg') && !(header[0] === 0xff && header[1] === 0xd8)) {
      throw new Error(`"${file.name}" appears corrupted (invalid JPEG signature).`);
    }
    if (mime === 'application/pdf' && !(header[0] === 0x25 && header[1] === 0x50 && header[2] === 0x44 && header[3] === 0x46)) {
      throw new Error(`"${file.name}" appears corrupted (invalid PDF header).`);
    }
  }

  return kind;
}

function fileToBase64(file: File, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const onAbort = () => {
      reader.abort();
      reject(new DOMException('Attachment read cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      const dataUrl = String(reader.result || '');
      resolve(dataUrl.replace(/^data:[^;]+;base64,/, ''));
    };
    reader.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error(`Failed to read "${file.name}".`));
    };
    reader.readAsDataURL(file);
  });
}

function fileToText(file: File, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const onAbort = () => {
      reader.abort();
      reject(new DOMException('Attachment read cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve(String(reader.result || ''));
    };
    reader.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error(`Failed to read "${file.name}".`));
    };
    reader.readAsText(file);
  });
}

async function inspectImageFile(
  file: File,
  signal?: AbortSignal,
): Promise<{ width?: number; height?: number; thumbnailDataUrl?: string }> {
  throwIfAborted(signal);
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof Image === 'undefined') {
    return {};
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const onAbort = () => reject(new DOMException('Image inspection cancelled', 'AbortError'));
      signal?.addEventListener('abort', onAbort, { once: true });
      el.onload = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve(el);
      };
      el.onerror = () => {
        signal?.removeEventListener('abort', onAbort);
        reject(new Error(`"${file.name}" could not be decoded as a valid image.`));
      };
      el.src = objectUrl;
    });

    const width = img.naturalWidth || undefined;
    const height = img.naturalHeight || undefined;

    let thumbnailDataUrl: string | undefined;
    if (width && height && typeof document !== 'undefined') {
      const maxEdge = 320;
      const scale = Math.min(1, maxEdge / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        thumbnailDataUrl = canvas.toDataURL('image/jpeg', 0.78);
      }
    }
    return { width, height, thumbnailDataUrl };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function extractVideoFrames(
  file: File,
  options: { maxFrames?: number; signal?: AbortSignal; onMetadata?: (meta: { durationSec: number; width: number; height: number }) => void },
): Promise<{
  durationSec: number;
  width: number;
  height: number;
  thumbnailDataUrl?: string;
  frames: VideoFrameAttachment[];
  samplingNote: string;
}> {
  throwIfAborted(options.signal);
  if (
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof document === 'undefined'
  ) {
    throw new Error(`Video frame extraction is unavailable in this environment for "${file.name}".`);
  }

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.muted = true;
  video.playsInline = true;

  try {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(new DOMException('Video inspection cancelled', 'AbortError'));
      options.signal?.addEventListener('abort', onAbort, { once: true });
      video.onloadedmetadata = () => {
        options.signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      video.onerror = () => {
        options.signal?.removeEventListener('abort', onAbort);
        reject(new Error(`"${file.name}" could not be decoded as a valid video.`));
      };
      video.src = objectUrl;
    });

    const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const width = video.videoWidth || 0;
    const height = video.videoHeight || 0;
    options.onMetadata?.({ durationSec, width, height });

    const maxFrames = Math.min(options.maxFrames ?? 6, 8);
    const sampleCount = durationSec > 0 ? Math.min(maxFrames, Math.max(2, Math.ceil(durationSec / 8))) : 1;
    const timestamps =
      durationSec > 0
        ? Array.from({ length: sampleCount }, (_, idx) =>
            sampleCount === 1 ? 0 : Math.min(Math.max(0, durationSec - 0.1), (idx / (sampleCount - 1)) * durationSec),
          )
        : [0];

    const canvas = document.createElement('canvas');
    const targetW = width > 0 ? Math.min(width, 640) : 640;
    const targetH = width > 0 && height > 0 ? Math.max(1, Math.round((targetW / width) * height)) : 360;
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error(`Unable to initialize frame canvas for "${file.name}".`);
    }

    const frames: VideoFrameAttachment[] = [];
    for (const ts of timestamps) {
      throwIfAborted(options.signal);
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('Frame extraction cancelled', 'AbortError'));
        options.signal?.addEventListener('abort', onAbort, { once: true });
        video.onseeked = () => {
          options.signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        video.onerror = () => {
          options.signal?.removeEventListener('abort', onAbort);
          reject(new Error(`Frame extraction failed at ${formatTimestampLabel(ts)} in "${file.name}".`));
        };
        video.currentTime = ts;
      });
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
      frames.push({
        timestampSec: Number(ts.toFixed(2)),
        timestampLabel: formatTimestampLabel(ts),
        mimeType: 'image/jpeg',
        dataBase64: dataUrl.replace(/^data:[^;]+;base64,/, ''),
      });
    }

    if (frames.length === 0) {
      throw new Error(`No readable frames could be extracted from "${file.name}".`);
    }

    const thumbnailDataUrl = `data:${frames[0].mimeType};base64,${frames[0].dataBase64}`;
    const labels = frames.map((f) => f.timestampLabel).join(', ');
    const samplingNote = `Sampled ${frames.length} key frame${frames.length === 1 ? '' : 's'} at [${labels}] out of ${formatTimestampLabel(durationSec)} total duration (selected frames only, not the full continuous video).`;

    return {
      durationSec,
      width,
      height,
      thumbnailDataUrl,
      frames,
      samplingNote,
    };
  } finally {
    video.removeAttribute('src');
    video.load?.();
    URL.revokeObjectURL(objectUrl);
  }
}

export interface InspectAttachmentsOptions {
  signal?: AbortSignal;
  visionSupported?: boolean;
  onActivity?: (event: ActivityEvent) => void;
}

export async function inspectAndPrepareAttachments(
  files: File[],
  options: InspectAttachmentsOptions = {},
): Promise<MessageAttachment[]> {
  const results: MessageAttachment[] = [];
  if (files.length === 0) return results;

  options.onActivity?.({
    state: 'receiving_attachment',
    detail: files.length === 1 ? `Receiving ${files[0].name}` : `Receiving ${files.length} attachments`,
    timestamp: Date.now(),
  });

  for (const file of files) {
    throwIfAborted(options.signal);

    options.onActivity?.({
      state: 'validating_attachment',
      detail: `Validating ${file.name}`,
      timestamp: Date.now(),
    });
    const kind = await validateAttachment(file, options.signal);

    if ((kind === 'image' || kind === 'video') && options.visionSupported === false) {
      throw new Error(
        `The selected model does not support ${kind} analysis for "${file.name}". Switch to a vision-capable model.`,
      );
    }

    if (kind === 'image') {
      options.onActivity?.({
        state: 'inspecting_image',
        detail: `Inspecting image ${file.name}`,
        timestamp: Date.now(),
      });
      const meta = await inspectImageFile(file, options.signal);

      options.onActivity?.({
        state: 'preparing_image',
        detail: meta.width && meta.height ? `Preparing preview (${meta.width}x${meta.height})` : `Preparing ${file.name}`,
        timestamp: Date.now(),
      });
      const dataBase64 = await fileToBase64(file, options.signal);
      results.push({
        name: file.name,
        mimeType: file.type || 'image/jpeg',
        dataBase64,
        size: file.size,
        width: meta.width,
        height: meta.height,
        thumbnailDataUrl: meta.thumbnailDataUrl,
      });
    } else if (kind === 'video') {
      options.onActivity?.({
        state: 'inspecting_video',
        detail: `Inspecting video ${file.name}`,
        timestamp: Date.now(),
      });
      options.onActivity?.({
        state: 'extracting_video_frames',
        detail: `Extracting key frames from ${file.name}`,
        timestamp: Date.now(),
      });
      const extracted = await extractVideoFrames(file, { signal: options.signal });
      results.push({
        name: file.name,
        mimeType: file.type || 'video/mp4',
        size: file.size,
        width: extracted.width || undefined,
        height: extracted.height || undefined,
        durationSec: extracted.durationSec,
        thumbnailDataUrl: extracted.thumbnailDataUrl,
        samplingNote: extracted.samplingNote,
        frames: extracted.frames,
      });
    } else if (kind === 'audio') {
      options.onActivity?.({
        state: 'processing_audio',
        detail: `Processing audio ${file.name}`,
        timestamp: Date.now(),
      });
      const dataBase64 = await fileToBase64(file, options.signal);
      results.push({
        name: file.name,
        mimeType: file.type || 'audio/mpeg',
        dataBase64,
        size: file.size,
      });
    } else if (kind === 'document') {
      options.onActivity?.({
        state: 'reading_document',
        detail: `Reading document ${file.name}`,
        timestamp: Date.now(),
      });
      if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
        const dataBase64 = await fileToBase64(file, options.signal);
        results.push({
          name: file.name,
          mimeType: 'application/pdf',
          dataBase64,
          size: file.size,
        });
      } else {
        const textContent = await fileToText(file, options.signal);
        results.push({
          name: file.name,
          mimeType: file.type || 'text/plain',
          textContent,
          size: file.size,
        });
      }
    }
  }

  return results;
}
