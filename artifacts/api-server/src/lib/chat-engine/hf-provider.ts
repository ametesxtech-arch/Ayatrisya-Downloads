// Hugging Face AI Chat Model Provider (Stage 2 - FALLBACK 1)
// Priority Sequence:
// 1. Dedicated Space (Gradio / FastAPI mounted `/chat` or SSE `predict`)
// 2. Serverless HF Inference Router (`Qwen/Qwen2.5-Coder-1.5B-Instruct`)
//
// Copyright (c) AMETESX. All rights reserved.

import {
  callHfDirectRestApi,
  callHfGradioApi,
  isHuggingFaceSpaceUrl,
  normalizeHfSpaceBaseUrl,
} from "../hf-space-client";
import type { ChatGenerationRequest, StreamChunkHandler } from "./types";

export class HfChatProvider {
  static readonly DEFAULT_MODEL_ID = "Qwen/Qwen2.5-Coder-1.5B-Instruct";
  static readonly FALLBACK_MODEL_ID = "Qwen/Qwen2.5-0.5B-Instruct";
  static readonly V2_MODEL_ID = process.env.HF_V2_MODEL_ID?.trim() || "Qwen/Qwen2.5-72B-Instruct";
  static readonly V2_FALLBACK_MODEL_ID = "Qwen/Qwen2.5-Coder-32B-Instruct";
  private timeoutMs: number;

  constructor(timeoutMs = 90_000) {
    this.timeoutMs = timeoutMs;
  }

  getCandidateModels(requestedModel?: "v1-fast" | "v2-best"): string[] {
    if (requestedModel === "v2-best") {
      return [HfChatProvider.V2_MODEL_ID, HfChatProvider.V2_FALLBACK_MODEL_ID, HfChatProvider.DEFAULT_MODEL_ID];
    }
    return [HfChatProvider.DEFAULT_MODEL_ID, HfChatProvider.FALLBACK_MODEL_ID];
  }

  getSpaceUrl(): string | null {
    const raw =
      process.env.HF_SPACE_URL?.trim() ||
      process.env.AYATRISYA_HF_SPACE_URL?.trim() ||
      (isHuggingFaceSpaceUrl(process.env.AYATRISYA_MODEL_ENDPOINT?.trim() || "")
        ? process.env.AYATRISYA_MODEL_ENDPOINT?.trim()
        : null);

    if (!raw) return null;
    return normalizeHfSpaceBaseUrl(raw);
  }

  getToken(): string | null {
    return (
      process.env.HF_READ_TOKEN?.trim() ||
      process.env.HF_TOKEN?.trim() ||
      (isHuggingFaceSpaceUrl(process.env.AYATRISYA_MODEL_ENDPOINT?.trim() || "")
        ? process.env.AYATRISYA_MODEL_API_KEY?.trim()
        : null) ||
      null
    );
  }

  isConfigured(): boolean {
    return Boolean(this.getSpaceUrl() || this.getToken());
  }

  async checkHealth(): Promise<{ operational: boolean; model?: string; status: number; reason?: string }> {
    const spaceUrl = this.getSpaceUrl();
    const token = this.getToken();

    if (!spaceUrl && !token) {
      return {
        operational: false,
        status: 503,
        reason: "Neither HF_SPACE_URL nor HF_TOKEN is configured.",
      };
    }

    if (spaceUrl) {
      try {
        const direct = await callHfDirectRestApi<any>(
          { spaceUrl, readToken: token || undefined, timeoutMs: 15_000 },
          "/health",
          "GET",
        );
        if (direct.ok) {
          return { operational: true, model: HfChatProvider.DEFAULT_MODEL_ID, status: direct.status || 200 };
        }
        return {
          operational: false,
          status: direct.status || 503,
          reason: `HF Space health check returned HTTP ${direct.status}`,
        };
      } catch (err: any) {
        return {
          operational: false,
          status: 503,
          reason: `HF Space health unreachable: ${err?.message || String(err)}`,
        };
      }
    }

    return { operational: true, model: HfChatProvider.DEFAULT_MODEL_ID, status: 200 };
  }

