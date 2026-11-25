import type { Turn } from "./types";

export interface ProviderModelCapabilities {
  id: string;
  label: string;
  contextWindowTokens: number;
  maxOutputTokens: number;
  capabilitiesKnown: boolean;
  note: string;
}

/**
 * Conservative, provider-aware capability registry.
 * When upstream model identity is unknown (e.g. multi-stage fallback router),
 * we use conservative 8,192-token context bounds and disclose uncertainty.
 */
export const PROVIDER_MODEL_CAPABILITIES: Record<string, ProviderModelCapabilities> = {
  "v1-fast": {
    id: "v1-fast",
    label: "Ayatrisya V1 Fast",
    contextWindowTokens: 8_192,
    maxOutputTokens: 2_048,
    capabilitiesKnown: false,
    note: "Conservative 8K context budget (upstream router may use Ayatrisya, HF, Gemini, or Cloudflare).",
  },
  "v2-best": {
    id: "v2-best",
    label: "Ayatrisya V2 Best",
    contextWindowTokens: 16_384,
    maxOutputTokens: 4_096,
    capabilitiesKnown: false,
    note: "Conservative 16K context budget (upstream router selects highest-tier available model).",
  },
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    contextWindowTokens: 128_000,
    maxOutputTokens: 8_192,
    capabilitiesKnown: true,
    note: "Gemini API (8,192 max output tokens).",
  },
  huggingface: {
    id: "huggingface",
    label: "Hugging Face Inference",
    contextWindowTokens: 8_192,
    maxOutputTokens: 2_048,
    capabilitiesKnown: true,
    note: "Hugging Face serverless router (2,048 max output tokens).",
  },
  cloudflare: {
    id: "cloudflare",
    label: "Cloudflare Workers AI",
    contextWindowTokens: 8_192,
    maxOutputTokens: 4_096,
    capabilitiesKnown: true,
    note: "Cloudflare Workers AI (4,096 max output tokens).",
  },
};

export function getModelCapabilities(modelId?: string): ProviderModelCapabilities {
  if (modelId && PROVIDER_MODEL_CAPABILITIES[modelId]) {
    return PROVIDER_MODEL_CAPABILITIES[modelId];
  }
  return {
    id: modelId || "unknown",
    label: modelId || "Unknown Model",
    contextWindowTokens: 8_192,
    maxOutputTokens: 2_048,
    capabilitiesKnown: false,
    note: "Unknown model capabilities; using conservative 8K context window.",
  };
}

/**
 * Estimates BPE-like token count from text (accounting for code symbols, whitespace,
 * and non-ASCII characters rather than naive fixed char division).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Split into word-like tokens, punctuation clusters, and CJK/non-ASCII runs
  const chunks = text.match(/[A-Za-z0-9]+|[^\sA-Za-z0-9]|\s+/g);
  if (!chunks) return 0;
  let tokens = 0;
  for (const chunk of chunks) {
    if (/^\s+$/.test(chunk)) {
      tokens += Math.ceil(chunk.length / 4);
    } else if (/^[A-Za-z0-9]+$/.test(chunk)) {
      tokens += Math.max(1, Math.ceil(chunk.length / 4.2));
    } else {
      // Punctuation / symbols / non-ASCII often map 1:1 or 1:2 in BPE
      tokens += chunk.length;
    }
  }
  return tokens + 4; // Per-message framing overhead
}

export interface ConversationContextSummary {
  version: 1;
  summarizedUpToIndex: number;
  topics: string[];
  decisions: string[];
  unresolvedQuestions: string[];
  summaryText: string;
  updatedAt: number;
}

export interface ContextAssemblyResult {
  messages: Turn;
  updatedSummary: ConversationContextSummary | null;
  telemetry: {
    totalHistoryMessages: number;
    includedRecentMessages: number;
    retrievedHistoricalMessages: number;
    summarizedMessages: number;
    estimatedInputTokens: number;
    contextWindowTokens: number;
    reservedOutputTokens: number;
    utilizationRatio: number;
    capabilitiesKnown: boolean;
    capabilityNote: string;
  };
}

const DECISION_PATTERN = /\b(decided|decision|use|using|switched to|prefer|always|never|port \d+|endpoint|database|architecture|framework|stack|must|rule|constraint|requirement)\b/i;
const QUESTION_PATTERN = /\?\s*$/;

function extractSentenceSignals(messages: Turn): {
  topics: string[];
  decisions: string[];
  unresolvedQuestions: string[];
} {
  const topics = new Set<string>();
  const decisions = new Set<string>();
  const unresolvedQuestions: string[] = [];

  for (const msg of messages) {
    const lines = msg.content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (msg.role === "user" && line.length > 10 && line.length <= 120 && topics.size < 6) {
        topics.add(line.replace(/[#*`]/g, "").slice(0, 90));
      }
      if (DECISION_PATTERN.test(line) && line.length <= 220 && decisions.size < 10) {
        decisions.add(`${msg.role === "user" ? "User" : "Assistant"}: ${line.slice(0, 180)}`);
      }
      if (msg.role === "user" && QUESTION_PATTERN.test(line) && line.length <= 160) {
        unresolvedQuestions.push(line.slice(0, 140));
      }
    }
  }

  return {
    topics: Array.from(topics).slice(-6),
    decisions: Array.from(decisions).slice(-10),
    unresolvedQuestions: unresolvedQuestions.slice(-3),
  };
}

/**
 * Incrementally updates a ConversationContextSummary when older messages fall
 * outside the active recent token window, preserving earlier decisions without
 * discarding prior summary state.
 */
