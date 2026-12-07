import type { LocalRepository } from "./repository";
import type {
  MemoryCategory,
  MemoryEntry,
  AIMemorySummary,
  Conversation,
  Message,
} from "./types";
import { MemoryEngine, type CreateMemoryParams } from "./memory-engine";
import { AIMemorySummaryEngine } from "./ai-memory-summary-engine";
import { KnowledgeBaseEngine } from "./knowledge-engine";
import { atomic } from "./resource-operations";

const timestamp = () => new Date().toISOString();

export type MemoryLayer = "working" | "episodic" | "semantic" | "procedural";
export type QueryIntent = "greeting" | "explicit_memory" | "project_or_task";

const GREETING_INTENT_RE =
  /^(?:hi+|hello+|hey+|hii+|hola|namaste|yo+|sup|greetings|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you(?:\s+doing)?|what'?s\s+up|howdy|thanks|thank\s+you|ok|okay|bye|goodbye)(?:[\s!.,?~]*)$/i;

export function classifyQueryIntent(query: string): QueryIntent {
  const trimmed = (query || "").trim();
  if (!trimmed || GREETING_INTENT_RE.test(trimmed)) {
    return "greeting";
  }
  if (
    /\b(who am i|what(?:'s| is) my name|my name|what(?:'s| is) my favou?rite|what (?:colou?r|food|music|language|framework|stack) do i|what do i like|what did i ask you to remember|what do you know about me|tell me about me|about me|my profile|what project am i|remember(?:\s+that)?|don't forget|do not forget)\b/i.test(
      trimmed,
    )
  ) {
    return "explicit_memory";
  }
  return "project_or_task";
}

export function mapCategoryToMemoryLayer(category: MemoryCategory): MemoryLayer {
  switch (category) {
    case "work_preference":
      return "procedural";
    case "user_preference":
    case "project_context":
    case "technical_decision":
    default:
      return "semantic";
  }
}

export interface MemoryContextPackage {
  intent?: QueryIntent;
  retrievalSkipped?: boolean;
  summaryContext: string;
  rankedMemories: Array<{
    id: string;
    content: string;
    category: MemoryCategory;
    memoryLayer?: MemoryLayer;
    score: number;
    pinned: boolean;
    projectId?: string | null;
    sourceConversationId?: string | null;
  }>;
  knowledgePassages: Array<{
    text: string;
    citation: string;
    score?: number;
  }>;
  pastConversationExcerpts: Array<{
    conversationId: string;
    title: string;
    turnContent: string;
    role: "user" | "assistant";
    date: string;
  }>;
  projectContext?: {
    projectId: string;
    projectName?: string;
    activeArtifacts?: string[];
  } | null;
  totalEstimatedTokens: number;
  retrievalError?: string;
}

export interface ContextBuildOptions {
  projectId?: string | null;
  currentConversationId?: string | null;
  activeArtifacts?: string[];
  maxTotalTokens?: number;
  includeCrossConversationExcerpts?: boolean;
}

export interface MemoryExtractionResult {
  added: MemoryEntry[];
  superseded: MemoryEntry[];
  contradictionsDetected: number;
  failures: string[];
}

const RECOVERY_STORAGE_KEY = "ayatrisya_memory_write_recovery_queue";

/**
 * Intelligent Memory & Context Manager (Conversational Experience 2.0)
 * Orchestrates multi-factor ranking, contradiction resolution, cross-conversation
 * excerpt retrieval, token budgeting, and write-failure recovery.
 */
export class IntelligentMemoryContextManager {
  private memoryEngine: MemoryEngine;
  private summaryEngine: AIMemorySummaryEngine;
  private kbEngine: KnowledgeBaseEngine;

  constructor(private repo: LocalRepository) {
    this.memoryEngine = new MemoryEngine(repo);
    this.summaryEngine = new AIMemorySummaryEngine(repo);
    this.kbEngine = new KnowledgeBaseEngine(repo);
  }

  // =========================================================================
  // PART C: CONTEXT BUILDING & TOKEN BUDGET MANAGER
  // =========================================================================

  /**
   * Constructs an optimized, token-budget-governed context package for the model prompt.
   */
  async buildContextPackage(
    userQuery: string,
    options: ContextBuildOptions = {}
  ): Promise<MemoryContextPackage> {
    const intent = classifyQueryIntent(userQuery);
    if (intent === "greeting") {
      return {
        intent,
        retrievalSkipped: true,
        summaryContext: "",
        rankedMemories: [],
        knowledgePassages: [],
        pastConversationExcerpts: [],
        projectContext: null,
        totalEstimatedTokens: 0,
      };
    }

    const maxTotalTokens = options.maxTotalTokens ?? 2500;
    const maxChars = maxTotalTokens * 4;

    let charsRemaining = maxChars;
    let retrievalError: string | undefined;

    // 1. Layer A (Semantic & Procedural): Multi-Factor Ranked Discrete Memories (Cap: ~500 tokens / 2000 chars)
    const memoryCharBudget = Math.min(2000, charsRemaining);
    let rankedMemories: MemoryContextPackage["rankedMemories"] = [];
    try {
      rankedMemories = await this.retrieveAndRankMemories(userQuery, {
        projectId: options.projectId,
        maxChars: memoryCharBudget,
      });
    } catch (e: any) {
      retrievalError = e?.message || "Memory storage unavailable";
      console.warn("[IntelligentMemory] Memory retrieval failed:", e);
    }
    // 1.5 Filter out any legacy malformed question-as-memory entries from prompt injection
    const cleanRankedMemories = rankedMemories.filter((m) => !this.isMalformedQuestionMemory(m.content));

    const memoryCharsUsed = cleanRankedMemories.reduce((acc, m) => acc + m.content.length + 30, 0);
    charsRemaining -= memoryCharsUsed;

    // 2. Layer B (Semantic Summary): Only inject profile summary when query is explicit_memory, project-scoped, or matched ranked memories
    let summaryContext = "";
    if (intent === "explicit_memory" || cleanRankedMemories.length > 0 || Boolean(options.projectId)) {
      try {
        const summaryRecord = await this.summaryEngine.getSummary();
        if (summaryRecord) {
          summaryContext = this.summaryEngine.formatSummaryForPrompt(summaryRecord, Math.min(1200, charsRemaining));
          charsRemaining -= summaryContext.length;
        }
      } catch (e: any) {
        retrievalError = retrievalError || e?.message || "Memory summary storage unavailable";
        console.warn("[IntelligentMemory] Summary retrieval fallback:", e);
      }
    }

    // 3. Project Context & Active Artifacts (Cap: ~300 tokens / 1200 chars)
    let projectContext: MemoryContextPackage["projectContext"] = null;
    if (options.projectId) {
      projectContext = {
        projectId: options.projectId,
        activeArtifacts: options.activeArtifacts || [],
      };
      try {
        const proj = await this.repo.get<{ id: string; name: string }>("projects", options.projectId);
        if (proj) projectContext.projectName = proj.name;
      } catch { }
      charsRemaining -= 150;
    }

    // 4. Knowledge-Base Document Retrieval (Cap: ~800 tokens / 3200 chars)
    const kbCharBudget = Math.min(3200, charsRemaining);
    const knowledgePassages = await this.retrieveKnowledgePassages(userQuery, kbCharBudget);
    const kbCharsUsed = knowledgePassages.reduce((acc, k) => acc + k.text.length + k.citation.length, 0);
    charsRemaining -= kbCharsUsed;

    // 5. Cross-Conversation Semantic Search Excerpts (Cap: ~600 tokens / 2400 chars)
    let pastConversationExcerpts: MemoryContextPackage["pastConversationExcerpts"] = [];
    if (options.includeCrossConversationExcerpts !== false && charsRemaining > 400) {
      pastConversationExcerpts = await this.searchPastConversations(
        userQuery,
        options.currentConversationId,
        Math.min(2400, charsRemaining)
      );
    }

    const totalEstimatedChars =
      summaryContext.length +
      memoryCharsUsed +
      kbCharsUsed +
      pastConversationExcerpts.reduce((acc, p) => acc + p.turnContent.length + 40, 0);

    const pkg: MemoryContextPackage = {
      intent,
      retrievalSkipped: false,
      summaryContext,
      rankedMemories: cleanRankedMemories,
      knowledgePassages,
      pastConversationExcerpts,
      projectContext,
      totalEstimatedTokens: Math.ceil(totalEstimatedChars / 4),
      ...(retrievalError ? { retrievalError } : {}),
    };

    console.info(
      `[AIMemory:Context] Packaged context: ${cleanRankedMemories.length} ranked memories, ${pastConversationExcerpts.length} chat excerpts, summaryLength: ${summaryContext.length}, estTokens: ${pkg.totalEstimatedTokens}`
    );

    return pkg;
  }

  // =========================================================================
  // MULTI-FACTOR RELEVANCE RANKING (PART B.7)
  // =========================================================================

  /**
   * Ranks discrete memories by:
   * Score = (Semantic Relevance * 0.40) + (Importance * 0.25) + (Recency * 0.15) + (Project Alignment * 0.10) + (Pinned Bonus * 0.10)
   */
  async retrieveAndRankMemories(
    query: string,
    options: { projectId?: string | null; maxChars?: number } = {}
  ): Promise<MemoryContextPackage["rankedMemories"]> {
    const maxChars = options.maxChars ?? 2000;
    const allMemories = await this.memoryEngine.listMemories();
    if (allMemories.length === 0) return [];

    const queryTokens = this.tokenize(query);
    const isPersonalQuery =
      /\b(who am i|what(?:'s| is) my name|my name|what(?:'s| is) my favou?rite|what (?:colou?r|food|music|language|framework|stack) do i|what do i like|what did i ask you to remember|what do you know about me|tell me about me|about me|my profile|what project am i|when are you available|working hours|timezone)\b/i.test(
        query,
      );
    const now = Date.now();

    const scored = allMemories.map((m) => {
      // 1. Semantic Match Score (0 to 1.0)
      const memTokens = this.tokenize(m.content + " " + m.tags.join(" "));
      let matchCount = 0;
      for (const qt of queryTokens) {
        if (memTokens.has(qt)) matchCount++;
      }
      const semanticScore = queryTokens.size > 0 ? Math.min(1.0, matchCount / Math.max(1, queryTokens.size)) : 0;

      // 2. Importance Score (1 to 5 -> 0.2 to 1.0)
      const importanceScore = (m.importance ?? 3) / 5;

      // 3. Recency Decay (half-life ~30 days)
      const ageDays = (now - new Date(m.updatedAt).getTime()) / (1000 * 60 * 60 * 24);
      const recencyScore = Math.exp(-ageDays / 30);

      // 4. Project Alignment & Boundaries
      let projectScore = 0.5;
      if (options.projectId) {
        if (m.projectId === options.projectId) {
          projectScore = 1.0;
        } else if (m.projectId) {
          // Explicitly bound to a DIFFERENT project: NEVER inject into this project context
          return {
            id: m.id,
            content: m.content,
            category: m.category,
            score: 0,
            pinned: m.pinned,
            projectId: m.projectId,
            sourceConversationId: m.sourceConversationId,
            length: m.content.length,
          };
        } else {
          // Global memory: allowed within project with neutral score
          projectScore = 0.6;
        }
      } else {
        // Outside a project (general chat):
        if (m.projectId) {
          // If memory is bound to a project, only score if query actually references the project
          const projTokens = this.tokenize(m.projectId);
          let projMatched = false;
          for (const pt of projTokens) {
            if (queryTokens.has(pt)) { projMatched = true; break; }
          }
          projectScore = projMatched ? 0.9 : 0.1;
        } else {
          projectScore = 0.7;
        }
      }

      // 5. Pinned Bonus
      const pinnedScore = m.pinned ? 1.0 : 0.0;

      // Composite Weighted Score (require meaningful semantic relevance, explicit personal query, or active project match — never inject pinned memories blindly)
      const isIdentityOrPreference =
        m.category === "user_preference" || m.category === "work_preference" || m.category === "project_context";
      const isRelevantPinned =
        m.pinned && (semanticScore > 0 || (Boolean(options.projectId) && m.projectId === options.projectId));
      let finalScore = 0;
      if (isRelevantPinned || semanticScore >= 0.2 || (isPersonalQuery && isIdentityOrPreference)) {
        const effectiveSemantic =
          semanticScore > 0 ? semanticScore : isPersonalQuery && isIdentityOrPreference ? 0.55 : 0;
        finalScore =
          effectiveSemantic * 0.45 +
          importanceScore * 0.2 +
          recencyScore * 0.15 +
          projectScore * 0.1 +
          pinnedScore * 0.1;
      }

      return {
        id: m.id,
        content: m.content,
        category: m.category,
        memoryLayer: mapCategoryToMemoryLayer(m.category),
        score: Number(finalScore.toFixed(3)),
        pinned: m.pinned,
        projectId: m.projectId,
        sourceConversationId: m.sourceConversationId,
        length: m.content.length,
      };
    });

    // Only select candidates above relevance threshold, deduplicated and capped at 5
    const candidates = scored
      .filter((s) => s.score >= 0.25)
      .sort((a, b) => b.score - a.score);

    const result: MemoryContextPackage["rankedMemories"] = [];
    const seenContents = new Set<string>();
    let charsUsed = 0;

    for (const c of candidates) {
      if (result.length >= 5) break;
      const normKey = c.content.trim().toLowerCase();
      if (seenContents.has(normKey)) continue;
      if (charsUsed + c.length > maxChars) break;
      seenContents.add(normKey);
      result.push({
        id: c.id,
        content: c.content,
        category: c.category,
        memoryLayer: c.memoryLayer,
        score: c.score,
        pinned: c.pinned,
        projectId: c.projectId,
        sourceConversationId: c.sourceConversationId,
      });
      charsUsed += c.length;
    }

    return result;
  }

  // =========================================================================
  // CROSS-CONVERSATION SEMANTIC CHAT SEARCH (PART B.3, B.4)
  // =========================================================================

  /**
   * Searches past conversation turns across separate chat threads for relevant historical context.
   */
  async searchPastConversations(
    query: string,
    excludeConversationId?: string | null,
    maxChars = 2400
  ): Promise<MemoryContextPackage["pastConversationExcerpts"]> {
    const owner = this.repo.ownerId;
    const isHistoryQuery = this.isConversationHistoryQuery(query);
    const queryTokens = this.tokenize(query);
    if (queryTokens.size === 0 && !isHistoryQuery) return [];

    try {
      const allConvs = await this.repo.all<Conversation>("conversations", owner);
      const pastConvs = allConvs
        .filter((c) => !excludeConversationId || c.id !== excludeConversationId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 10); // Search the 10 most recent past chats

      const candidateExcerpts: Array<{
        conversationId: string;
        title: string;
        turnContent: string;
        role: "user" | "assistant";
        date: string;
        score: number;
      }> = [];

      for (const conv of pastConvs) {
        const messages = await this.repo.getMessages(conv.id);
        for (const msg of messages) {
          const content = (msg.content || "").trim();
          if (content.length < 20 || content.startsWith("/")) continue;

          const msgTokens = this.tokenize(content);
          let matchCount = 0;
          for (const qt of queryTokens) {
            if (msgTokens.has(qt)) matchCount++;
          }

          if (matchCount >= 2 || (queryTokens.size === 1 && matchCount >= 1)) {
            const score = matchCount / Math.max(1, queryTokens.size);
            candidateExcerpts.push({
              conversationId: conv.id,
              title: conv.title || "Previous Chat",
              turnContent: content.length > 350 ? content.slice(0, 350) + "…" : content,
              role: msg.role,
              date: msg.createdAt ? new Date(msg.createdAt).toLocaleDateString() : "",
              score,
            });
          }
        }
      }

      // Chronological fallback for explicit continuity queries ("what were we building?", "where did we stop?", "what did we decide?")
      if (candidateExcerpts.length === 0 && isHistoryQuery) {
        for (const conv of pastConvs.slice(0, 3)) {
          const messages = await this.repo.getMessages(conv.id);
          const substantive = messages.filter(
            (m) => (m.content || "").trim().length >= 12 && !(m.content || "").trim().startsWith("/") && !this.isConversationHistoryQuery(m.content || "")
          );
          const recentTurns = substantive.slice(-2);
          for (const msg of recentTurns) {
            const content = (msg.content || "").trim();
            candidateExcerpts.push({
              conversationId: conv.id,
              title: conv.title || "Previous Chat",
              turnContent: content.length > 350 ? content.slice(0, 350) + "…" : content,
              role: msg.role,
              date: msg.createdAt ? new Date(msg.createdAt).toLocaleDateString() : "",
              score: 0.5,
            });
          }
        }
      }

      candidateExcerpts.sort((a, b) => b.score - a.score);

      const excerpts: MemoryContextPackage["pastConversationExcerpts"] = [];
      let charsUsed = 0;
      for (const item of candidateExcerpts) {
        if (charsUsed + item.turnContent.length > maxChars) break;
        excerpts.push({
          conversationId: item.conversationId,
          title: item.title,
          turnContent: item.turnContent,
          role: item.role,
          date: item.date,
        });
        charsUsed += item.turnContent.length;
        if (excerpts.length >= 3) break;
      }

      return excerpts;
    } catch (e) {
      console.warn("[IntelligentMemory] Cross-conversation search fallback:", e);
      return [];
    }
  }

  // =========================================================================
  // KNOWLEDGE-BASE RETRIEVAL (PART B.6)
  // =========================================================================

  private async retrieveKnowledgePassages(
    query: string,
    maxChars: number
  ): Promise<MemoryContextPackage["knowledgePassages"]> {
    try {
      const kbs = await this.kbEngine.listKnowledgeBases();
      if (kbs.length === 0) return [];

      const passages: MemoryContextPackage["knowledgePassages"] = [];
      let charsUsed = 0;

      for (const kb of kbs.slice(0, 2)) {
        const matches = await this.kbEngine.searchKnowledgeBase(kb.id, query, { maxMatches: 2 });
        for (const m of matches) {
          if (charsUsed + m.chunk.text.length > maxChars) break;
          passages.push({
            text: m.chunk.text,
            citation: m.citation,
            score: m.score,
          });
          charsUsed += m.chunk.text.length;
        }
      }
      return passages;
    } catch {
      return [];
    }
  }

  // =========================================================================
  // MEMORY EXTRACTION, CONTRADICTION & DEDUPLICATION (PART D)
  // =========================================================================

  /**
   * Identifies passwords, API keys, JWT tokens, private keys, or secrets.
   * Ensures confidential credentials are NEVER persisted as memories.
   */
  containsSecrets(text: string): boolean {
    if (!text || typeof text !== "string") return false;
    const secretPatterns = [
      /\b(?:password|passwd|pwd)\s*[:=]\s*\S+/i,
      /\b(?:api[_-]?key|secret[_-]?key|client[_-]?secret|auth[_-]?token|bearer[_-]?token|access[_-]?token)\s*[:=]\s*\S+/i,
      /\b(?:sk-[a-zA-Z0-9_-]{15,}|ghp_[a-zA-Z0-9]{20,}|gho_[a-zA-Z0-9]{20,}|xox[baprs]-[a-zA-Z0-9]{10,}|AIzaSy[a-zA-Z0-9_-]{30,})\b/,
      /\b(?:BEGIN (?:RSA|OPENSSH|EC|PGP) PRIVATE KEY)\b/i,
      /\beyJ[a-zA-Z0-9_-]{10,}\.eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/, // JWT tokens
    ];
    return secretPatterns.some((pattern) => pattern.test(text));
  }

  isQuestionOrInterrogative(text: string): boolean {
    const t = (text || "").trim();
    if (!t) return false;
    if (t.endsWith("?")) return true;
    return /^(?:what|where|when|why|how|who|whom|whose|which|were\s+we|are\s+we|did\s+we|do\s+we|have\s+we|can\s+we|could\s+we|will\s+we|should\s+we|can\s+you|could\s+you|would\s+you|do\s+you|did\s+you|are\s+you|is\s+(?:there|this|that|it|my|our)|tell\s+me\s+(?:what|where|when|why|how|who|if|whether)|remind\s+me)\b/i.test(
      t
    );
  }

  isTemporaryOrActionRequest(text: string): boolean {
    const t = (text || "").trim();
    if (!t) return false;
    if (
      /^(?:let'?s\s+(?:make|create|generate|build|write|do|try|test|explore)|make\s+(?:me\s+)?(?:a|an|some)\b|create\s+(?:a|an|some)\b|generate\s+(?:a|an|some)\b|write\s+(?:a|an|some)\b|help\s+me\s+(?:make|create|generate|write|understand|fix)\b)/i.test(
        t
      )
    ) {
      return !/\b(?:my\s+project\s+is|our\s+project\s+is|remember(?:\s+that)?|i\s+prefer|we\s+prefer|my\s+name\s+is)\b/i.test(t);
    }
    return false;
  }

  isMalformedQuestionMemory(content: string): boolean {
    const c = (content || "").trim();
    if (!c) return true;
    return this.isQuestionOrInterrogative(c);
  }

  isConversationHistoryQuery(query: string): boolean {
    const q = (query || "").trim();
    return /\b(what\s+were\s+we\s+(?:building|doing|working\s+on|discussing|talking\s+about)|where\s+did\s+we\s+(?:stop|leave\s+off)|continue\s+(?:our|the)\s+(?:project|work|chat|conversation)|last\s+time|previous\s+(?:conversation|chat|session)|what\s+did\s+we\s+(?:decide|build|agree)|our\s+last\s+(?:chat|conversation|session))\b/i.test(
      q
    );
  }

  /**
   * Post-turn extraction pipeline:
   * 1. Detect candidate memories from the user turn.
   * 2. Classify type, confidence, and importance.
   * 3. Detect contradictions against prior memories.
   * 4. Deduplicate and commit via write-safe transaction.
   * 5. Record any failures into the persistent recovery queue.
   */
  async processTurnAndExtractMemories(
    userMessage: string,
    assistantReply: string,
    options: {
      conversationId?: string | null;
      projectId?: string | null;
    } = {}
  ): Promise<MemoryExtractionResult> {
    const text = userMessage.trim();
    const result: MemoryExtractionResult = {
      added: [],
      superseded: [],
      contradictionsDetected: 0,
      failures: [],
    };

    // Filter non-actionable or trivial messages
    if (text.length < 8 || text.startsWith("/")) {
      return result;
    }

    // Explicit memory correction check (e.g. "Actually I use X now", "Correction: ...", "Switched from X to Y")
    const isExplicitCorrection = /\b(actually|correction:?|changed to|switched to|update memory|no longer use|instead of|replace .* with|stop using|switch(?:ed)? from|switched our|changed from|migrated from)\b/i.test(text);

    // Comprehensive extraction pattern matching across identity, preferences, technical stack, projects, decisions, and explicit remember requests
    const isExplicitRemember = /\b(?:remember(?:\s+that)?|don't forget|do not forget|keep in mind|save this)\b/i.test(text);
    const candidateClues = /\b(i prefer|we prefer|prefer\b|i want|we want|i like|i love|my favou?rite|i always|we always|always use|never use|always do|never do|always respond|i never|avoid\b|my name is|call me|i am|i'm|we are a|we are an|i work as|my role is|my team is|our team is|i am working on|we are working on|working on|i am building|we are building|building\b|my project is|our project is|project is called|is called|repo is|our app is|my app is|our stack is|tech stack|we use|i use|using\b|uses\b|built with|written in|runs on|deployed (?:on|to)|hosted (?:on|at)|database is|db is|primary database|its database|our database|the database|framework is|backend is|frontend is|my goal is|our goal is|i decided to|we decided to|decided to|settled on|we settled on|we chose|i chose|timezone is|my email is|my working hours|i work remotely|i live in|based in|located in|please note|note that|remember|keep in mind)\b/i;

    if (!isExplicitCorrection && !isExplicitRemember && !candidateClues.test(text)) {
      return result;
    }

    // Determine candidate statements:
    // If the turn is a cohesive multi-sentence declaration without explicit negative directives (<= 350 chars, e.g. "My project is called Project Orion. Its primary database is PostgreSQL."),
    // keep the unified turn as the primary candidate so subject/entity ("Project Orion") and attribute ("PostgreSQL") remain bound together.
    const rawSentences = text.match(/[^.!?]+[.!?]?/g) || [text];
    const candidateStatements: string[] = [];

    const hasNegativeDirective = /\b(stop using|no longer use|don't use|do not use|switch(?:ed)? from|instead of)\b/i.test(text);
    if (!isExplicitCorrection && !hasNegativeDirective && text.length <= 350 && rawSentences.length > 1 && candidateClues.test(text)) {
      candidateStatements.push(text.trim());
    } else {
      for (const raw of rawSentences) {
        const trimmed = raw.trim().replace(/^[-*•\s]+/, "");
        if (trimmed.length >= 8 && (isExplicitCorrection || candidateClues.test(trimmed))) {
          candidateStatements.push(trimmed);
        }
      }
    }

    for (const rawSentence of candidateStatements) {
      const sentence = rawSentence.trim().replace(/^[-*•\s]+/, "");
      if (sentence.length < 8) continue;
      if (!isExplicitCorrection && !candidateClues.test(sentence)) continue;

      // Quality Control Gate: Never store questions, interrogatives, or temporary one-off requests as facts/projects
      if (this.isQuestionOrInterrogative(sentence)) {
        continue;
      }
      if (!isExplicitRemember && !isExplicitCorrection && this.isTemporaryOrActionRequest(sentence)) {
        continue;
      }

      // Privacy & Security Guard: Never store passwords, API keys or secret credentials
      if (this.containsSecrets(sentence)) {
        continue;
      }

      const normalized = sentence.toLowerCase().replace(/[^\w\s]/g, "");

      // Classify Category
      let category: MemoryCategory = "user_preference";
      if (/\b(prefer|like|love|favou?rite|my name|i am|i'm|call me|remember|style|tone|format|always|never|avoid|i always|we always|i never)\b/i.test(sentence) && !/\b(decided|chose|settled on|switched to|migrated to)\b/i.test(sentence)) {
        category = "user_preference";
      } else if (/project|app|codebase|repo|building|dashboard|backend|frontend/i.test(sentence)) {
        category = "project_context";
      } else if (/database|db|postgres|mysql|sqlite|mongo|redis|decided|chosen|architect|settled on|switch(?:ed)?|changed|stack|we use|framework|library|language|python|typescript|golang|rust|react|vue/i.test(sentence)) {
        category = "technical_decision";
      } else if (/schedule|work|team|hours|calendar|daily|weekly|remote|timezone|role|job/i.test(sentence)) {
        category = "work_preference";
      }

      // Compute Importance & Confidence
      const importance = isExplicitCorrection ? 5 : /\balways|never|essential|critical|must\b/i.test(sentence) ? 4 : 3;
      const confidence = isExplicitCorrection ? 0.95 : isExplicitRemember ? 0.92 : 0.85;
      if (confidence < 0.75) continue;

      // Contradiction & Superseding Check
      const existing = await this.memoryEngine.listMemories();
      const sentenceTokens = this.tokenize(sentence);

      // Check if a specific target being superseded is named: e.g. "switched from X", "stop using X", "instead of X"
      const targetMatch = sentence.match(/(?:switch(?:ed)? from|instead of|no longer use|stop using)\s+([a-zA-Z0-9_#-]+)/i);
      const supersededTarget = targetMatch ? targetMatch[1].toLowerCase() : null;

      for (const oldMem of existing) {
        const oldContentLower = oldMem.content.toLowerCase();
        const oldTokens = this.tokenize(oldMem.content);
        const overlap = this.calculateOverlap(sentenceTokens, oldTokens);

        const targetMatchesDirectly = supersededTarget && oldContentLower.includes(supersededTarget);
        const sharesSpecificDomain =
          (/\b(database|db|postgres|mysql|sqlite|mongo|redis)\b/i.test(sentence) && /\b(database|db|postgres|mysql|sqlite|mongo|redis)\b/i.test(oldContentLower)) ||
          (/\b(framework|react|vue|angular|svelte|next|nuxt)\b/i.test(sentence) && /\b(framework|react|vue|angular|svelte|next|nuxt)\b/i.test(oldContentLower)) ||
          (/\b(theme|dark mode|light mode|styling)\b/i.test(sentence) && /\b(theme|dark mode|light mode|styling)\b/i.test(oldContentLower));

        const sharesDomain =
          (oldMem.category === category || oldMem.category === "technical_decision" || oldMem.category === "user_preference") &&
          (overlap >= 0.25 || targetMatchesDirectly || (sharesSpecificDomain && isExplicitCorrection));

        if ((sharesDomain && isExplicitCorrection) || targetMatchesDirectly) {
          result.contradictionsDetected++;
          try {
            await this.memoryEngine.deleteMemory(oldMem.id);
            result.superseded.push(oldMem);
          } catch (e) {
            console.warn("[IntelligentMemory] Could not delete superseded memory:", e);
          }
        }
      }

      // If the sentence was purely a negative directive (e.g. "Stop using X") without declaring what to use instead, do not persist it
      if (/\b(stop using|no longer use|don't use|do not use)\b/i.test(sentence) && !/\b(instead|prefer|switch(?:ed)? to|we use|now)\b/i.test(sentence)) {
        continue;
      }

      // Deduplication Check
      const isDuplicate = existing.some((m) => {
        if (m.id && result.superseded.some((s) => s.id === m.id)) return false;
        const oldNorm = m.content.toLowerCase().replace(/[^\w\s]/g, "");
        return oldNorm === normalized || oldNorm.includes(normalized) || normalized.includes(oldNorm);
      });

      // Cleanse replacement statements & strip leading "remember (that)" wrapper
      const cleanedRemember = sentence.replace(/^(?:please\s+)?remember(?:\s+that)?\s+/i, "").trim();
      const candidateText = cleanedRemember.length >= 4 ? cleanedRemember : sentence;
      const finalSentence = candidateText.replace(
        /\b(switched|switch|changed|migrated|moved)\s+from\s+[a-zA-Z0-9_#-]+\s+to\s+/i,
        (_m, verb) => `${verb} to `,
      );
      const finalTokens = this.tokenize(finalSentence);

      if (!isDuplicate) {
        try {
          const entry = await this.safeCreateMemory({
            category,
            content: finalSentence,
            pinned: isExplicitRemember || /\b(?:my name is|call me|i am|i'm)\b/i.test(finalSentence),
            sourceConversationId: options.conversationId || null,
            projectId: options.projectId || null,
            tags: Array.from(finalTokens).slice(0, 8),
            confidence,
            importance,
          });
          result.added.push(entry);
          console.info(`[AIMemory:Write] Persisted memory [${category}]: "${finalSentence.slice(0, 60)}..."`);
        } catch (err: any) {
          result.failures.push(err?.message || "Failed to persist memory");
          if (!isExplicitRemember) {
            this.queueWriteRecovery({
              category,
              content: finalSentence,
              sourceConversationId: options.conversationId || null,
              projectId: options.projectId || null,
              tags: Array.from(finalTokens).slice(0, 8),
            });
          }
        }
      }
    }

    // Trigger Layer B Summary update automatically whenever memories or corrections occur
    if (result.added.length > 0 || result.superseded.length > 0) {
      try {
        await this.summaryEngine.generateSummary();
      } catch (e) {
        console.warn("[IntelligentMemory] Summary re-synthesis notice:", e);
      }
    }

    return result;
  }

  /**
   * Verified explicit memory write:
   * 1. Extracts & validates requested information
   * 2. Writes to persistent IndexedDB storage
   * 3. Reads back from IndexedDB and confirms content match
   * 4. Returns verified status — never falsely confirms on failure
   */
  async verifiedRememberWrite(
    userMessage: string,
    options: {
      conversationId?: string | null;
      projectId?: string | null;
    } = {},
  ): Promise<{ verified: boolean; entries: MemoryEntry[]; error?: string }> {
    const extraction = await this.processTurnAndExtractMemories(userMessage, "", options);
    if (extraction.failures.length > 0) {
      return {
        verified: false,
        entries: [],
        error: extraction.failures.join("; "),
      };
    }

    if (extraction.added.length === 0) {
      const existing = await this.memoryEngine.listMemories();
      const cleaned = userMessage.trim().replace(/^(?:please\s+)?remember(?:\s+that)?\s+/i, "").trim().toLowerCase();
      const matched = existing.filter((m) => {
        const mc = m.content.toLowerCase();
        return mc === cleaned || mc.includes(cleaned) || cleaned.includes(mc);
      });
      if (matched.length > 0) {
        return { verified: true, entries: matched };
      }
      return {
        verified: false,
        entries: [],
        error: "Could not extract a verifiable memory item from the request.",
      };
    }

    const verifiedEntries: MemoryEntry[] = [];
    for (const entry of extraction.added) {
      const readBack = await this.repo.get<MemoryEntry>("aiMemories", entry.id);
      if (!readBack || readBack.content !== entry.content) {
        return {
          verified: false,
          entries: verifiedEntries,
          error: `Write verification failed for memory "${entry.content.slice(0, 40)}".`,
        };
      }
      verifiedEntries.push(readBack);
    }

    return {
      verified: verifiedEntries.length > 0,
      entries: verifiedEntries,
    };
  }

  // =========================================================================
  // WRITE FAILURE DETECTION & RECOVERY QUEUE (PART B.13, E)
  // =========================================================================

  private async safeCreateMemory(params: CreateMemoryParams): Promise<MemoryEntry> {
    try {
      return await this.memoryEngine.createMemory(params);
    } catch (err) {
      console.warn("[IntelligentMemory] Memory write error detected. Enqueueing recovery:", err);
      throw err;
    }
  }

  private queueWriteRecovery(params: CreateMemoryParams): void {
    try {
      const raw = localStorage.getItem(RECOVERY_STORAGE_KEY) || "[]";
      const queue: CreateMemoryParams[] = JSON.parse(raw);
      queue.push(params);
      localStorage.setItem(RECOVERY_STORAGE_KEY, JSON.stringify(queue.slice(-20)));
    } catch { }
  }

  /**
   * Attempts to drain and retry pending memories in the recovery queue.
   */
  async flushRecoveryQueue(): Promise<number> {
    try {
      const raw = localStorage.getItem(RECOVERY_STORAGE_KEY);
      if (!raw) return 0;
      const queue: CreateMemoryParams[] = JSON.parse(raw);
      if (queue.length === 0) return 0;

      let recovered = 0;
      const remaining: CreateMemoryParams[] = [];

      for (const item of queue) {
        try {
          await this.memoryEngine.createMemory(item);
          recovered++;
        } catch {
          remaining.push(item);
        }
      }

      if (remaining.length === 0) {
        localStorage.removeItem(RECOVERY_STORAGE_KEY);
      } else {
        localStorage.setItem(RECOVERY_STORAGE_KEY, JSON.stringify(remaining));
      }
      return recovered;
    } catch {
      return 0;
    }
  }

  // =========================================================================
  // MEMORY EXPORT & RESTORATION (PART B.12, B.14)
  // =========================================================================

  /**
   * Exports all discrete memories and summaries as a structured JSON object.
   */
  async exportMemoriesAsJson(): Promise<string> {
    const memories = await this.memoryEngine.listMemories();
    const summary = await this.summaryEngine.getSummary();
    return JSON.stringify(
      {
        exportedAt: timestamp(),
        ownerId: this.repo.ownerId,
        totalMemories: memories.length,
        memories,
        aiMemorySummary: summary,
      },
      null,
      2
    );
  }

  /**
   * Exports memories formatted into clean, readable Markdown.
   */
  async exportMemoriesAsMarkdown(): Promise<string> {
    const memories = await this.memoryEngine.listMemories();
    const summary = await this.summaryEngine.getSummary();

    const lines: string[] = [
      `# Ayatrisya AI Memory Export`,
      `*Generated on ${new Date().toLocaleString()}*`,
      "",
    ];

    if (summary?.overview) {
      lines.push(`## Core Profile Overview`, summary.overview, "");
    }

    lines.push(`## Stored Discrete Memories (${memories.length})`);
    for (const m of memories) {
      const pin = m.pinned ? "📌 " : "";
      const proj = m.projectId ? ` *(Project: ${m.projectId})*` : "";
      lines.push(`- ${pin}**[${m.category}]** ${m.content}${proj}`);
    }

    return lines.join("\n");
  }

  /**
   * Imports discrete memories and summary from structured JSON.
   * Cleanses incoming entries of any secret credentials, deduplicates,
   * stores memories, and updates the memory summary atomically.
   */
  async importMemoriesFromJson(jsonString: string): Promise<{ count: number; summaryUpdated: boolean }> {
    let parsed: any;
    try {
      parsed = JSON.parse(jsonString);
    } catch {
      throw new Error("Invalid JSON format for memory import.");
    }

    const rawMemories: any[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.memories)
        ? parsed.memories
        : [];

    let count = 0;
    const existing = await this.memoryEngine.listMemories();

    for (const item of rawMemories) {
      if (!item || typeof item.content !== "string" || !item.content.trim()) continue;
      const content = item.content.trim();

      // Privacy guard: scrub secrets prior to import
      if (this.containsSecrets(content)) continue;

      const category: MemoryCategory = [
        "user_preference",
        "project_context",
        "technical_decision",
        "work_preference",
        "interaction_pattern",
      ].includes(item.category)
        ? item.category
        : "user_preference";

      const tags = Array.isArray(item.tags) ? item.tags.map(String) : [];
      const pinned = Boolean(item.pinned);
      const projectId = item.projectId ? String(item.projectId) : null;

      // Duplicate check
      const normContent = content.toLowerCase().replace(/[^\w\s]/g, "");
      const isDup = existing.some((m) => {
        const norm = m.content.toLowerCase().replace(/[^\w\s]/g, "");
        return norm === normContent;
      });

      if (!isDup) {
        const created = await this.safeCreateMemory({
          category,
          content,
          tags,
          pinned,
          projectId,
        });
        existing.push(created);
        count++;
      }
    }

    let summaryUpdated = false;
    if (parsed?.aiMemorySummary && typeof parsed.aiMemorySummary === "object") {
      await this.summaryEngine.saveSummary(parsed.aiMemorySummary);
      summaryUpdated = true;
    } else if (count > 0) {
      await this.summaryEngine.generateSummary();
      summaryUpdated = true;
    }

    return { count, summaryUpdated };
  }

  // =========================================================================
  // TOKENIZATION & STRING HELPERS
  // =========================================================================

  private static readonly SHORT_TECHNICAL_WORDS = new Set([
    "db", "go", "ai", "js", "ts", "ui", "os", "ml", "ci", "cd", "pr", "sql", "git",
  ]);

  private tokenize(text: string): Set<string> {
    const words = text
      .toLowerCase()
      .replace(/[^\w\s]/g, " ")
      .split(/\s+/)
      .filter((w) => (w.length >= 3 || IntelligentMemoryContextManager.SHORT_TECHNICAL_WORDS.has(w)) && !this.isStopWord(w));
    return new Set(words);
  }

  private calculateOverlap(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 || b.size === 0) return 0;
    let common = 0;
    for (const item of a) {
      if (b.has(item)) common++;
    }
    return common / Math.min(a.size, b.size);
  }

  private isStopWord(w: string): boolean {
    const stops = new Set([
      "the", "and", "that", "have", "for", "not", "with", "you", "this",
      "but", "his", "from", "they", "say", "her", "she", "will", "one",
      "all", "would", "there", "their", "what", "out", "about", "who",
      "get", "which", "when", "make", "can", "like", "time", "just",
      "him", "know", "take", "people", "into", "year", "your", "good",
      "some", "could", "them", "see", "other", "than", "then", "now",
      "does", "doing", "did", "were", "been", "being", "how", "why",
      "are", "was", "has", "had",
    ]);
    return stops.has(w);
  }
}
