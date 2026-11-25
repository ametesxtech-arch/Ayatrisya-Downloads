import React from 'react';
// @ts-ignore
globalThis.React = React;
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  classifyAttachmentKind,
  formatTimestampLabel,
  inspectAndPrepareAttachments,
  validateAttachment,
} from '@/ai/multimodal-inspector';
import { ActivityIndicator } from '@/components/chat/ActivityIndicator';
import type { ActivityEvent } from '@/ai/types';

function makeMockFile(name: string, type: string, bytes: number[] | string): File {
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
  return new File([data], name, { type });
}

// Stub FileReader for Node Vitest environment
class MockFileReader {
  result: string | ArrayBuffer | null = null;
  onload: ((ev: any) => void) | null = null;
  onerror: ((ev: any) => void) | null = null;
  abort() {}
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((buf) => {
      const b64 = Buffer.from(buf).toString('base64');
      this.result = `data:${blob.type || 'application/octet-stream'};base64,${b64}`;
      this.onload?.({});
    });
  }
  readAsText(blob: Blob) {
    void blob.text().then((txt) => {
      this.result = txt;
      this.onload?.({});
    });
  }
}
vi.stubGlobal('FileReader', MockFileReader);

const VALID_PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d];
const VALID_JPEG_BYTES = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46];
const VALID_PDF_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37];

