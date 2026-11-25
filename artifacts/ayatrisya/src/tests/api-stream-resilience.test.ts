import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { ChatTransportError, computeBackoffDelayMs, modelClient } from '@/ai/client';
import { repository } from '@/storage/repository';

function makeSseStream(chunks: string[], failAfterIndex?: number): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (typeof failAfterIndex === 'number' && index >= failAfterIndex) {
        controller.error(new Error('write tcp 10.0.0.1:443: use of closed network connection'));
        return;
      }
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(chunks[index++]));
    },
  });
}

function capsResponse() {
  return new Response(
    JSON.stringify({
      models: [
        { id: 'v2-best', available: true, streaming: true, attachments: true, modalities: ['chat'] },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('API Stream Resilience & Transport Lifecycle', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    repository.setOwner('stream-resilience-user');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('computes bounded exponential backoff with jitter', () => {
    const d0 = computeBackoffDelayMs(0, 100, 1000);
    const d1 = computeBackoffDelayMs(1, 100, 1000);
    expect(d0).toBeGreaterThanOrEqual(100);
    expect(d0).toBeLessThanOrEqual(1000);
    expect(d1).toBeGreaterThanOrEqual(200);
    expect(d1).toBeLessThanOrEqual(1000);
  });

  it('1 & 6: retries connection failure before response headers and succeeds without duplicates', async () => {
    let chatAttempts = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/capabilities')) return capsResponse();
      chatAttempts++;
      if (chatAttempts === 1) {
        throw new TypeError('Failed to fetch');
      }
      return new Response(
        makeSseStream([
          'data: {"token":"Hello "}\n\n',
          'data: {"token":"world!"}\n\n',
          'data: [DONE]\n\n',
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    }) as any;

    const tokens: string[] = [];
    const out = await modelClient.generateResponse(
      [{ role: 'user', content: 'Hi' }],
      { model: 'v2-best', mode: 'Normal', onToken: (t) => tokens.push(t) },
    );

    expect(chatAttempts).toBe(2);
    expect(out).toBe('Hello world!');
    expect(tokens.join('')).toBe('Hello world!');
  });

  it('2: preserves partial response and does NOT retry POST when SSE stream drops mid-flight', async () => {
    let chatAttempts = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/capabilities')) return capsResponse();
      chatAttempts++;
      return new Response(
        makeSseStream(
          ['data: {"token":"Partial "}\n\n', 'data: {"token":"answer"}\n\n'],
          2,
        ),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    }) as any;

    let capturedError: unknown;
    try {
      await modelClient.generateResponse([{ role: 'user', content: 'Explain TCP' }], {
        model: 'v2-best',
        mode: 'Normal',
      });
    } catch (err) {
      capturedError = err;
    }

    expect(chatAttempts).toBe(1);
    expect(capturedError).toBeInstanceOf(ChatTransportError);
    const transportErr = capturedError as ChatTransportError;
    expect(transportErr.reason).toBe('network');
    expect(transportErr.retryable).toBe(false);
    expect(transportErr.partialText).toBe('Partial answer');
    expect(transportErr.diagnostic.path).toBe('/chat');
  });

  it('3 & 7: stops after bounded retries on repeated timeouts/503s and sanitizes diagnostics', async () => {
    let chatAttempts = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/capabilities')) return capsResponse();
      chatAttempts++;
      return new Response(JSON.stringify({ error: 'Upstream unavailable' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as any;

    let capturedError: unknown;
    try {
      await modelClient.generateResponse([{ role: 'user', content: 'Secret user prompt' }], {
        model: 'v2-best',
        mode: 'Normal',
      });
    } catch (err) {
      capturedError = err;
    }

    expect(chatAttempts).toBe(3); // 1 initial + 2 bounded retries
    expect(capturedError).toBeInstanceOf(ChatTransportError);
    const err = capturedError as ChatTransportError;
    expect(err.reason).toBe('network');
    expect(err.statusCode).toBe(503);
    expect(err.diagnostic.attempt).toBe(3);
    expect(JSON.stringify(err.diagnostic)).not.toContain('Secret user prompt');
  });

  it('4: classifies 429 provider rate limiting accurately', async () => {
    let chatAttempts = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/capabilities')) return capsResponse();
      chatAttempts++;
      return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as any;

    let capturedError: unknown;
    try {
      await modelClient.generateResponse([{ role: 'user', content: 'Test rate limit' }], {
        model: 'v2-best',
        mode: 'Normal',
      });
    } catch (err) {
      capturedError = err;
    }

    expect(chatAttempts).toBe(3);
    expect(capturedError).toBeInstanceOf(ChatTransportError);
    expect((capturedError as ChatTransportError).reason).toBe('rate_limit');
    expect((capturedError as ChatTransportError).statusCode).toBe(429);
  });

  it('5: respects user AbortSignal immediately without retrying', async () => {
    const ac = new AbortController();
    let chatAttempts = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/capabilities')) return capsResponse();
      chatAttempts++;
      ac.abort();
      throw new DOMException('Aborted', 'AbortError');
    }) as any;

    let capturedError: unknown;
    try {
      await modelClient.generateResponse([{ role: 'user', content: 'Cancel me' }], {
        model: 'v2-best',
        mode: 'Normal',
        signal: ac.signal,
      });
    } catch (err) {
      capturedError = err;
    }

    expect(chatAttempts).toBe(1);
    expect(capturedError).toBeInstanceOf(ChatTransportError);
    expect((capturedError as ChatTransportError).reason).toBe('cancelled');
  });

  it('8: preserves interrupted partial response across simulated restart and resumes on same ID', async () => {
    const conv = await repository.createConversation('Restart Resilience', 'Normal');
    await repository.addMessage(conv.id, 'Stream resilience test', 'user');

    const msgId = 'stream-msg-1';
    await repository.upsertAssistantMessage({
      id: msgId,
      conversationId: conv.id,
      content: 'Partial answer\n\n*[Response interrupted due to network/upstream error]*',
      status: 'interrupted',
      modelId: 'v2-best',
    });

    const afterRestart = await repository.getMessages(conv.id);
    expect(afterRestart).toHaveLength(2);
    expect(afterRestart[1].status).toBe('interrupted');

    await repository.upsertAssistantMessage({
      id: msgId,
      conversationId: conv.id,
      content: 'Partial answer — completed on continuation.',
      status: 'completed',
      modelId: 'v2-best',
    });

    const finalMsgs = await repository.getMessages(conv.id);
    expect(finalMsgs.filter((m) => m.role === 'assistant')).toHaveLength(1);
    expect(finalMsgs[1].status).toBe('completed');
  });
});
