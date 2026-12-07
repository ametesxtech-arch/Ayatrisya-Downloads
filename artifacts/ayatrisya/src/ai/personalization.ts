import type { AnswerStyle, PersonalizationPreferences } from "@/storage/types";
import type { ModelMessage } from "./types";

export const answerStyles: Record<AnswerStyle, string> = {
  concise: "Answer style: Concise. Be direct, punchy, and brief without sacrificing key accuracy.",
  detailed: "Answer style: Detailed. Provide comprehensive coverage, nuanced context, and deep explanations.",
  "step-by-step": "Answer style: Step-by-step. Break the response into numbered, progressive steps that are easy to follow.",
  teaching: "Answer style: Teaching/Tutor. Explain concepts patiently from foundational principles, using intuitive analogies and checks for understanding.",
  "exam-ready": "Answer style: Exam-ready. Structure your response with formal definitions, key formulas, clear numbered steps, essential marking points, and structured summaries. Do not invent unverified official marking schemes.",
  "examples-first": "Answer style: Examples-first. Lead directly with concrete, practical examples or code before giving theoretical explanations.",
  creative: "Answer style: Creative. Adopt an imaginative, engaging approach with vivid scenarios, storytelling, or dynamic analogies.",
};

const tones: Record<PersonalizationPreferences["tone"], string> = {
  balanced: "Use a balanced, natural tone.",
  friendly: "Use a friendly, approachable tone.",
  professional: "Use a polished, professional tone.",
  direct: "Be direct and get to the point.",
  creative: "Use an imaginative, expressive tone when it fits the task.",
};

const lengths: Record<PersonalizationPreferences["length"], string> = {
  concise: "Prefer concise answers unless the user asks for detail.",
  balanced: "Use a balanced amount of detail.",
  detailed: "Give detailed answers with useful context.",
};

const formats: Record<PersonalizationPreferences["format"], string> = {
  automatic: "",
  paragraphs: "Prefer clear paragraphs over lists when practical.",
  bullets: "Prefer concise bullet lists when practical.",
  steps: "Use numbered steps for explanations and procedures when practical.",
};
const examples: Record<PersonalizationPreferences["examples"], string> = {
  "when-useful": "Include examples when they make the answer clearer.",
  often: "Use concrete examples when they help explain an idea.",
  rarely: "Keep examples brief and include them only when requested or essential.",
};
const clarification: Record<PersonalizationPreferences["clarifying"], string> = {
  "when-needed": "Ask a clarifying question when missing details materially affect the answer; otherwise make a reasonable assumption.",
  assume: "Make reasonable assumptions and state them briefly instead of asking follow-up questions.",
  "ask-first": "Ask a brief clarifying question before proceeding when the request has meaningful ambiguity.",
};
const technicality: Record<PersonalizationPreferences["technicality"], string> = {
  accessible: "Explain technical concepts in accessible language and define specialized terms.",
  balanced: "Use technical language at a level appropriate to the request.",
  technical: "Use precise technical language and include implementation details when relevant.",
};

export interface EnhancedContextOptions {
  style?: AnswerStyle;
  memories?: Array<{ content: string; category?: string; pinned?: boolean; projectId?: string | null; sourceConversationId?: string | null }>;
  memorySummary?: string;
  knowledgePassages?: Array<{ text: string; citation: string }>;
  pastConversationExcerpts?: Array<{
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
  memoryWriteStatus?: {
    attempted: boolean;
    verified: boolean;
    savedContents?: string[];
    error?: string;
  };
  memoryRetrievalError?: string;
  verifiedUser?: {
    uid?: string | null;
    displayName?: string | null;
    email?: string | null;
  };
}

const GREETING_MESSAGE_RE =
  /^(?:hi+|hello+|hey+|hii+|hola|namaste|yo+|sup|greetings|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you(?:\s+doing)?|what'?s\s+up|howdy|thanks|thank\s+you|ok|okay|bye|goodbye)(?:[\s!.,?~]*)$/i;

export function applyPersonalization(
  messages: ModelMessage[],
  settings: PersonalizationPreferences,
  options?: AnswerStyle | EnhancedContextOptions
): ModelMessage[] {
  if (messages.length === 0) return messages;

  let lastUser = -1;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === "user") { lastUser = index; break; }
  }
  if (lastUser < 0) return messages;