describe('Multimodal Attachment Inspection & Activity States', () => {
  it('handles single image upload and emits real image inspection states', async () => {
    const events: ActivityEvent[] = [];
    const png = makeMockFile('diagram.png', 'image/png', VALID_PNG_BYTES);

    const prepared = await inspectAndPrepareAttachments([png], {
      visionSupported: true,
      onActivity: (ev) => events.push(ev),
    });

    expect(prepared).toHaveLength(1);
    expect(prepared[0].name).toBe('diagram.png');
    expect(prepared[0].mimeType).toBe('image/png');
    expect(prepared[0].dataBase64).toBe(Buffer.from(VALID_PNG_BYTES).toString('base64'));
    expect(events.map((e) => e.state)).toEqual([
      'receiving_attachment',
      'validating_attachment',
      'inspecting_image',
      'preparing_image',
    ]);
  });

  it('handles multiple image uploads including high-res / text-containing images', async () => {
    const events: ActivityEvent[] = [];
    const img1 = makeMockFile('screenshot-4k.png', 'image/png', VALID_PNG_BYTES);
    const img2 = makeMockFile('receipt-text.jpg', 'image/jpeg', VALID_JPEG_BYTES);

    const prepared = await inspectAndPrepareAttachments([img1, img2], {
      visionSupported: true,
      onActivity: (ev) => events.push(ev),
    });

    expect(prepared).toHaveLength(2);
    expect(prepared.map((p) => p.name)).toEqual(['screenshot-4k.png', 'receipt-text.jpg']);
    expect(events.filter((e) => e.state === 'inspecting_image')).toHaveLength(2);
  });

  it('rejects unsupported formats and corrupted attachments cleanly', async () => {
    const exe = makeMockFile('payload.exe', 'application/x-msdownload', [0x4d, 0x5a, 0x90, 0x00]);
    await expect(validateAttachment(exe)).rejects.toThrow(/Unsupported attachment format/i);

    const empty = makeMockFile('empty.png', 'image/png', []);
    await expect(validateAttachment(empty)).rejects.toThrow(/empty/i);

    const fakePng = makeMockFile('corrupt.png', 'image/png', [0x00, 0x01, 0x02, 0x03, 0x04]);
    await expect(validateAttachment(fakePng)).rejects.toThrow(/corrupted/i);

    const fakePdf = makeMockFile('corrupt.pdf', 'application/pdf', [0x00, 0x01, 0x02, 0x03]);
    await expect(validateAttachment(fakePdf)).rejects.toThrow(/corrupted/i);
  });

  it('blocks visual attachments when selected provider lacks vision capability', async () => {
    const png = makeMockFile('photo.png', 'image/png', VALID_PNG_BYTES);
    await expect(
      inspectAndPrepareAttachments([png], { visionSupported: false }),
    ).rejects.toThrow(/does not support image analysis/i);
  });

  it('supports cancellation during media inspection via AbortSignal', async () => {
    const ac = new AbortController();
    ac.abort();
    const png = makeMockFile('photo.png', 'image/png', VALID_PNG_BYTES);
    await expect(
      inspectAndPrepareAttachments([png], { signal: ac.signal, visionSupported: true }),
    ).rejects.toThrow(/cancelled/i);
  });

  it('classifies audio and document attachments and processes them with real states', async () => {
    const events: ActivityEvent[] = [];
    const audio = makeMockFile('voice-note.mp3', 'audio/mpeg', [0x49, 0x44, 0x33, 0x03]);
    const pdf = makeMockFile('spec.pdf', 'application/pdf', VALID_PDF_BYTES);
    const notes = makeMockFile('notes.md', 'text/markdown', '# Architecture Notes');

    expect(classifyAttachmentKind(audio)).toBe('audio');
    expect(classifyAttachmentKind(pdf)).toBe('document');
    expect(classifyAttachmentKind(notes)).toBe('document');

    const prepared = await inspectAndPrepareAttachments([audio, pdf, notes], {
      visionSupported: true,
      onActivity: (ev) => events.push(ev),
    });

    expect(prepared).toHaveLength(3);
    expect(prepared[0].dataBase64).toBeTruthy();
    expect(prepared[1].dataBase64).toBeTruthy();
    expect(prepared[2].textContent).toBe('# Architecture Notes');
    expect(events.some((e) => e.state === 'processing_audio')).toBe(true);
    expect(events.filter((e) => e.state === 'reading_document')).toHaveLength(2);
  });

  it('formats video timestamps accurately for short and long videos', () => {
    expect(formatTimestampLabel(0)).toBe('00:00');
    expect(formatTimestampLabel(65)).toBe('01:05');
    expect(formatTimestampLabel(3661)).toBe('61:01');
  });

  it('renders distinct multimodal animations for image, video, document, audio, and synthesis, and stops on terminal states', () => {
    const imgHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'analyzing_image',
          detail: 'Analyzing photo.png',
          history: [{ state: 'analyzing_image', detail: 'Analyzing photo.png', timestamp: 1000 }],
        }}
      />,
    );
    expect(imgHtml).toContain('Analyzing image');
    expect(imgHtml).toContain('activity-glyph-image');
    expect(imgHtml).toContain('activity-image-scan');

    const vidHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'analyzing_video',
          detail: 'Analyzing 6 sampled video frames',
          history: [{ state: 'analyzing_video', detail: 'Analyzing 6 sampled video frames', timestamp: 1000 }],
        }}
      />,
    );
    expect(vidHtml).toContain('Analyzing video');
    expect(vidHtml).toContain('activity-glyph-video');
    expect(vidHtml).toContain('activity-video-strip');

    const docHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'reading_document',
          detail: 'Reading spec.pdf',
          history: [{ state: 'reading_document', detail: 'Reading spec.pdf', timestamp: 1000 }],
        }}
      />,
    );
    expect(docHtml).toContain('Reading document');
    expect(docHtml).toContain('activity-doc-scan');

    const audioHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'processing_audio',
          detail: 'Processing voice-note.mp3',
          history: [{ state: 'processing_audio', detail: 'Processing voice-note.mp3', timestamp: 1000 }],
        }}
      />,
    );
    expect(audioHtml).toContain('Processing audio');
    expect(audioHtml).toContain('activity-waveform');

    const multiHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'synthesizing_multimodal_response',
          detail: 'Combining image, video with your question',
          history: [
            {
              state: 'synthesizing_multimodal_response',
              detail: 'Combining image, video with your question',
              timestamp: 1000,
            },
          ],
        }}
      />,
    );
    expect(multiHtml).toContain('Combining information');
    expect(multiHtml).toContain('activity-glyph-multimodal');

    const failedVideoHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'failed',
          detail: 'Frame extraction failed at 00:12',
          history: [{ state: 'failed', detail: 'Frame extraction failed at 00:12', timestamp: 1000 }],
        }}
      />,
    );
    expect(failedVideoHtml).not.toContain('activity-video-strip');
    expect(failedVideoHtml).not.toContain('activity-image-scan');
  });
});
