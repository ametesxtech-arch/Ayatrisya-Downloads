import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { applyPersonalization } from "../ai/personalization";
import { defaultPreferences } from "../storage/types";
import { LocalRepository } from "../storage/repository";
import { MemoryEngine } from "../storage/memory-engine";
import {
  IntelligentMemoryContextManager,
  classifyQueryIntent,
} from "../storage/intelligent-memory-context-manager";

function createTestRepo(ownerId = "user-test-contamination"): LocalRepository {
  return new LocalRepository({ ownerId });
}

describe("Memory & Context Contamination Regression Suite", () => {
  async function seedRealisticUserMemories(repo: LocalRepository) {
    const manager = new IntelligentMemoryContextManager(repo);
    const engine = new MemoryEngine(repo);

    // Seed a pinned technical roadmap & project memories (the exact contamination source)
    await engine.createMemory({
      category: "project_context",
      content: "Project Helios roadmap: Phase 1 Kubernetes migration, Phase 2 Kafka event mesh, Phase 3 GraphQL federation.",
      tags: ["helios", "roadmap", "kubernetes", "kafka"],
      pinned: true,
      importance: 5,
    });
    await engine.createMemory({
      category: "technical_decision",
      content: "Project Helios uses PostgreSQL 16 with pgvector and Redis Streams.",
      tags: ["helios", "postgresql", "redis"],
      importance: 4,
    });
    await engine.createMemory({
      category: "work_preference",
      content: "Prefer TypeScript strict mode and Vitest for unit tests.",
      tags: ["typescript", "vitest"],
      importance: 4,
    });
    // Also populate Layer B AI Memory Profile Summary
    await manager.processTurnAndExtractMemories(
      "Remember that I am building Project Helios with Kubernetes, Kafka, and PostgreSQL.",
      "Got it.",
      { conversationId: "conv-old-roadmap" },
    );

    return { manager, engine };
  }

  it('1. "Hi" in a fresh conversation skips memory retrieval and injects zero roadmap context', async () => {
    const repo = createTestRepo("user-hi");
    const { manager, engine } = await seedRealisticUserMemories(repo);

    expect(classifyQueryIntent("Hi")).toBe("greeting");
    const pkg = await manager.buildContextPackage("Hi", {
      currentConversationId: "conv-fresh-hi",
    });

    expect(pkg.retrievalSkipped).toBe(true);
    expect(pkg.rankedMemories).toHaveLength(0);
    expect(pkg.summaryContext).toBe("");
    expect(pkg.pastConversationExcerpts).toHaveLength(0);
    expect(pkg.knowledgePassages).toHaveLength(0);
    expect(pkg.totalEstimatedTokens).toBe(0);

    const msgs = applyPersonalization(
      [{ role: "user", content: "Hi" }],
      {
        ...defaultPreferences.personalization,
        enabled: true,
        useMemory: true,
        memorySummary: "Building Project Helios Kubernetes roadmap",
      },
      {
        memories: pkg.rankedMemories,
        memorySummary: pkg.summaryContext,
        pastConversationExcerpts: pkg.pastConversationExcerpts,
      },
    );

    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe("Hi");
    expect(msgs[0].content).not.toContain("Helios");
    expect(msgs[0].content).not.toContain("Kubernetes");

    // Existing memories remain intact
    expect((await engine.listMemories()).length).toBeGreaterThanOrEqual(3);
  });

  it('2 & 3. "Hello" and "How are you?" do not leak unrelated project memories', async () => {
    const repo = createTestRepo("user-hello");
    const { manager } = await seedRealisticUserMemories(repo);

    for (const greeting of ["Hello!", "How are you?", "Good morning!"]) {
      expect(classifyQueryIntent(greeting)).toBe("greeting");
      const pkg = await manager.buildContextPackage(greeting, {
        currentConversationId: `conv-${greeting}`,
      });
      expect(pkg.retrievalSkipped).toBe(true);
      expect(pkg.rankedMemories).toHaveLength(0);
      expect(pkg.summaryContext).toBe("");

      const msgs = applyPersonalization(
        [{ role: "user", content: greeting }],
        { ...defaultPreferences.personalization, enabled: true, useMemory: true, memorySummary: "Project Helios" },
        { memories: pkg.rankedMemories, memorySummary: pkg.summaryContext },
      );
      expect(msgs[0].content).toBe(greeting);
    }
  });

  it("4. Completely new conversation with unrelated topic does not pull unrelated project roadmap", async () => {
    const repo = createTestRepo("user-new-conv");
    const { manager } = await seedRealisticUserMemories(repo);

    const pkg = await manager.buildContextPackage("Explain photosynthesis in simple terms.", {
      currentConversationId: "conv-bio",
    });
    expect(pkg.rankedMemories.some((m) => m.content.includes("Helios"))).toBe(false);
    expect(pkg.summaryContext).toBe("");
  });

  it("5. Question about an old project selectively retrieves relevant project memories", async () => {
    const repo = createTestRepo("user-old-proj");
    const { manager } = await seedRealisticUserMemories(repo);

    const pkg = await manager.buildContextPackage("What database and roadmap does Project Helios use?", {
      currentConversationId: "conv-helios-followup",
    });
    expect(pkg.retrievalSkipped).toBe(false);
    expect(pkg.rankedMemories.length).toBeGreaterThanOrEqual(1);
    expect(pkg.rankedMemories.some((m) => m.content.includes("Helios"))).toBe(true);
  });

  it("6. Explicit remember request persists verified memory and leaves existing memories intact", async () => {
    const repo = createTestRepo("user-remember");
    const { manager, engine } = await seedRealisticUserMemories(repo);
    const beforeCount = (await engine.listMemories()).length;

    const write = await manager.verifiedRememberWrite("Remember that my deployment region is ap-south-1.", {
      conversationId: "conv-mem-write",
    });
    expect(write.verified).toBe(true);
    const afterList = await engine.listMemories();
    expect(afterList.length).toBeGreaterThan(beforeCount);
    expect(afterList.some((m) => m.content.includes("ap-south-1"))).toBe(true);
  });

  it("7. Two independent conversations running simultaneously stay isolated", async () => {
    const repo = createTestRepo("user-simultaneous");
    const { manager } = await seedRealisticUserMemories(repo);

    const [ctxGreeting, ctxTech] = await Promise.all([
      manager.buildContextPackage("Hi", { currentConversationId: "conv-A" }),
      manager.buildContextPackage("What is our Kafka and Kubernetes setup for Helios?", {
        currentConversationId: "conv-B",
      }),
    ]);

    expect(ctxGreeting.rankedMemories).toHaveLength(0);
    expect(ctxGreeting.summaryContext).toBe("");
    expect(ctxTech.rankedMemories.some((m) => m.content.includes("Helios"))).toBe(true);
  });

  it("8. Conversation with no relevant memories returns empty memory context", async () => {
    const repo = createTestRepo("user-empty");
    const manager = new IntelligentMemoryContextManager(repo);

    const pkg = await manager.buildContextPackage("What is the boiling point of water?", {
      currentConversationId: "conv-empty",
    });
    expect(pkg.rankedMemories).toHaveLength(0);
    expect(pkg.summaryContext).toBe("");
    expect(pkg.pastConversationExcerpts).toHaveLength(0);
  });

  it("9. Conversation with multiple relevant memories ranks and caps them with 4-layer metadata", async () => {
    const repo = createTestRepo("user-multi-mem");
    const { manager } = await seedRealisticUserMemories(repo);

    const pkg = await manager.buildContextPackage(
      "In Project Helios, should we use PostgreSQL or TypeScript Vitest for the Kafka roadmap?",
      { currentConversationId: "conv-multi" },
    );
    expect(pkg.rankedMemories.length).toBeGreaterThanOrEqual(2);
    expect(pkg.rankedMemories.length).toBeLessThanOrEqual(5);
    expect(pkg.rankedMemories.every((m) => m.memoryLayer === "semantic" || m.memoryLayer === "procedural")).toBe(true);
  });
});
