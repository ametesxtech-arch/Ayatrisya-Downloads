// Ayatrisya Proprietary AI Chat Model Provider (Stage 1 - PRIMARY)
// Copyright (c) AMETESX. All rights reserved.

import { isHuggingFaceSpaceUrl } from "../hf-space-client";
import type { ChatGenerationRequest, ChatMessage, StreamChunkHandler } from "./types";

export interface AyatrisyaChatConfig {
  endpoint: string;
  apiKey: string;
  timeoutMs?: number;
}

export class AyatrisyaChatModel {
  static readonly DEFAULT_MODEL_ID = "ayatrisya-seed-planner-coder";
  private timeoutMs: number;

  constructor(timeoutMs = 60_000) {
    this.timeoutMs = timeoutMs;
  }

  getConfig(): AyatrisyaChatConfig | null {
    const rawEndpoint = process.env.AYATRISYA_MODEL_ENDPOINT?.trim();
    const apiKey = process.env.AYATRISYA_MODEL_API_KEY?.trim();

    if (!rawEndpoint || !apiKey) return null;

    // Hugging Face Space URLs are handled exclusively in Stage 2 (HF provider)
    if (isHuggingFaceSpaceUrl(rawEndpoint)) {
      return null;
    }

    try {
      const url = new URL(rawEndpoint);
      return {
        endpoint: url.toString().replace(/\/+$/, ""),
        apiKey,
        timeoutMs: this.timeoutMs,
      };
    } catch {
      return null;
    }
  }

  isConfigured(): boolean {
    return this.getConfig() !== null;
  }

  async checkHealth(): Promise<{ operational: boolean; model?: string; status: number; reason?: string }> {
    const config = this.getConfig();
    if (!config) {
      return {
        operational: false,
        status: 503,
        reason: "AYATRISYA_MODEL_ENDPOINT or AYATRISYA_MODEL_API_KEY is not configured.",
      };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      const res = await fetch(`${config.endpoint}/health`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          Accept: "application/json",
        },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.ok) {
        let modelName = AyatrisyaChatModel.DEFAULT_MODEL_ID;
        try {
          const json = await res.json() as any;
          if (json?.model) modelName = String(json.model);
        } catch {}
        return { operational: true, model: modelName, status: res.status };
      }

      return {
        operational: false,
        status: res.status,
        reason: `Primary model health endpoint returned HTTP ${res.status}`,
      };
    } catch (err: any) {
      return {
        operational: false,
        status: 503,
        reason: `Primary model health endpoint unreachable: ${err?.message || String(err)}`,
      };
    }
  }

  async generate(
    request: ChatGenerationRequest,
    augmentedSystemPrompt?: string,
    streamHandler?: StreamChunkHandler,
  ): Promise<{ text: string; model: string; statusCode: number }> {
    const config = this.getConfig();
    if (!config) {
      throw Object.assign(new Error("Primary Ayatrisya model endpoint is not configured."), {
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

    const payload = {
      messages,
      model: request.model,
      mode: request.mode,
      stream: Boolean(streamHandler && request.stream),
      attachments: request.attachments,
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.timeoutMs || 60_000);

    try {
      const res = await fetch(`${config.endpoint}/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.apiKey}`,
          Accept: payload.stream ? "text/event-stream, application/x-ndjson" : "application/json",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errorText = await res.text().catch(() => "");
        throw Object.assign(
          new Error(`Primary Ayatrisya model returned HTTP ${res.status}: ${errorText.slice(0, 200)}`),
          { statusCode: res.status },
        );
      }

      if (payload.stream && res.body && streamHandler) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let fullText = "";
        let buffer = "";

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          buffer += chunk;

          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            let token = "";
            if (trimmed.startsWith("data:")) {
              try {
                const parsed = JSON.parse(trimmed.slice(5).trim());
                token = parsed.token || parsed.text || "";
              } catch {}
            } else if (trimmed.startsWith("{")) {
              try {
                const parsed = JSON.parse(trimmed);
                token = parsed.token || parsed.text || "";
              } catch {}
            }
            if (token) {
              fullText += token;
              streamHandler.onToken(token);
            }
          }
        }

        return {
          text: fullText,
          model: AyatrisyaChatModel.DEFAULT_MODEL_ID,
          statusCode: res.status,
        };
      }

      const json = await res.json() as any;
      const text = json?.text || json?.response || json?.content || "";
      return {
        text,
        model: json?.model || AyatrisyaChatModel.DEFAULT_MODEL_ID,
        statusCode: res.status,
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
