import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { applyPersonalization } from "../ai/personalization";
import { defaultPreferences } from "../storage/types";
import { LocalRepository } from "../storage/repository";
import { MemoryEngine } from "../storage/memory-engine";
import { IntelligentMemoryContextManager } from "../storage/intelligent-memory-context-manager";
import { AIMemorySummaryEngine } from "../storage/ai-memory-summary-engine";
import { classifyConversationIntent } from "../../../api-server/src/lib/orchestrator/classifier";
import { buildOrchestratorInstructions } from "../../../api-server/src/lib/orchestrator/prompt-builder";

function createTestRepo(ownerId: string): LocalRepository {
  return new LocalRepository({ ownerId });
}

describe("Memory Intelligence & Conversational Reasoning Audit (Scenarios A-H)", () => {
  it('Scenario A: "Hi" skips memory retrieval and injects zero unrelated identity or project context', async () => {
    const repo = createTestRepo("firebase:uid-scenario-a");
    const mgr = new IntelligentMemoryContextManager(repo);
    const engine = new MemoryEngine(repo);

    await engine.createMemory({
      category: "project_context",
      content: "We are building Project Atlas with React.",
      tags: ["atlas", "react"],
    });

    const pkg = await mgr.buildContextPackage("Hi");
    expect(pkg.intent).toBe("greeting");
    expect(pkg.retrievalSkipped).toBe(true);
    expect(pkg.rankedMemories).toHaveLength(0);
    expect(pkg.summaryContext).toBe("");

    const msgs = applyPersonalization([{ role: "user", content: "Hi" }], defaultPreferences, {
      memories: pkg.rankedMemories,
      memorySummary: pkg.summaryContext,
    });
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe("Hi");
  });

  it('Scenario B: "What were we building?" is NEVER stored as a project memory and retrieves past conversation history', async () => {
    const repo = createTestRepo("firebase:uid-scenario-b");
    const mgr = new IntelligentMemoryContextManager(repo);
    const engine = new MemoryEngine(repo);
    const summaryEngine = new AIMemorySummaryEngine(repo);

    // Create a real past conversation
    const pastConv = await repo.createConversation("Audio App Build");
    await repo.addMessage(pastConv.id, "We are building a WebRTC voice studio app called EchoWave.", "user");
    await repo.addMessage(pastConv.id, "Great, let's design the audio pipeline for EchoWave.", "assistant");

    // Simulate legacy contaminated memory already in store
    await engine.createMemory({
      category: "project_context",
      content: "what were we building",
      tags: ["building"],
    });

    // Asking the question must NOT extract a new memory
    const extraction = await mgr.processTurnAndExtractMemories("What were we building?", "", {
      conversationId: "new-conv-b",
    });
    expect(extraction.added).toHaveLength(0);

    // Summary must sanitize malformed question-memories
    const summary = await summaryEngine.generateSummary();
    expect(summary.sections.activeProjects.some((p) => /what were we building/i.test(p))).toBe(false);

    // Context package must exclude malformed question-memory and include real past conversation excerpt
    const pkg = await mgr.buildContextPackage("What were we building?", {
      currentConversationId: "new-conv-b",
    });
    expect(pkg.rankedMemories.some((m) => /what were we building/i.test(m.content))).toBe(false);
    expect(pkg.pastConversationExcerpts.length).toBeGreaterThan(0);
    expect(pkg.pastConversationExcerpts.some((e) => e.turnContent.includes("EchoWave"))).toBe(true);
  });

  it('Scenario C: "Let\'s make AI videos of cows." is NOT stored as a project and triggers intent clarification instead of code generation', async () => {
    const repo = createTestRepo("firebase:uid-scenario-c");
    const mgr = new IntelligentMemoryContextManager(repo);

    const extraction = await mgr.processTurnAndExtractMemories("Let's make AI videos of cows.", "");
    expect(extraction.added).toHaveLength(0);

    const classification = classifyConversationIntent("Let's make AI videos of cows.");
    expect(classification.intent).toBe("creative_media_or_clarify");
    expect(classification.intent).not.toBe("code_generation");

    const instructions = buildOrchestratorInstructions(classification);
    expect(instructions).toContain("Do NOT assume the user wants to build a Python application");
    expect(instructions).toContain("Do NOT emit lengthy code blocks before the user explicitly asks");
  });

  it('Scenario D: "Remember that this project is called X." persists verified memory and preserves existing memories', async () => {
    const repo = createTestRepo("firebase:uid-scenario-d");
    const mgr = new IntelligentMemoryContextManager(repo);
    const engine = new MemoryEngine(repo);

    await engine.createMemory({
      category: "work_preference",
      content: "Prefer concise answers.",
      tags: ["concise"],
    });

    const verified = await mgr.verifiedRememberWrite("Remember that this project is called Nebula.", {
      conversationId: "conv-d",
    });
    expect(verified.verified).toBe(true);
    expect(verified.entries[0].content).toContain("Nebula");

    const all = await engine.listMemories();
    expect(all.some((m) => m.content.includes("Prefer concise answers"))).toBe(true);
    expect(all.some((m) => m.content.includes("Nebula"))).toBe(true);
  });

  it('Scenario E: "What is my name?" isolates verified account identity and rejects conflicting stale name', async () => {
    const repo = createTestRepo("firebase:uid-scenario-e");
    const engine = new MemoryEngine(repo);
    const mgr = new IntelligentMemoryContextManager(repo);

    // Suppose a stale/conflicting memory exists
    await engine.createMemory({
      category: "user_preference",
      content: "My name is Niharika.",
      pinned: true,
      tags: ["name", "niharika"],
    });

    const pkg = await mgr.buildContextPackage("What is my name?");
    const msgs = applyPersonalization([{ role: "user", content: "What is my name?" }], defaultPreferences, {
      memories: pkg.rankedMemories,
      memorySummary: pkg.summaryContext,
      verifiedUser: { uid: "uid-scenario-e", displayName: "Abhinav" },
    });

    const promptText = msgs[msgs.length - 1].content;
    expect(promptText).toContain('authenticated user\'s name is "Abhinav"');
    expect(promptText).not.toContain("My name is Niharika");
  });

  it("Scenario F: Two independent users remain strictly isolated across memories and conversation history", async () => {
    const repoA = createTestRepo("firebase:user-alpha");
    const repoB = createTestRepo("firebase:user-beta");
    const mgrA = new IntelligentMemoryContextManager(repoA);
    const mgrB = new IntelligentMemoryContextManager(repoB);

    await mgrA.verifiedRememberWrite("Remember that my name is Niharika.");
    const convA = await repoA.createConversation("Alpha Secret");
    await repoA.addMessage(convA.id, "We are building SecretProjectAlpha in Rust.", "user");

    const pkgB = await mgrB.buildContextPackage("What were we building and what is my name?");
    expect(pkgB.rankedMemories.some((m) => m.content.includes("Niharika"))).toBe(false);
    expect(pkgB.pastConversationExcerpts.some((e) => e.turnContent.includes("SecretProjectAlpha"))).toBe(false);
  });

  it("Scenario G: New conversation with no relevant memories produces clean context without fabricated history", async () => {
    const repo = createTestRepo("firebase:uid-scenario-g");
    const mgr = new IntelligentMemoryContextManager(repo);

    const pkg = await mgr.buildContextPackage("What were we building?");
    expect(pkg.rankedMemories).toHaveLength(0);
    expect(pkg.pastConversationExcerpts).toHaveLength(0);

    const msgs = applyPersonalization([{ role: "user", content: "What were we building?" }], defaultPreferences, {
      memories: pkg.rankedMemories,
      pastConversationExcerpts: pkg.pastConversationExcerpts,
    });
    expect(msgs[0].content).toContain("no matching prior conversations were found");
    expect(msgs[0].content).not.toContain("Niharika");
  });

  it('Scenario H: Existing conversation history queries ("Where did we stop?", "What did we decide?") retrieve prior turns', async () => {
    const repo = createTestRepo("firebase:uid-scenario-h");
    const mgr = new IntelligentMemoryContextManager(repo);

    const prev = await repo.createConversation("Database Architecture");
    await repo.addMessage(prev.id, "We decided to use PostgreSQL 16 with Drizzle ORM for our backend.", "user");
    await repo.addMessage(prev.id, "PostgreSQL 16 + Drizzle ORM is locked in. Next step is writing migrations.", "assistant");

    const pkg = await mgr.buildContextPackage("Where did we stop?", {
      currentConversationId: "current-conv-h",
    });
    expect(pkg.pastConversationExcerpts.length).toBeGreaterThan(0);
    expect(pkg.pastConversationExcerpts.some((e) => e.turnContent.includes("Drizzle ORM"))).toBe(true);

    const msgs = applyPersonalization([{ role: "user", content: "Where did we stop?" }], defaultPreferences, {
      pastConversationExcerpts: pkg.pastConversationExcerpts,
    });
    expect(msgs[0].content).toContain("Conversation history retrieval is active");
    expect(msgs[0].content).toContain("never claim previous conversations are inaccessible");
  });
});