export function updateIncrementalSummary(
  existing: ConversationContextSummary | null | undefined,
  messagesToSummarize: Turn,
  newUpToIndex: number,
): ConversationContextSummary {
  const extracted = extractSentenceSignals(messagesToSummarize);
  const mergedTopics = Array.from(new Set([...(existing?.topics ?? []), ...extracted.topics])).slice(-8);
  const mergedDecisions = Array.from(new Set([...(existing?.decisions ?? []), ...extracted.decisions])).slice(-12);
  const unresolvedQuestions = extracted.unresolvedQuestions.length > 0
    ? extracted.unresolvedQuestions
    : (existing?.unresolvedQuestions ?? []).slice(-3);

  const parts: string[] = [];
  if (mergedTopics.length > 0) {
    parts.push(`Topics covered: ${mergedTopics.join(" | ")}`);
  }
  if (mergedDecisions.length > 0) {
    parts.push(`Key facts & decisions:\n- ${mergedDecisions.join("\n- ")}`);
  }
  if (unresolvedQuestions.length > 0) {
    parts.push(`Open questions:\n- ${unresolvedQuestions.join("\n- ")}`);
  }

  return {
    version: 1,
    summarizedUpToIndex: newUpToIndex,
    topics: mergedTopics,
    decisions: mergedDecisions,
    unresolvedQuestions,
    summaryText: parts.join("\n\n") || `Summarized ${newUpToIndex} earlier conversation turns.`,
    updatedAt: Date.now(),
  };
}

function scoreHistoricalRelevance(msgContent: string, queryKeywords: string[]): number {
  if (queryKeywords.length === 0) return 0;
  const lower = msgContent.toLowerCase();
  let score = 0;
  for (const kw of queryKeywords) {
    if (lower.includes(kw)) score += 2;
  }
  if (DECISION_PATTERN.test(msgContent)) score += 1;
  return score;
}

/**
 * Intelligent token-budgeted context assembler:
 * - Never drops messages silently with a fake string.
 * - Reserves tokens for system directives, memory, and model output.
 * - Keeps as many recent turns as fit within budget (up to API's 120-message safety bound).
 * - Incrementally summarizes older turns and retrieves query-relevant historical turns.
 */
