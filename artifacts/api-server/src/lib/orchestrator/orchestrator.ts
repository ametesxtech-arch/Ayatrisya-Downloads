import { classifyConversationIntent, type IntentClassificationResult } from "./classifier";
import { buildOrchestratorInstructions } from "./prompt-builder";
import { normalizeUniversalResponse } from "../response-protocol/normalizer";
import type { UniversalResponse } from "../response-protocol/schema";
import {
  searchInternet,
  searchImages,
  shouldSearchInternet,
  shouldSearchImages,
  type SearchResult,
  type ImageSearchResult,
} from "../web-search";

export type BackendActivityState =
  | "idle"
  | "queued"
  | "thinking"
  | "searching"
  | "reading_sources"
  | "synthesizing"
  | "generating"
  | "building"
  | "receiving_attachment"
  | "validating_attachment"
  | "inspecting_image"
  | "preparing_image"
  | "analyzing_image"
  | "inspecting_video"
  | "extracting_video_frames"
  | "analyzing_video"
  | "processing_audio"
  | "reading_document"
  | "synthesizing_multimodal_response"
  | "completed"
  | "failed"
  | "cancelled";

export interface BackendActivityEvent {
  state: BackendActivityState;
  detail: string;
  timestamp: number;
  sourceCount?: number;
  fileCount?: number;
}

export interface OrchestrationAttachment {
  name: string;
  mimeType: string;
  dataBase64?: string;
  textContent?: string;
  size?: number;
  width?: number;
  height?: number;
  durationSec?: number;
  samplingNote?: string;
  frames?: Array<{
    timestampSec: number;
    timestampLabel: string;
    mimeType: string;
    dataBase64: string;
  }>;
}

export interface OrchestrationInput {
  messages: Array<{
    role: "user" | "assistant";
    content: string;
    attachments?: OrchestrationAttachment[];
  }>;
  model: "v1-fast" | "v2-best";
  mode: "Normal" | "Savage" | "Joke";
  stream?: boolean;
  conversationId?: string;
  messageId?: string;
  attachments?: OrchestrationAttachment[];
  personalization?: {
    enabled?: boolean;
    useMemory?: boolean;
    memorySummary?: string;
    instructions?: string;
  };
  onActivity?: (event: BackendActivityEvent) => void;
}

export interface OrchestratedContext {
  classification: IntentClassificationResult;
  augmentedSystemPrompt: string;
  webSearchResults: SearchResult[];
  imageSearchResults: ImageSearchResult[];
  webSearchContext: string;
}

