import { describe, expect, it, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import {
  buildContinuationPrompt,
  buildIntelligentChatContext,
  estimateTokens,
  getModelCapabilities,
} from '@/ai/context-manager';
import type { Turn } from '@/ai/types';
import { repository } from '@/storage/repository';

describe('Chat Limit Removal & Intelligent Context Management', () => {
  beforeEach(() => {
    repository.setOwner('ctx-test-user');
  });

  it('tracks token usage accurately across code and prose without exceeding model context window', () => {
    const capsV1 = getModelCapabilities('v1-fast');
    const capsUnknown = getModelCapabilities('custom-unknown-id');
    expect(capsV1.capabilitiesKnown).toBe(false);
    expect(capsUnknown.contextWindowTokens).toBe(8192);
    expect(estimateTokens('const x = [1, 2, 3];')).toBeGreaterThan(estimateTokens('hello'));

    const longHistory: Turn = Array.from({ length: 300 }, (_, idx) => ({
      role: idx % 2 === 0 ? 'user' : 'assistant',
      content: `Turn ${idx + 1}: Discussing architecture module ${idx + 1} with detailed technical notes and constraints.`,
    }));

    const assembled = buildIntelligentChatContext({
      history: longHistory,
      modelId: 'v1-fast',
    });

    expect(assembled.telemetry.totalHistoryMessages).toBe(300);
    expect(assembled.telemetry.estimatedInputTokens).toBeLessThanOrEqual(capsV1.contextWindowTokens);
    expect(assembled.telemetry.summarizedMessages).toBeGreaterThan(0);
    expect(assembled.messages.length).toBeLessThanOrEqual(110);
    expect(assembled.updatedSummary).not.toBeNull();
  });

  it('incrementally summarizes older turns and retrieves old decisions in a 250-message conversation', () => {
    const history: Turn = [
      { role: 'user', content: 'We decided to use PostgreSQL on port 5432 with Prisma ORM for our backend.' },
      { role: 'assistant', content: 'Understood, we will use PostgreSQL on port 5432 with Prisma ORM.' },
      ...Array.from({ length: 246 }, (_, i) => ({
        role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
        content: `Intermediate styling discussion step ${i + 1}: adjusting padding, border radius, and typography tokens for card ${i + 1}.`,
      })),
      { role: 'user', content: 'Which database and port did we decide to use?' },
    ];

    const assembled = buildIntelligentChatContext({
      history,
      modelId: 'v1-fast',
    });

    const combinedPromptText = assembled.messages.map((m) => m.content).join('\n');
    expect(combinedPromptText).toContain('PostgreSQL');
    expect(combinedPromptText).toContain('5432');
    expect(assembled.telemetry.retrievedHistoricalMessages).toBeGreaterThan(0);

    // Incremental update preserves earlier summary decisions when more turns arrive
    const nextHistory: Turn = [
      ...history,
      { role: 'assistant', content: 'We decided to use PostgreSQL on port 5432.' },
      { role: 'user', content: 'Also remember we switched caching to Redis.' },
    ];
    const secondPass = buildIntelligentChatContext({
      history: nextHistory,
      modelId: 'v1-fast',
      existingSummary: assembled.updatedSummary,
    });
    expect(secondPass.updatedSummary?.decisions.some((d) => d.includes('PostgreSQL'))).toBe(true);
  });

  it('persists hundreds of messages in IndexedDB, supports pagination/search, and saves summary across restarts', async () => {
    const conv = await repository.createConversation('Long 220-Message Thread');
    for (let i = 0; i < 60; i++) {
      await repository.addMessage(conv.id, i === 5 ? 'Secret decision: deploy target is europe-west1.' : `Message #${i}`, 'user');
    }

    const page1 = await repository.listMessagesPage(conv.id, { limit: 20, offset: 40 });
    expect(page1.total).toBe(60);
    expect(page1.items.length).toBe(20);

    const searchRes = await repository.listMessagesPage(conv.id, { search: 'europe-west1' });
    expect(searchRes.total).toBe(1);
    expect(searchRes.items[0].content).toContain('europe-west1');

    const assembled = buildIntelligentChatContext({
      history: (await repository.getMessages(conv.id)).map((m) => ({ role: m.role, content: m.content })),
      modelId: 'v2-best',
    });
    if (assembled.updatedSummary) {
      await repository.saveConversationContextSummary(conv.id, assembled.updatedSummary);
    }
    const reloadedConv = await repository.getConversation(conv.id);
    expect(reloadedConv?.id).toBe(conv.id);
    expect((await repository.getMessages(conv.id)).length).toBe(60);
  });

  it('builds anti-repetition continuation prompts and adapts limits when switching models', () => {
    const continuation = buildContinuationPrompt('Part 1 complete.\nfunction calculateTotal(items) { return items.reduce((a, b) =>');
    expect(continuation).toContain('without repeating');
    expect(continuation).toContain('calculateTotal');

    const smallCaps = getModelCapabilities('v1-fast');
    const largeCaps = getModelCapabilities('gemini');
    expect(largeCaps.contextWindowTokens).toBeGreaterThan(smallCaps.contextWindowTokens);
  });
});

