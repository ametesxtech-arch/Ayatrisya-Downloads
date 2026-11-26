// Centralized Four-Stage Chat Provider Orchestrator for Ayatrisya AI
// Priority Sequence:
// 1. AYATRISYA OWN AI MODEL — PRIMARY
// 2. HUGGING FACE — FALLBACK 1
// 3. GOOGLE GEMINI — FALLBACK 2
// 4. CLOUDFLARE WORKERS AI — FINAL FALLBACK
//
// Copyright (c) AMETESX. All rights reserved.

import type { Request, Response } from "express";
import crypto from "node:crypto";
import { AyatrisyaChatModel } from "./ayatrisya-provider";
import { HfChatProvider } from "./hf-provider";
import { GeminiChatProvider } from "./gemini-provider";
import { CloudflareChatProvider } from "./cloudflare-provider";
import { formatSourcesSection, formatVisualGalleryBlock } from "../web-search";
import { orchestrator, type OrchestratedContext } from "../orchestrator/orchestrator";
import type {
  ChatGenerationRequest,
  ChatGenerationResult,
  ChatProviderName,
  ChatRequestTelemetry,
  DiagnosticPreference,
  ProviderAttemptRecord,
} from "./types";

export const RECENT_CHAT_TELEMETRY: ChatRequestTelemetry[] = [];

export function getRecentChatTelemetry(limit = 50): ChatRequestTelemetry[] {
  return RECENT_CHAT_TELEMETRY.slice(-limit).reverse();
}

export class ChatProviderOrchestrator {
  private ayatrisyaModel: AyatrisyaChatModel;
  private hfProvider: HfChatProvider;
  private geminiProvider: GeminiChatProvider;
  private cfProvider: CloudflareChatProvider;

  constructor() {
    this.ayatrisyaModel = new AyatrisyaChatModel();
    this.hfProvider = new HfChatProvider();
    this.geminiProvider = new GeminiChatProvider();
    this.cfProvider = new CloudflareChatProvider();
  }