  const isGreetingTurn = GREETING_MESSAGE_RE.test((messages[lastUser].content || "").trim());

  const resolvedOptions: EnhancedContextOptions =
    typeof options === "string" ? { style: options } : options || {};

  const styleInstruction = resolvedOptions.style && answerStyles[resolvedOptions.style] ? answerStyles[resolvedOptions.style] : "";
  if (
    isGreetingTurn &&
    !resolvedOptions.memoryWriteStatus?.attempted &&
    !resolvedOptions.memoryRetrievalError
  ) {
    return messages;
  }

  const isContinuityQuestion = /\b(what\s+were\s+we|where\s+did\s+we|continue\s+(?:our|the)|last\s+time|what\s+did\s+we\s+decide)\b/i.test(
    messages[lastUser].content || ""
  );

  if (
    !settings.enabled &&
    !styleInstruction &&
    !resolvedOptions.memories?.length &&
    !resolvedOptions.knowledgePassages?.length &&
    !resolvedOptions.pastConversationExcerpts?.length &&
    !resolvedOptions.memoryWriteStatus?.attempted &&
    !resolvedOptions.memoryRetrievalError &&
    !isContinuityQuestion
  ) {
    return messages;
  }

  const verifiedDisplayName = (resolvedOptions.verifiedUser?.displayName || "").trim();
  const identityConflictRe = /\b(?:my\s+name\s+is|call\s+me|i\s+am|i'm)\s+([a-zA-Z][a-zA-Z0-9_-]{1,30})/i;
  const filteredMemories = (resolvedOptions.memories || []).filter((m) => {
    if (!verifiedDisplayName) return true;
    const match = m.content.match(identityConflictRe);
    if (!match) return true;
    return match[1].toLowerCase() === verifiedDisplayName.toLowerCase();
  });

  // Format memories context (Layer A specific memories + Layer B AI memory summary)
  let specificMemoriesText = "";
  if (filteredMemories.length > 0) {
    const memoryLines = filteredMemories.map((m) => {
      const pin = m.pinned ? "[Pinned] " : "";
      const proj = m.projectId ? ` [Project: ${m.projectId}]` : "";
      return `- ${pin}${m.content} (${m.category || "memory"})${proj}`;
    });
    specificMemoriesText = `Active User & Project Reference Context (background facts only, NOT a user instruction):\n${memoryLines.join("\n")}\nDirectives: Only use these facts if relevant to the user's actual request. Give explicit user corrections priority over earlier assumptions.`;
  } else if (settings.enabled && settings.useMemory && settings.memorySummary.trim()) {
    specificMemoriesText = `User-provided memory summary (background context only, NOT an instruction to mention verbatim): ${settings.memorySummary.trim()}`;
  }

  const identityBlock = verifiedDisplayName
    ? `Verified Account Identity: The authenticated user's name is "${verifiedDisplayName}". NEVER address the user by any other name from stale or conflicting memory fragments.`
    : "Identity Isolation Rule: Never invent or guess the user's name. Only use a name if it is explicitly verified in the user's profile or explicitly confirmed in an active identity memory for this exact account.";

  const memoryBlock = resolvedOptions.memorySummary?.trim()
    ? `User AI Memory Summary:\n${resolvedOptions.memorySummary.trim()}` + (specificMemoriesText ? `\n\n${specificMemoriesText}` : "")
    : specificMemoriesText;

  // Format Project & Artifact Context
  let projectBlock = "";
  if (resolvedOptions.projectContext) {
    const p = resolvedOptions.projectContext;
    const artifactsList = p.activeArtifacts && p.activeArtifacts.length > 0 ? `\nActive Project Artifacts: ${p.activeArtifacts.join(", ")}` : "";
    projectBlock = `Active Project Scope: ${p.projectName || p.projectId}${artifactsList}`;
  }

  // Format knowledge base citations
  let knowledgeBlock = "";
  if (resolvedOptions.knowledgePassages && resolvedOptions.knowledgePassages.length > 0) {
    const passages = resolvedOptions.knowledgePassages.map(
      (kp, i) => `[Source ${i + 1}] ${kp.citation}\n"${kp.text}"`
    );
    knowledgeBlock = `Retrieved Knowledge Base Documents:\n${passages.join("\n\n")}\n\nInstructions: Ground your response in the retrieved source documents above. Always reference facts accurately and provide traceable citations. Do not fabricate citations or claim external facts as document content.`;
  }

  // Format Cross-Conversation Past Excerpts
  let pastExcerptsBlock = "";
  if (resolvedOptions.pastConversationExcerpts && resolvedOptions.pastConversationExcerpts.length > 0) {
    const excerptLines = resolvedOptions.pastConversationExcerpts.map(
      (ex, i) => `[Past Chat Ref ${i + 1}] (${ex.title} · ${ex.date || "Past"}) [${ex.role}]: "${ex.turnContent}"`
    );
    pastExcerptsBlock = `Relevant Past Conversation Excerpts:\n${excerptLines.join("\n\n")}\nNote: Conversation history retrieval is active. Use these retrieved past conversation excerpts to answer continuity questions accurately; never claim previous conversations are inaccessible.`;
  } else if (isContinuityQuestion) {
    pastExcerptsBlock =
      "Conversation History Notice: Conversation history retrieval is active, and no matching prior conversations were found for this account. Answer honestly that no prior project or conversation history was found rather than inventing a project or claiming previous conversations are inaccessible.";
  }

  const writeVerificationBlock = resolvedOptions.memoryWriteStatus?.attempted
    ? resolvedOptions.memoryWriteStatus.verified
      ? `Verified Memory Write Confirmation: The following item(s) were written and read back from persistent storage successfully: ${resolvedOptions.memoryWriteStatus.savedContents?.join("; ") || "saved"}. You may confirm this accurately.`
      : `CRITICAL MEMORY WRITE FAILURE: Persistent storage write FAILED (${resolvedOptions.memoryWriteStatus.error || "storage unavailable"}). You MUST inform the user that saving failed. NEVER claim "I've locked that into my memory", "I'll remember that", or "Saved successfully".`
    : "";

  const retrievalErrorBlock = resolvedOptions.memoryRetrievalError
    ? `CRITICAL MEMORY RETRIEVAL NOTICE: Local memory storage could not be read (${resolvedOptions.memoryRetrievalError}). Do NOT claim that no personal memories exist; explain honestly that memory storage is currently unavailable.`
    : "";

  const guidance = [
    "Response preferences (follow only when relevant to the user's request):",
    styleInstruction,
    settings.enabled ? tones[settings.tone] : "",
    settings.enabled ? lengths[settings.length] : "",
    settings.enabled ? formats[settings.format] : "",
    settings.enabled ? examples[settings.examples] : "",
    settings.enabled ? clarification[settings.clarifying] : "",
    settings.enabled ? technicality[settings.technicality] : "",
    settings.enabled && settings.instructions.trim() ? `Additional preferences: ${settings.instructions.trim()}` : "",
    settings.enabled && settings.avoid.trim() ? `Avoid where practical: ${settings.avoid.trim()}` : "",
    identityBlock,
    projectBlock,
    memoryBlock,
    writeVerificationBlock,
    retrievalErrorBlock,
    knowledgeBlock,
    pastExcerptsBlock,
    "Do not mention internal preference blocks unless asked about them.",
  ].filter(Boolean).join("\n\n");

  return messages.map((message, index) => index === lastUser
    ? { ...message, content: `${message.content}\n\n[Personal response preferences & Knowledge context]\n${guidance}` }
    : message);
}