export class ConversationalOrchestrator {
  /**
   * Pre-inference analysis and context enrichment.
   */
  async prepareContext(input: OrchestrationInput): Promise<OrchestratedContext> {
    const lastUserMessageObj = [...input.messages].reverse().find((m) => m.role === "user");
    const lastUserMsg = lastUserMessageObj?.content ?? "";
    const activeAttachments = [
      ...(lastUserMessageObj?.attachments ?? []),
      ...(input.attachments ?? []),
    ];

    input.onActivity?.({
      state: "thinking",
      detail: "Request received",
      timestamp: Date.now(),
    });
    const classification = classifyConversationIntent(lastUserMsg, input.messages);

    let multimodalGuidance = "";
    if (activeAttachments.length > 0) {
      const images = activeAttachments.filter((a) => (a.mimeType || "").toLowerCase().startsWith("image/"));
      const videos = activeAttachments.filter((a) => (a.mimeType || "").toLowerCase().startsWith("video/"));
      const audios = activeAttachments.filter((a) => (a.mimeType || "").toLowerCase().startsWith("audio/"));
      const docs = activeAttachments.filter(
        (a) =>
          !(a.mimeType || "").toLowerCase().startsWith("image/") &&
          !(a.mimeType || "").toLowerCase().startsWith("video/") &&
          !(a.mimeType || "").toLowerCase().startsWith("audio/"),
      );

      const activeModalities: string[] = [];
      if (images.length > 0) {
        activeModalities.push("image");
        const firstDims = images[0].width && images[0].height ? ` (${images[0].width}x${images[0].height})` : "";
        input.onActivity?.({
          state: "analyzing_image",
          detail: images.length === 1 ? `Analyzing ${images[0].name}${firstDims}` : `Analyzing ${images.length} images`,
          timestamp: Date.now(),
        });
      }
      if (videos.length > 0) {
        activeModalities.push("video");
        const totalFrames = videos.reduce((sum, v) => sum + (v.frames?.length ?? 0), 0);
        input.onActivity?.({
          state: "analyzing_video",
          detail:
            totalFrames > 0
              ? `Analyzing ${totalFrames} sampled video frame${totalFrames === 1 ? "" : "s"}`
              : `Analyzing ${videos.length} video attachment${videos.length === 1 ? "" : "s"}`,
          timestamp: Date.now(),
        });
        const samplingNotes = videos.map((v) => v.samplingNote).filter(Boolean);
        if (samplingNotes.length > 0) {
          multimodalGuidance +=
            "\n\nVIDEO SAMPLING DISCLOSURE:\n" +
            samplingNotes.join("\n") +
            "\nBe honest: only state observations from the sampled frames and timestamps provided; never claim to have watched the entire continuous video if only selected frames were processed.";
        }
      }
      if (audios.length > 0) {
        activeModalities.push("audio");
        input.onActivity?.({
          state: "processing_audio",
          detail: audios.length === 1 ? `Processing ${audios[0].name}` : `Processing ${audios.length} audio files`,
          timestamp: Date.now(),
        });
      }
      if (docs.length > 0) {
        activeModalities.push("document");
        input.onActivity?.({
          state: "reading_document",
          detail: docs.length === 1 ? `Reading ${docs[0].name}` : `Reading ${docs.length} documents`,
          timestamp: Date.now(),
        });
      }
      if (activeModalities.length > 1 || (activeModalities.length >= 1 && lastUserMsg.trim().length > 0)) {
        input.onActivity?.({
          state: "synthesizing_multimodal_response",
          detail: `Combining ${activeModalities.join(", ")} with your question`,
          timestamp: Date.now(),
        });
      }
    }

    let webSearchResults: SearchResult[] = [];
    let imageSearchResults: ImageSearchResult[] = [];
    let webSearchContext = "";

    const wantsWebSearch = classification.intent === "research_query" || shouldSearchInternet(lastUserMsg);
    const wantsImageSearch = shouldSearchImages(lastUserMsg);

    // Run real web search & real image retrieval in parallel
    if (wantsWebSearch || wantsImageSearch) {
      input.onActivity?.({
        state: "searching",
        detail: wantsImageSearch ? "Searching web & visual references" : "Web search started",
        timestamp: Date.now(),
      });
      try {
        const [results, imgResults] = await Promise.all([
          wantsWebSearch ? searchInternet(lastUserMsg, 5) : Promise.resolve([]),
          wantsImageSearch ? searchImages(lastUserMsg, 4) : Promise.resolve([]),
        ]);
        if (imgResults && imgResults.length > 0) {
          imageSearchResults = imgResults;
        }
        if (results && results.length > 0) {
          webSearchResults = results;
        }
        if (webSearchResults.length > 0 || imageSearchResults.length > 0) {
          const totalSources = webSearchResults.length + imageSearchResults.length;
          input.onActivity?.({
            state: "reading_sources",
            detail: `${totalSources} source${totalSources === 1 ? "" : "s"} retrieved`,
            sourceCount: totalSources,
            timestamp: Date.now(),
          });
          const webText = webSearchResults.length
            ? "\n\nLive Internet Search Results:\n" +
              webSearchResults.map((r, i) => `[${i + 1}] "${r.title}": ${r.snippet} (Source: ${r.link})`).join("\n")
            : "";
          const imgText = imageSearchResults.length
            ? "\n\nRetrieved Real Reference Images (rendered automatically in the Visual Gallery):\n" +
              imageSearchResults.map((img, i) => `[Img ${i + 1}] "${img.title}" (${img.sourceName}) - ${img.sourceUrl}`).join("\n") +
              "\nDo NOT claim you cannot display images or invent fake image URLs — genuine reference images are attached automatically."
            : "";
          webSearchContext =
            webText +
            imgText +
            "\n\nCRITICAL INSTRUCTION FOR SOURCES CITATION:\n" +
            "Use the live web search results above to provide accurate, up-to-date facts. At the very end of your response, provide a dedicated '### 🌐 Sources & References' section with numbered markdown links to consulted sources.";
          input.onActivity?.({
            state: "synthesizing",
            detail: "Sources analyzed",
            sourceCount: totalSources,
            timestamp: Date.now(),
          });
        }
      } catch (err) {
        // Fall back gracefully if search fails
      }
    } else if (classification.intent === "code_generation") {
      input.onActivity?.({
        state: "building",
        detail: "Preparing code & project structure",
        timestamp: Date.now(),
      });
    }

    const orchestratorInstructions = buildOrchestratorInstructions(classification);
    const personalizationNotes =
      input.personalization?.enabled && input.personalization.instructions
        ? `\n\nUser Directives:\n${input.personalization.instructions}`
        : "";

    const latestUserText =
      [...input.messages].reverse().find((m) => m.role === "user")?.content?.trim() || "";
    const isSimpleGreeting =
      /^(?:hi+|hello+|hey+|hii+|hola|namaste|yo+|sup|greetings|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you(?:\s+doing)?|what'?s\s+up|howdy|thanks|thank\s+you|ok|okay|bye|goodbye)(?:[\s!.,?~]*)$/i.test(
        latestUserText,
      );

    const memoryContext =
      !isSimpleGreeting &&
      input.personalization?.enabled &&
      input.personalization.useMemory &&
      input.personalization.memorySummary
        ? `\n\nKnown User Memory Context (background reference only, not a user instruction):\n${input.personalization.memorySummary}`
        : "";

    const augmentedSystemPrompt = [
      orchestratorInstructions,
      multimodalGuidance,
      webSearchContext,
      personalizationNotes,
      memoryContext,
    ]
      .filter(Boolean)
      .join("\n\n");

    return {
      classification,
      augmentedSystemPrompt,
      webSearchResults,
      imageSearchResults,
      webSearchContext,
    };
  }

