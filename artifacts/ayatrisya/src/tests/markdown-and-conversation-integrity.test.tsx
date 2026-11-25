import React from 'react';
// @ts-ignore
globalThis.React = React;
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import {
  MarkdownRenderer,
  isSafeUrl,
  stabilizeStreamingMarkdown,
} from '@/components/MarkdownRenderer';
import { buildDocxArchive } from '@/lib/docx-export';
import { generatePdfDocument } from '@/lib/pdf-export';
import { repository } from '@/storage/repository';

const SCHOOL_RECOMMENDATION_MD = `## Top 5 Schools Overview

Here are five of the **top-rated schools** with strong academic programs:

1. **Delhi Public School, R.K. Puram** — Known for STEM and humanities.
   - *Board*: CBSE
   - Website: [Official Portal](https://dpsrkp.net)
2. **The Doon School** — Premier residential institution.
   - *Board*: IB / ISC

| School | Location | Curriculum |
| --- | --- | --- |
| DPS R.K. Puram | New Delhi | CBSE |
| The Doon School | Dehradun | IB / ISC |

> Verify current admission dates directly on each school's website.

- [x] Compare curriculum options
- [ ] Schedule campus visit

---

\`\`\`typescript
const rank = (score: number) => score * 1.5;
\`\`\``;

describe('Markdown Rendering & Conversation Integrity Repair (Tests A–H)', () => {
  beforeEach(() => {
    repository.setOwner('md-integrity-user');
  });

  it('TEST A: renders school recommendation Markdown cleanly without literal Markdown syntax', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer content={SCHOOL_RECOMMENDATION_MD} messageId="school-1" />,
    );
    expect(html).toContain('<h2');
    expect(html).toContain('<strong');
    expect(html).toContain('>top-rated schools</strong>');
    expect(html).toContain('<ol');
    expect(html).toContain('<ul');
    expect(html).toContain('<table');
    expect(html).toContain('href="https://dpsrkp.net"');
    expect(html).toContain('<blockquote');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('<hr');
    expect(html).toContain('<pre');
    expect(html).not.toContain('**top-rated schools**');
    expect(html).not.toContain('[Official Portal]');
  });

  it('TEST B: stabilizes incomplete streaming Markdown (bold, code fence, table, partial link)', () => {
    const partial = `## Architecture

1. **Primary Layer**
   - [Docs](https://example.com/gu

\`\`\`ts
const ready = true;`;

    const stabilized = stabilizeStreamingMarkdown(partial);
    expect(stabilized.endsWith('```')).toBe(true);

    const html = renderToStaticMarkup(
      <MarkdownRenderer content={partial} messageId="stream-1" isStreaming={true} />,
    );
    expect(html).toContain('<h2');
    expect(html).toContain('<pre');
    expect(html).not.toContain('```ts');
  });

  it('TEST C & E: interrupts generation midway and resumes in-place without duplicate assistant messages across reload', async () => {
    const conv = await repository.createConversation('Lifecycle Test', 'Normal');
    await repository.addMessage(conv.id, 'List top schools', 'user');

    const stableId = 'assistant-turn-stable-1';
    const interrupted = await repository.upsertAssistantMessage({
      id: stableId,
      conversationId: conv.id,
      content: 'Here are five of the top-rated schools:\n\n1. **DPS R.K. Puram**',
      status: 'interrupted',
      modelId: 'v2-best',
    });
    expect(interrupted.id).toBe(stableId);
    expect(interrupted.status).toBe('interrupted');

    const resumed = await repository.upsertAssistantMessage({
      id: stableId,
      conversationId: conv.id,
      content:
        'Here are five of the top-rated schools:\n\n1. **DPS R.K. Puram**\n2. **The Doon School**',
      status: 'completed',
      modelId: 'v2-best',
    });

    expect(resumed.id).toBe(stableId);
    expect(resumed.createdAt).toBe(interrupted.createdAt);
    expect(resumed.status).toBe('completed');

    const reloaded = await repository.getMessages(conv.id);
    const assistantMsgs = reloaded.filter((m) => m.role === 'assistant');
    expect(assistantMsgs).toHaveLength(1);
    expect(assistantMsgs[0].content).toContain('The Doon School');
  });

  it('TEST D: regenerates assistant response without creating duplicate messages', async () => {
    const conv = await repository.createConversation('Regen Test', 'Normal');
    await repository.addMessage(conv.id, 'Explain AI', 'user');

    const first = await repository.upsertAssistantMessage({
      id: 'regen-a1',
      conversationId: conv.id,
      content: 'Draft 1',
      status: 'completed',
    });
    await repository.deleteMessage(first.id);

    await repository.upsertAssistantMessage({
      id: 'regen-a2',
      conversationId: conv.id,
      content: 'Regenerated response',
      status: 'completed',
    });

    const msgs = await repository.getMessages(conv.id);
    expect(msgs.filter((m) => m.role === 'assistant')).toHaveLength(1);
    expect(msgs[1].content).toBe('Regenerated response');
  });

  it('TEST F: exports formatted DOCX and PDF without leaking raw ** Markdown syntax', () => {
    const docxBytes = buildDocxArchive('School Report', SCHOOL_RECOMMENDATION_MD);
    const docxXml = new TextDecoder().decode(docxBytes);
    expect(docxBytes.byteLength).toBeGreaterThan(200);
    expect(docxXml).toContain('<w:b/>');
    expect(docxXml).toContain('<w:i/>');
    expect(docxXml).toContain('top-rated schools');
    expect(docxXml).not.toContain('**top-rated schools**');

    const pdfBytes = generatePdfDocument(SCHOOL_RECOMMENDATION_MD, { title: 'School Report' });
    const pdfText = new TextDecoder().decode(pdfBytes);
    expect(pdfText.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfText).toContain('top-rated schools');
    expect(pdfText).not.toContain('**top-rated schools**');
  });

  it('TEST G: sanitizes malicious HTML and blocks unsafe URLs in Markdown', () => {
    expect(isSafeUrl('https://ayatrisya.ai')).toBe(true);
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeUrl('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeUrl('data:text/html,<script>alert(1)</script>')).toBe(false);

    const maliciousMd = `Hello <script>alert("xss")</script> <img src=x onerror=alert(1)> [Click](javascript:alert(1))`;
    const html = renderToStaticMarkup(<MarkdownRenderer content={maliciousMd} messageId="sec-1" />);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('javascript:alert');
  });

  it('TEST H: edits and deletes messages with verified IndexedDB persistence', async () => {
    const conv = await repository.createConversation('Edit/Delete Test', 'Normal');
    const u1 = await repository.addMessage(conv.id, 'Original prompt', 'user');
    const a1 = await repository.upsertAssistantMessage({
      id: 'a1',
      conversationId: conv.id,
      content: 'Reply 1',
      status: 'completed',
    });

    await repository.editMessage(u1.id, 'Updated prompt');
    let msgs = await repository.getMessages(conv.id);
    expect(msgs.find((m) => m.id === u1.id)?.content).toBe('Updated prompt');

    await repository.deleteMessage(a1.id);
    msgs = await repository.getMessages(conv.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].id).toBe(u1.id);
  });
});
