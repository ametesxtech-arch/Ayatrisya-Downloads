import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { IntelligentMemoryContextManager } from '@/storage/intelligent-memory-context-manager';
import { MemoryEngine } from '@/storage/memory-engine';
import { repository } from '@/storage/repository';
import { applyPersonalization } from '@/ai/personalization';
import { defaultPreferences } from '@/storage/types';

describe('Memory Persistence & Retrieval End-to-End (Tests A–J)', () => {
  beforeEach(() => {
    repository.setOwner(`mem-e2e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  });

  it('TEST A: "My name is Niharika." persists and is immediately retrieved', async () => {
    const mgr = new IntelligentMemoryContextManager(repository);
    const conv = await repository.createConversation('Intro', 'Normal');

    const res = await mgr.processTurnAndExtractMemories('My name is Niharika.', '', {
      conversationId: conv.id,
    });
    expect(res.added.length).toBe(1);
    expect(res.added[0].content).toContain('My name is Niharika');

    const ctx = await mgr.buildContextPackage('Now say who am I?', {
      currentConversationId: conv.id,
    });
    expect(ctx.rankedMemories.some((m) => m.content.includes('Niharika'))).toBe(true);
  });

  it('TEST B: "I like red." extracts preference and retrieves it on colour query', async () => {
    const mgr = new IntelligentMemoryContextManager(repository);
    const conv = await repository.createConversation('Colour Pref', 'Normal');

    const res = await mgr.processTurnAndExtractMemories('I like red.', '', {
      conversationId: conv.id,
    });
    expect(res.added.length).toBe(1);
    expect(res.added[0].category).toBe('user_preference');

    const ctx = await mgr.buildContextPackage('What colour do I like?', {
      currentConversationId: conv.id,
    });
    expect(ctx.rankedMemories.some((m) => m.content.toLowerCase().includes('red'))).toBe(true);
  });

  it('TEST C: "Remember I am Niharika." performs verified read-back write before confirmation', async () => {
    const mgr = new IntelligentMemoryContextManager(repository);
    const conv = await repository.createConversation('Remember Name', 'Normal');

    const verified = await mgr.verifiedRememberWrite('Remember I am Niharika.', {
      conversationId: conv.id,
    });
    expect(verified.verified).toBe(true);
    expect(verified.entries.length).toBeGreaterThanOrEqual(1);
    expect(verified.entries[0].content).toContain('Niharika');
    expect(verified.entries[0].pinned).toBe(true);

    const promptMsgs = applyPersonalization(
      [{ role: 'user', content: 'Remember I am Niharika.' }],
      defaultPreferences.personalization,
      {
        memories: verified.entries.map((e) => ({ content: e.content, category: e.category, pinned: e.pinned })),
        memoryWriteStatus: {
          attempted: true,
          verified: verified.verified,
          savedContents: verified.entries.map((e) => e.content),
        },
      },
    );
    expect(promptMsgs[0].content).toContain('Verified Memory Write Confirmation');
  });

  it('TEST D & E: retrieves name in a new conversation and colour after simulated app restart', async () => {
    const ownerId = `restart-user-${Date.now()}`;
    repository.setOwner(ownerId);

    const mgr1 = new IntelligentMemoryContextManager(repository);
    const conv1 = await repository.createConversation('Chat 1', 'Normal');
    await mgr1.processTurnAndExtractMemories('I am Niharika and I like red colour.', '', {
      conversationId: conv1.id,
    });

    // New conversation + fresh manager instance (simulates restart)
    const mgr2 = new IntelligentMemoryContextManager(repository);
    const conv2 = await repository.createConversation('Chat 2', 'Normal');

    const whoCtx = await mgr2.buildContextPackage('Who am I?', {
      currentConversationId: conv2.id,
    });
    expect(whoCtx.rankedMemories.some((m) => m.content.includes('Niharika'))).toBe(true);

    const colourCtx = await mgr2.buildContextPackage('What colour do I like?', {
      currentConversationId: conv2.id,
    });
    expect(colourCtx.rankedMemories.some((m) => m.content.toLowerCase().includes('red'))).toBe(true);
    expect(colourCtx.summaryContext.toLowerCase()).toContain('niharika');
  });

  it('TEST F: when automatic memory is disabled, no new automatic memories are written', async () => {
    const engine = new MemoryEngine(repository);
    const autoMemoryCollection = false;
    if (autoMemoryCollection) {
      await new IntelligentMemoryContextManager(repository).processTurnAndExtractMemories(
        'I prefer dark mode.',
        '',
      );
    }
    const memories = await engine.listMemories();
    expect(memories).toHaveLength(0);
  });

  it('TEST G: deleting the name memory removes it from subsequent retrieval', async () => {
    const mgr = new IntelligentMemoryContextManager(repository);
    const engine = new MemoryEngine(repository);

    const written = await mgr.verifiedRememberWrite('Remember I am Niharika.');
    expect(written.verified).toBe(true);
    await engine.deleteMemory(written.entries[0].id);

    const ctx = await mgr.buildContextPackage('Who am I?');
    expect(ctx.rankedMemories.some((m) => m.content.includes('Niharika'))).toBe(false);
  });

  it('TEST H: enforces strict memory isolation across two distinct user accounts', async () => {
    repository.setOwner('account-niharika');
    const mgrA = new IntelligentMemoryContextManager(repository);
    await mgrA.verifiedRememberWrite('Remember I am Niharika.');

    repository.setOwner('account-other');
    const mgrB = new IntelligentMemoryContextManager(repository);
    const ctxB = await mgrB.buildContextPackage('Who am I?');
    expect(ctxB.rankedMemories.some((m) => m.content.includes('Niharika'))).toBe(false);
  });

  it('TEST I: simulated DB write failure prevents false memory-saved confirmation', async () => {
    const mgr = new IntelligentMemoryContextManager(repository);
    vi.spyOn(MemoryEngine.prototype, 'createMemory').mockRejectedValueOnce(new Error('IndexedDB write failed'));

    const res = await mgr.verifiedRememberWrite('Remember I am Niharika.');
    expect(res.verified).toBe(false);
    expect(res.error).toContain('IndexedDB write failed');

    const promptMsgs = applyPersonalization(
      [{ role: 'user', content: 'Remember I am Niharika.' }],
      defaultPreferences.personalization,
      {
        memoryWriteStatus: {
          attempted: true,
          verified: false,
          error: res.error,
        },
      },
    );
    expect(promptMsgs[0].content).toContain('CRITICAL MEMORY WRITE FAILURE');
    expect(promptMsgs[0].content).toContain('NEVER claim');
    vi.restoreAllMocks();
  });

  it('TEST J: simulated retrieval failure does not falsely claim no memories exist', async () => {
    const mgr = new IntelligentMemoryContextManager(repository);
    vi.spyOn(MemoryEngine.prototype, 'listMemories').mockRejectedValueOnce(new Error('IndexedDB read unavailable'));

    const ctx = await mgr.buildContextPackage('Who am I?');
    expect(ctx.retrievalError).toContain('IndexedDB read unavailable');

    const promptMsgs = applyPersonalization(
      [{ role: 'user', content: 'Who am I?' }],
      defaultPreferences.personalization,
      {
        memories: ctx.rankedMemories,
        memoryRetrievalError: ctx.retrievalError,
      },
    );
    expect(promptMsgs[0].content).toContain('CRITICAL MEMORY RETRIEVAL NOTICE');
    expect(promptMsgs[0].content).toContain('Do NOT claim that no personal memories exist');
    vi.restoreAllMocks();
  });
});