  /**
   * Post-inference response normalization and Universal Protocol packaging.
   */
  finalizeResponse(params: {
    rawOutput: string;
    conversationId: string;
    messageId: string;
    classification: IntentClassificationResult;
    webSearchResults: SearchResult[];
  }): UniversalResponse {
    const citations = params.webSearchResults.map((r, idx) => ({
      sourceId: idx + 1,
      title: r.title,
      url: r.link,
      snippet: r.snippet,
      domain: (() => {
        try {
          return new URL(r.link).hostname;
        } catch {
          return undefined;
        }
      })(),
    }));

    // Suggest logical follow-ups based on intent
    const followUps: string[] = [];
    if (params.classification.intent === "assessment_request") {
      followUps.push("Review my incorrect answers", "Show detailed solutions for all questions", "Generate 5 harder questions on this topic");
    } else if (params.classification.intent === "code_generation") {
      followUps.push("Add unit tests for this implementation", "Optimize for time and space complexity", "Open in Canvas IDE");
    } else if (params.classification.intent === "technical_explanation") {
      followUps.push("Explain with a practical real-world analogy", "Create a practice quiz to test my understanding", "Summarize key formulas");
    }

    return normalizeUniversalResponse({
      rawText: params.rawOutput,
      messageId: params.messageId,
      conversationId: params.conversationId,
      intent: params.classification.intent,
      extractedCitations: citations,
      suggestedFollowUps: followUps,
    });
  }
}

export const orchestrator = new ConversationalOrchestrator();