export function buildIntelligentChatContext(params: {
  history: Turn;
  modelId?: string;
  systemReserveTokens?: number;
  memoryContextTokens?: number;
  existingSummary?: ConversationContextSummary | null;
  maxMessagesPerRequest?: number;
}): ContextAssemblyResult {
  const {
    history,
    modelId,
    systemReserveTokens = 600,
    memoryContextTokens = 400,
    existingSummary = null,
    maxMessagesPerRequest = 110,
  } = params;

  const caps = getModelCapabilities(modelId);
  const availableInputTokens = Math.max(
    1_024,
    caps.contextWindowTokens - caps.maxOutputTokens - systemReserveTokens - memoryContextTokens,
  );

  if (history.length === 0) {
    return {
      messages: [],
      updatedSummary: existingSummary,
      telemetry: {
        totalHistoryMessages: 0,
        includedRecentMessages: 0,
        retrievedHistoricalMessages: 0,
        summarizedMessages: 0,
        estimatedInputTokens: 0,
        contextWindowTokens: caps.contextWindowTokens,
        reservedOutputTokens: caps.maxOutputTokens,
        utilizationRatio: 0,
        capabilitiesKnown: caps.capabilitiesKnown,
        capabilityNote: caps.note,
      },
    };
  }

  // Reserve ~20% of available input tokens for incremental summary + relevant historical retrieval when needed
  const recentBudgetTokens = Math.floor(availableInputTokens * 0.78);
  const recentSelected: Turn = [];
  let recentTokens = 0;
  let splitIndex = history.length;

  for (let i = history.length - 1; i >= 0; i--) {
    if (recentSelected.length >= maxMessagesPerRequest - 6) break;
    const msg = history[i];
    const msgTokens = estimateTokens(msg.content);
    if (recentSelected.length > 0 && recentTokens + msgTokens > recentBudgetTokens) {
      break;
    }
    recentSelected.unshift(msg);
    recentTokens += msgTokens;
    splitIndex = i;
  }

  // Everything before splitIndex is older history that exceeded the recent token budget
  const olderHistory = history.slice(0, splitIndex);
  let updatedSummary = existingSummary;
  const assembled: Turn = [];
  let retrievedCount = 0;
  let extraTokens = 0;

  if (olderHistory.length > 0) {
    const startIdx = existingSummary ? Math.min(existingSummary.summarizedUpToIndex, olderHistory.length) : 0;
    const newlyOmitted = olderHistory.slice(startIdx);
    if (newlyOmitted.length > 0 || !existingSummary) {
      updatedSummary = updateIncrementalSummary(existingSummary, newlyOmitted, olderHistory.length);
    }

    if (updatedSummary?.summaryText) {
      const summaryMsg: Turn[number] = {
        role: "assistant",
        content: `[Conversation Summary (${olderHistory.length} earlier messages)]\n${updatedSummary.summaryText}`,
      };
      const summaryTokens = estimateTokens(summaryMsg.content);
      if (recentTokens + summaryTokens <= availableInputTokens) {
        assembled.push(summaryMsg);
        extraTokens += summaryTokens;
      }
    }

    // Retrieve top relevant historical turns for the current user prompt (deduplicated against recentSelected)
    const latestUserMsg = [...recentSelected].reverse().find((m) => m.role === "user");
    const queryKeywords = (latestUserMsg?.content || "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4);

    if (queryKeywords.length > 0) {
      const recentContents = new Set(recentSelected.map((m) => m.content));
      const scored = olderHistory
        .map((msg, idx) => ({ msg, idx, score: scoreHistoricalRelevance(msg.content, queryKeywords) }))
        .filter((item) => item.score > 0 && !recentContents.has(item.msg.content))
        .sort((a, b) => b.score - a.score || b.idx - a.idx)
        .slice(0, 4)
        .sort((a, b) => a.idx - b.idx);

      for (const item of scored) {
        const t = estimateTokens(item.msg.content);
        if (recentTokens + extraTokens + t <= availableInputTokens && assembled.length + recentSelected.length < maxMessagesPerRequest) {
          assembled.push({
            role: item.msg.role,
            content: `[Recalled earlier turn #${item.idx + 1}]: ${item.msg.content}`,
          });
          extraTokens += t;
          retrievedCount++;
        }
      }
    }
  }

  const finalMessages: Turn = [...assembled, ...recentSelected];
  const totalEstTokens = recentTokens + extraTokens + systemReserveTokens + memoryContextTokens;

  return {
    messages: finalMessages,
    updatedSummary,
    telemetry: {
      totalHistoryMessages: history.length,
      includedRecentMessages: recentSelected.length,
      retrievedHistoricalMessages: retrievedCount,
      summarizedMessages: olderHistory.length,
      estimatedInputTokens: totalEstTokens,
      contextWindowTokens: caps.contextWindowTokens,
      reservedOutputTokens: caps.maxOutputTokens,
      utilizationRatio: Number(Math.min(1, totalEstTokens / caps.contextWindowTokens).toFixed(3)),
      capabilitiesKnown: caps.capabilitiesKnown,
      capabilityNote: caps.note,
    },
  };
}

/**
 * Builds an explicit anti-repetition continuation prompt from the end of a partial response.
 */
export function buildContinuationPrompt(partialText: string): string {
  const tail = partialText.slice(-180).trim();
  if (!tail) {
    return "Please continue your response seamlessly without repeating anything already written.";
  }
  return `Your previous response stopped before finishing. Continue seamlessly from right after this exact ending without repeating any earlier text:\n"...${tail}"`;
}