  async generate(
    request: ChatGenerationRequest,
    augmentedSystemPrompt?: string,
    streamHandler?: StreamChunkHandler,
  ): Promise<{ text: string; model: string; statusCode: number }> {
    const spaceUrl = this.getSpaceUrl();
    const token = this.getToken();

    if (!spaceUrl && !token) {
      throw Object.assign(new Error("Hugging Face provider is not configured (missing space URL and token)."), {
        statusCode: 503,
      });
    }

    const messages = [...request.messages];
    if (augmentedSystemPrompt && messages.length > 0) {
      const first = messages[0];
      messages[0] = {
        ...first,
        content: `[System Directives & Memory Context:\n${augmentedSystemPrompt}]\n\n${first.content}`,
      };
    }

    // -------------------------------------------------------------
    // Path A: Dedicated Hugging Face Space (Gradio / FastAPI)
    // -------------------------------------------------------------
    if (spaceUrl) {
      const hfConfig = {
        spaceUrl,
        readToken: token || undefined,
        timeoutMs: this.timeoutMs,
      };

      const payload = {
        messages,
        model: request.model,
        mode: request.mode,
        stream: Boolean(streamHandler && request.stream),
      };

      // 1. Direct REST /chat
      const direct = await callHfDirectRestApi<{ text?: string; error?: string }>(
        hfConfig,
        "/chat",
        "POST",
        payload,
      );

      let responseText = "";
      let statusCode = 200;

      if (direct.ok && direct.data?.text) {
        responseText = direct.data.text;
        statusCode = direct.status || 200;
      } else {
        // 2. Gradio SSE (/gradio_api/call/predict)
        try {
          const serialized = JSON.stringify(payload);
          const gradioRes = (await callHfGradioApi(hfConfig, "predict", [serialized])) as {
            text?: string;
            error?: string;
          };
          if (gradioRes?.text) {
            responseText = gradioRes.text;
            statusCode = 200;
          }
        } catch {}
      }

      if (responseText) {
        if (streamHandler && request.stream) {
          const tokens = responseText.split(/(?<=\s+)/);
          for (const tok of tokens) {
            streamHandler.onToken(tok);
          }
        }

        return {
          text: responseText,
          model: this.getCandidateModels(request.model)[0],
          statusCode,
        };
      }

      // If HF Space failed/404 and no serverless token is available, fail cleanly
      if (!token) {
        throw Object.assign(
          new Error(direct.error || "Hugging Face Space returned invalid response payload."),
          { statusCode: direct.status || 502 },
        );
      }
      // Otherwise fall through to Path B (HF Serverless Inference Router)
    }

    // -------------------------------------------------------------
    // Path B: Hugging Face Serverless Inference Router
    // -------------------------------------------------------------
    const modelsToTry = this.getCandidateModels(request.model);
    let lastError = "";
    let lastStatus = 503;

    for (const modelId of modelsToTry) {
      try {
        const endpoint = `https://router.huggingface.co/hf-inference/models/${modelId}/v1/chat/completions`;
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            model: modelId,
            messages: messages.map((m) => ({ role: m.role, content: m.content })),
            max_tokens: 2048,
            temperature: request.mode === "Savage" ? 0.9 : request.mode === "Joke" ? 0.85 : 0.7,
            stream: Boolean(streamHandler && request.stream),
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (!res.ok) {
          const errBody = await res.text().catch(() => "");
          lastStatus = res.status;
          lastError = `HF Router HTTP ${res.status}: ${errBody.slice(0, 200)}`;
          if (res.status === 401 || res.status === 403) break;
          continue;
        }

        if (streamHandler && request.stream && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let fullText = "";
          let buffer = "";

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("data:")) continue;
              const jsonStr = trimmed.slice(5).trim();
              if (jsonStr === "[DONE]") break;
              try {
                const parsed = JSON.parse(jsonStr);
                const delta = parsed.choices?.[0]?.delta?.content;
                if (delta) {
                  fullText += delta;
                  streamHandler.onToken(delta);
                }
              } catch {}
            }
          }

          return { text: fullText, model: modelId, statusCode: res.status };
        }

        const data = await res.json() as any;
        const text = data?.choices?.[0]?.message?.content || "";
        return { text, model: modelId, statusCode: res.status };
      } catch (err: any) {
        lastError = err?.message || String(err);
      }
    }

    throw Object.assign(new Error(`Hugging Face inference failed: ${lastError}`), {
      statusCode: lastStatus,
    });
  }
}