  /**
   * Sanitizes strings to prevent credential or token exposure in telemetry logs.
   */
  private sanitizeError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    return raw
      .replace(/(?:Bearer\s+|key=|token=)[A-Za-z0-9_\-.~]+/gi, "[REDACTED]")
      .replace(/AIza[0-9A-Za-z-_]{35}/g, "[REDACTED_API_KEY]")
      .replace(/AQ\.[0-9A-Za-z-_]+/g, "[REDACTED_KEY]")
      .replace(/cfut_[0-9A-Za-z-_]+/g, "[REDACTED_TOKEN]")
      .replace(/hf_[0-9A-Za-z-_]+/g, "[REDACTED_HF_TOKEN]")
      .slice(0, 250);
  }

  private isRecoverableFallbackError(err: any, statusCode: number): boolean {
    if (err?.partialText) return false; // Never silently switch providers mid-stream
    if (err?.name === "AbortError") return false;
    if (statusCode === 400) return false;
    const msg = String(err?.message || err || "");
    if (/invalid.*request|content.*policy|safety.*refusal|abort/i.test(msg)) {
      return false;
    }
    // Upstream provider 401/403/429/5xx/network errors must retry & fall back to healthy providers
    return true;
  }

  /**
   * Executes the chat request following the strict 4-stage sequential fallback policy.
   */
  async generateChat(
    request: ChatGenerationRequest,
    augmentedSystemPrompt?: string,
    onToken?: (token: string) => void,
  ): Promise<ChatGenerationResult> {
    const startTime = Date.now();
    const requestId = `req_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const attempts: ProviderAttemptRecord[] = [];
    const attemptOrder: ChatProviderName[] = [];
    const diag = request.diagnosticProvider;

    // Define the sequence of stages
    const stages: Array<{
      stage: 1 | 2 | 3 | 4;
      providerName: ChatProviderName;
      diagnosticKey: DiagnosticPreference;
      isConfigured: () => boolean;
      defaultModel: string;
      execute: (streamHandler?: { onToken: (t: string) => void }) => Promise<{ text: string; model: string; statusCode: number }>;
    }> = [
      {
        stage: 1,
        providerName: "ayatrisya-own-model",
        diagnosticKey: "ayatrisya-only",
        isConfigured: () => this.ayatrisyaModel.isConfigured(),
        defaultModel: AyatrisyaChatModel.DEFAULT_MODEL_ID,
        execute: (handler) => this.ayatrisyaModel.generate(request, augmentedSystemPrompt, handler),
      },
      {
        stage: 2,
        providerName: "huggingface",
        diagnosticKey: "huggingface-only",
        isConfigured: () => this.hfProvider.isConfigured(),
        defaultModel: HfChatProvider.DEFAULT_MODEL_ID,
        execute: (handler) => this.hfProvider.generate(request, augmentedSystemPrompt, handler),
      },
      {
        stage: 3,
        providerName: "gemini",
        diagnosticKey: "gemini-only",
        isConfigured: () => this.geminiProvider.isConfigured(),
        defaultModel: GeminiChatProvider.CANDIDATE_MODELS[0],
        execute: (handler) => this.geminiProvider.generate(request, augmentedSystemPrompt, handler),
      },
      {
        stage: 4,
        providerName: "cloudflare",
        diagnosticKey: "cloudflare-only",
        isConfigured: () => this.cfProvider.isConfigured(),
        defaultModel: CloudflareChatProvider.MODEL_ID,
        execute: (handler) => this.cfProvider.generate(request, augmentedSystemPrompt, handler),
      },
    ];

    let fallbackTrigger: string | undefined;

    const allowFallback = request.allowFallback !== false;

    for (const stageDef of stages) {
      // Diagnostic mode check: skip if client explicitly isolated a different provider
      if (diag && diag !== stageDef.diagnosticKey) {
        continue;
      }

      // When user disables fallback, block emergency fallback stages (Gemini Stage 3, Cloudflare Stage 4)
      if (!diag && !allowFallback && stageDef.stage >= 3) {
        break;
      }

      attemptOrder.push(stageDef.providerName);
      const stageStart = Date.now();

      if (!stageDef.isConfigured()) {
        const failureReason = `${stageDef.providerName} credentials or endpoint not configured.`;
        attempts.push({
          stage: stageDef.stage,
          provider: stageDef.providerName,
          model: stageDef.defaultModel,
          status: "skipped",
          failureReason,
          latencyMs: Date.now() - stageStart,
        });

        if (diag === stageDef.diagnosticKey) {
          // If in diagnostic mode for this specific provider, fail immediately without fallback
          const totalLatency = Date.now() - startTime;
          const telemetry: ChatRequestTelemetry = {
            requestId,
            requestedModel: request.model,
            primaryProvider: "ayatrisya-own-model",
            actualProvider: "none",
            actualModel: stageDef.defaultModel,
            attemptOrder,
            attempts,
            fallbackUsed: false,
            latencyMs: totalLatency,
            outcome: "all_failed",
            diagnosticMode: diag,
          };
          throw Object.assign(new Error(`[Diagnostic Mode] ${failureReason}`), {
            statusCode: 503,
            telemetry,
          });
        }

        if (!fallbackTrigger) {
          fallbackTrigger = `Stage ${stageDef.stage} (${stageDef.providerName}) skipped: ${failureReason}`;
        }
        continue;
      }

      let attemptResult: { text: string; model: string; statusCode: number } | null = null;
      let lastStageErr: any = null;
      let retryCount = 0;
      let ttftMs: number | undefined;
      const wrappedOnToken = onToken
        ? (tok: string) => {
            if (ttftMs === undefined) ttftMs = Date.now() - startTime;
            onToken(tok);
          }
        : undefined;

      for (let attemptIdx = 0; attemptIdx < 2; attemptIdx++) {
        try {
          attemptResult = await stageDef.execute(
            wrappedOnToken ? { onToken: wrappedOnToken } : undefined,
          );
          break;
        } catch (err: any) {
          lastStageErr = err;
          const statusCode = err?.statusCode || (err?.status ? Number(err.status) : 503);
          if (attemptIdx === 0 && !diag && this.isRecoverableFallbackError(err, statusCode)) {
            retryCount++;
            await new Promise((r) => setTimeout(r, 150));
            continue;
          }
          break;
        }
      }

      if (attemptResult) {
        const result = attemptResult;
        const stageDuration = Date.now() - stageStart;
        attempts.push({
          stage: stageDef.stage,
          provider: stageDef.providerName,
          model: result.model,
          status: "success",
          statusCode: result.statusCode,
          latencyMs: stageDuration,
        });

        const totalLatency = Date.now() - startTime;
        const fallbackUsed = stageDef.stage > 1;

        const telemetry: ChatRequestTelemetry = {
          requestId,
          requestedModel: request.model,
          primaryProvider: "ayatrisya-own-model",
          actualProvider: stageDef.providerName,
          actualModel: result.model,
          attemptOrder,
          attempts,
          fallbackUsed,
          fallbackTrigger: fallbackUsed ? fallbackTrigger : undefined,
          latencyMs: totalLatency,
          ttftMs,
          retryCount,
          outcome: "success",
          diagnosticMode: diag,
        };
        RECENT_CHAT_TELEMETRY.push(telemetry);
        if (RECENT_CHAT_TELEMETRY.length > 100) RECENT_CHAT_TELEMETRY.shift();

        return {
          text: result.text,
          provider: stageDef.providerName,
          model: result.model,
          publicModelLabel: request.model === "v2-best" ? "Ayatrisya V2 Best" : "Ayatrisya V1 Fast",
          stage: stageDef.stage,
          fallbackUsed,
          fallbackTrigger: fallbackUsed ? fallbackTrigger : undefined,
          latencyMs: totalLatency,
          telemetry,
        };
      }

      {
        const err = lastStageErr;
        const stageDuration = Date.now() - stageStart;
        const sanitizedErr = this.sanitizeError(err);
        const statusCode = err?.statusCode || (err?.status ? Number(err.status) : 503);

        attempts.push({
          stage: stageDef.stage,
          provider: stageDef.providerName,
          model: stageDef.defaultModel,
          status: "failed",
          statusCode,
          failureReason: sanitizedErr,
          latencyMs: stageDuration,
        });

        fallbackTrigger = `Stage ${stageDef.stage} (${stageDef.providerName}) failed: ${sanitizedErr}`;

        if (!this.isRecoverableFallbackError(err, statusCode)) {
          const totalLatency = Date.now() - startTime;
          const telemetry: ChatRequestTelemetry = {
            requestId,
            requestedModel: request.model,
            primaryProvider: "ayatrisya-own-model",
            actualProvider: "none",
            actualModel: stageDef.defaultModel,
            attemptOrder,
            attempts,
            fallbackUsed: false,
            fallbackTrigger,
            latencyMs: totalLatency,
            retryCount,
            outcome: "all_failed",
            diagnosticMode: diag,
          };
          RECENT_CHAT_TELEMETRY.push(telemetry);
          if (RECENT_CHAT_TELEMETRY.length > 100) RECENT_CHAT_TELEMETRY.shift();
          throw Object.assign(new Error(sanitizedErr), {
            statusCode,
            partialText: err?.partialText,
            telemetry,
          });
        }

        if (diag === stageDef.diagnosticKey) {
          const totalLatency = Date.now() - startTime;
          const telemetry: ChatRequestTelemetry = {
            requestId,
            requestedModel: request.model,
            primaryProvider: "ayatrisya-own-model",
            actualProvider: "none",
            actualModel: stageDef.defaultModel,
            attemptOrder,
            attempts,
            fallbackUsed: false,
            latencyMs: totalLatency,
            outcome: "all_failed",
            diagnosticMode: diag,
          };
          throw Object.assign(new Error(`[Diagnostic Mode] ${sanitizedErr}`), {
            statusCode,
            telemetry,
          });
        }
      }
    }

    // All available stages exhausted
    const totalLatency = Date.now() - startTime;
    const telemetry: ChatRequestTelemetry = {
      requestId,
      requestedModel: request.model,
      primaryProvider: "ayatrisya-own-model",
      actualProvider: "none",
      actualModel: "none",
      attemptOrder,
      attempts,
      fallbackUsed: true,
      fallbackTrigger: fallbackTrigger || "All stages failed or were unconfigured.",
      latencyMs: totalLatency,
      outcome: "all_failed",
      diagnosticMode: diag,
    };

    throw Object.assign(
      new Error(
        "All Ayatrisya chat model providers failed. Priority sequence: Own Model (1) -> Hugging Face (2) -> Gemini (3) -> Cloudflare (4).",
      ),
      { statusCode: 503, telemetry },
    );
  }

  /**
   * Complete HTTP Request Handler for Express `/api/model/chat`.
   */
  async handleExpressChat(
    req: Request,
    res: Response,
    parsedChatData: any,
    precomputedContext?: OrchestratedContext,
  ): Promise<void> {
    const diagnosticHeader = req.get("x-diagnostic-provider")?.trim().toLowerCase() as DiagnosticPreference | undefined;
    const allowedDiagnostics: DiagnosticPreference[] = [
      "ayatrisya-only",
      "huggingface-only",
      "gemini-only",
      "cloudflare-only",
    ];
    const diagnosticProvider = allowedDiagnostics.includes(diagnosticHeader as any)
      ? diagnosticHeader
      : (req.body?.diagnosticProvider && allowedDiagnostics.includes(req.body.diagnosticProvider)
        ? req.body.diagnosticProvider
        : undefined);

    const isStreamingRequested = Boolean(parsedChatData.stream);
    const acceptHeader = req.get("accept") ?? "";
    const isNdjson = acceptHeader.includes("ndjson");

    if (!isStreamingRequested) {
      const activityHistory: Array<{ state: string; detail: string; timestamp: number; sourceCount?: number; fileCount?: number }> = [];
      const orchestratedContext = precomputedContext || (await orchestrator.prepareContext({
        messages: parsedChatData.messages,
        model: parsedChatData.model,
        mode: parsedChatData.mode,
        stream: parsedChatData.stream,
        conversationId: (req.body as any)?.conversationId,
        attachments: parsedChatData.attachments,
        personalization: (req.body as any)?.personalization,
        onActivity: (ev) => activityHistory.push(ev),
      }));
      try {
        const result = await this.generateChat(
          {
            ...parsedChatData,
            diagnosticProvider,
          },
          orchestratedContext.augmentedSystemPrompt,
        );

        let responseText = result.text;
        if (orchestratedContext.imageSearchResults?.length > 0 && !responseText.includes("```visual-gallery")) {
          responseText += formatVisualGalleryBlock(orchestratedContext.imageSearchResults);
        }
        if (orchestratedContext.webSearchResults.length > 0) {
          const hasSources = /###\s*(🌐\s*)?(sources|references)/i.test(responseText) ||
            orchestratedContext.webSearchResults.some((s) => responseText.includes(s.link));
          if (!hasSources) {
            responseText += formatSourcesSection(orchestratedContext.webSearchResults);
          }
        }

        const conversationId = (req.body as any)?.conversationId || `conv_${Date.now()}`;
        const messageId = `msg_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
        const universal = orchestrator.finalizeResponse({
          rawOutput: responseText,
          conversationId,
          messageId,
          classification: orchestratedContext.classification,
          webSearchResults: orchestratedContext.webSearchResults,
        });

        res.status(200).set({
          "Cache-Control": "no-store",
          "Content-Type": "application/json",
          "x-request-id": result.telemetry.requestId,
          "x-provider-id": result.provider,
          "x-actual-model": result.model,
          "x-primary-provider": "ayatrisya-own-model",
          "x-attempt-order": result.telemetry.attemptOrder.join(","),
          "x-fallback-used": String(result.fallbackUsed),
          "x-fallback-trigger": result.fallbackTrigger || "none",
          "x-latency-ms": String(result.latencyMs),
          "x-model-source": result.provider,
          "x-conversation-intent": orchestratedContext.classification.intent,
        }).json({
          text: responseText,
          provider: result.provider,
          model: result.model,
          stage: result.stage,
          fallbackUsed: result.fallbackUsed,
          universalResponse: universal,
          intent: orchestratedContext.classification.intent,
          providerTelemetry: result.telemetry,
        });
      } catch (err: any) {
        const statusCode = err?.statusCode || 503;
        res.status(statusCode).set({
          "Cache-Control": "no-store",
          "Content-Type": "application/json",
          ...(err?.telemetry ? {
            "x-request-id": err.telemetry.requestId,
            "x-primary-provider": "ayatrisya-own-model",
            "x-attempt-order": err.telemetry.attemptOrder.join(","),
            "x-fallback-used": "true",
          } : {}),
        }).json({
          error: err?.message || "All Ayatrisya chat model providers failed.",
          providerTelemetry: err?.telemetry,
        });
      }
      return;
    }

    // -------------------------------------------------------------
    // Streaming Execution with Real Activity & Telemetry
    // -------------------------------------------------------------
    let headersSent = false;
    let clientClosed = false;
    const contentType = isNdjson ? "application/x-ndjson" : "text/event-stream";

    const onDisconnect = () => {
      clientClosed = true;
    };
    req.once("aborted", onDisconnect);
    res.once("close", onDisconnect);

    const ensureStreamHeaders = () => {
      if (clientClosed || headersSent || res.headersSent) return;
      headersSent = true;
      res.status(200).set({
        "Content-Type": contentType,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "x-model-source": "ayatrisya-orchestrator",
      });
    };

    const writeStreamChunk = (payload: Record<string, unknown>) => {
      if (clientClosed || res.destroyed || res.writableEnded) return;
      try {
        ensureStreamHeaders();
        if (isNdjson) {
          res.write(`${JSON.stringify(payload)}\n`);
        } else {
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        }
      } catch {
        clientClosed = true;
      }
    };

    try {
      ensureStreamHeaders();

      const orchestratedContext = precomputedContext || (await orchestrator.prepareContext({
        messages: parsedChatData.messages,
        model: parsedChatData.model,
        mode: parsedChatData.mode,
        stream: parsedChatData.stream,
        conversationId: (req.body as any)?.conversationId,
        attachments: parsedChatData.attachments,
        personalization: (req.body as any)?.personalization,
        onActivity: (ev) => writeStreamChunk({ activity: ev }),
      }));

      writeStreamChunk({
        activity: {
          state: "thinking",
          detail: "Reasoning started",
          timestamp: Date.now(),
        },
      });

      let firstTokenEmitted = false;
      const result = await this.generateChat(
        {
          ...parsedChatData,
          diagnosticProvider,
        },
        orchestratedContext.augmentedSystemPrompt,
        (token) => {
          if (!firstTokenEmitted) {
            firstTokenEmitted = true;
            writeStreamChunk({
              activity: {
                state: "generating",
                detail: "Writing response",
                timestamp: Date.now(),
              },
            });
          }
          writeStreamChunk({ token });
        },
      );

      // Append real retrieved reference images gallery & web search sources to stream if available
      if (orchestratedContext.imageSearchResults?.length > 0) {
        const galleryBlock = formatVisualGalleryBlock(orchestratedContext.imageSearchResults);
        writeStreamChunk({ token: galleryBlock });
      }
      if (orchestratedContext.webSearchResults.length > 0) {
        const sourcesBlock = formatSourcesSection(orchestratedContext.webSearchResults);
        writeStreamChunk({ token: sourcesBlock });
      }

      writeStreamChunk({
        providerMeta: {
          provider: result.provider,
          model: result.model,
          fallbackUsed: result.fallbackUsed,
          fallbackReason: result.fallbackTrigger,
        },
        activity: {
          state: "completed",
          detail: "Response generated",
          timestamp: Date.now(),
        },
        done: true,
      });

      res.end();
    } catch (err: any) {
      if (!res.headersSent && !headersSent) {
        const statusCode = err?.statusCode || 503;
        res.status(statusCode).json({
          error: err?.message || "All Ayatrisya chat model providers failed.",
          providerTelemetry: err?.telemetry,
        });
      } else if (!res.destroyed && !res.writableEnded) {
        writeStreamChunk({
          error: err?.message || "Generation failed.",
          activity: {
            state: "failed",
            detail: err?.message || "Generation failed",
            timestamp: Date.now(),
          },
        });
        res.end();
      }
    }
  }

  /**
   * Health and capability status audit across all 4 stages.
   */
  async getCapabilities(): Promise<{
    models: Array<{
      id: "v1-fast" | "v2-best";
      available: boolean;
      activeProvider: ChatProviderName | "none";
      activeModel: string;
      reason: string;
      streaming: boolean;
      attachments: boolean;
      modalities: string[];
      hierarchy: Array<{ stage: number; provider: ChatProviderName; configured: boolean }>;
    }>;
  }> {
    const s1Configured = this.ayatrisyaModel.isConfigured();
    const s2Configured = this.hfProvider.isConfigured();
    const s3Configured = this.geminiProvider.isConfigured();
    const s4Configured = this.cfProvider.isConfigured();

    const hierarchy = [
      { stage: 1, provider: "ayatrisya-own-model" as ChatProviderName, configured: s1Configured },
      { stage: 2, provider: "huggingface" as ChatProviderName, configured: s2Configured },
      { stage: 3, provider: "gemini" as ChatProviderName, configured: s3Configured },
      { stage: 4, provider: "cloudflare" as ChatProviderName, configured: s4Configured },
    ];

    let activeProvider: ChatProviderName | "none" = "none";
    let activeModel = "none";
    let available = false;
    let reason = "All 4 chat model provider stages unconfigured.";

    if (s1Configured) {
      activeProvider = "ayatrisya-own-model";
      activeModel = AyatrisyaChatModel.DEFAULT_MODEL_ID;
      available = true;
      reason = "Primary Ayatrisya proprietary AI model configured.";
    } else if (s2Configured) {
      activeProvider = "huggingface";
      activeModel = HfChatProvider.DEFAULT_MODEL_ID;
      available = true;
      reason = "Hugging Face fallback tier 1 configured.";
    } else if (s3Configured) {
      activeProvider = "gemini";
      activeModel = GeminiChatProvider.CANDIDATE_MODELS[0];
      available = true;
      reason = "Google Gemini fallback tier 2 configured.";
    } else if (s4Configured) {
      activeProvider = "cloudflare";
      activeModel = CloudflareChatProvider.MODEL_ID;
      available = true;
      reason = "Cloudflare Workers AI final fallback tier 3 configured.";
    }

    return {
      models: [
        {
          id: "v1-fast",
          available,
          activeProvider,
          activeModel,
          reason,
          streaming: true,
          attachments: true,
          modalities: ["chat"],
          hierarchy,
        },
        {
          id: "v2-best",
          available,
          activeProvider,
          activeModel,
          reason,
          streaming: true,
          attachments: true,
          modalities: ["chat"],
          hierarchy,
        },
      ],
    };
  }
}

export const chatOrchestrator = new ChatProviderOrchestrator();
