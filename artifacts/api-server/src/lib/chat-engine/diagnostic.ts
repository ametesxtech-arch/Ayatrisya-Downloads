// Diagnostic Verification Suite for Ayatrisya Chat Model Providers
// Evaluates all 4 stages independently without cross-stage silent fallbacks.
//
// Copyright (c) AMETESX. All rights reserved.

import { AyatrisyaChatModel } from "./ayatrisya-provider";
import { HfChatProvider } from "./hf-provider";
import { GeminiChatProvider } from "./gemini-provider";
import { CloudflareChatProvider } from "./cloudflare-provider";
import type { ChatProviderName, DiagnosticPreference } from "./types";

export interface DiagnosticResult {
  provider: ChatProviderName;
  stage: 1 | 2 | 3 | 4;
  configured: boolean;
  health: {
    operational: boolean;
    status: number;
    reason?: string;
  };
  inferenceTest: {
    attempted: boolean;
    success: boolean;
    statusCode?: number;
    latencyMs: number;
    preview?: string;
    error?: string;
    model?: string;
  };
}

export class ChatDiagnosticRunner {
  private ayatrisyaModel = new AyatrisyaChatModel();
  private hfProvider = new HfChatProvider();
  private geminiProvider = new GeminiChatProvider();
  private cfProvider = new CloudflareChatProvider();

  async runSingleProviderDiagnostic(target: DiagnosticPreference): Promise<DiagnosticResult> {
    const testPrompt = "Test: Respond with 'Ayatrisya OK' in 2 words.";
    const request = {
      messages: [{ role: "user" as const, content: testPrompt }],
      model: "v1-fast" as const,
      mode: "Normal" as const,
      stream: false,
    };

    switch (target) {
      case "ayatrisya-only": {
        const configured = this.ayatrisyaModel.isConfigured();
        const health = await this.ayatrisyaModel.checkHealth();
        const start = Date.now();
        if (!configured) {
          return {
            provider: "ayatrisya-own-model",
            stage: 1,
            configured: false,
            health,
            inferenceTest: {
              attempted: false,
              success: false,
              latencyMs: 0,
              error: "Ayatrisya own model endpoint or API key not configured.",
            },
          };
        }
        try {
          const res = await this.ayatrisyaModel.generate(request);
          return {
            provider: "ayatrisya-own-model",
            stage: 1,
            configured: true,
            health,
            inferenceTest: {
              attempted: true,
              success: true,
              statusCode: res.statusCode,
              latencyMs: Date.now() - start,
              preview: res.text.slice(0, 100),
              model: res.model,
            },
          };
        } catch (err: any) {
          return {
            provider: "ayatrisya-own-model",
            stage: 1,
            configured: true,
            health,
            inferenceTest: {
              attempted: true,
              success: false,
              statusCode: err?.statusCode || 503,
              latencyMs: Date.now() - start,
              error: err?.message || String(err),
            },
          };
        }
      }

      case "huggingface-only": {
        const configured = this.hfProvider.isConfigured();
        const health = await this.hfProvider.checkHealth();
        const start = Date.now();
        if (!configured) {
          return {
            provider: "huggingface",
            stage: 2,
            configured: false,
            health,
            inferenceTest: {
              attempted: false,
              success: false,
              latencyMs: 0,
              error: "Hugging Face Space URL or token not configured.",
            },
          };
        }
        try {
          const res = await this.hfProvider.generate(request);
          return {
            provider: "huggingface",
            stage: 2,
            configured: true,
            health,
            inferenceTest: {
              attempted: true,
              success: true,
              statusCode: res.statusCode,
              latencyMs: Date.now() - start,
              preview: res.text.slice(0, 100),
              model: res.model,
            },
          };
        } catch (err: any) {
          return {
            provider: "huggingface",
            stage: 2,
            configured: true,
            health,
            inferenceTest: {
              attempted: true,
              success: false,
              statusCode: err?.statusCode || 503,
              latencyMs: Date.now() - start,
              error: err?.message || String(err),
            },
          };
        }
      }

      case "gemini-only": {
        const configured = this.geminiProvider.isConfigured();
        const health = await this.geminiProvider.checkHealth();
        const start = Date.now();
        if (!configured) {
          return {
            provider: "gemini",
            stage: 3,
            configured: false,
            health,
            inferenceTest: {
              attempted: false,
              success: false,
              latencyMs: 0,
              error: "GEMINI_API_KEY not configured.",
            },
          };
        }
        try {
          const res = await this.geminiProvider.generate(request);
          return {
            provider: "gemini",
            stage: 3,
            configured: true,
            health,
            inferenceTest: {
              attempted: true,
              success: true,
              statusCode: res.statusCode,
              latencyMs: Date.now() - start,
              preview: res.text.slice(0, 100),
              model: res.model,
            },
          };
        } catch (err: any) {
          return {
            provider: "gemini",
            stage: 3,
            configured: true,
            health,
            inferenceTest: {
              attempted: true,
              success: false,
              statusCode: err?.statusCode || 503,
              latencyMs: Date.now() - start,
              error: err?.message || String(err),
            },
          };
        }
      }

      case "cloudflare-only": {
        const configured = this.cfProvider.isConfigured();
        const health = await this.cfProvider.checkHealth();
        const start = Date.now();
        if (!configured) {
          return {
            provider: "cloudflare",
            stage: 4,
            configured: false,
            health,
            inferenceTest: {
              attempted: false,
              success: false,
              latencyMs: 0,
              error: "Cloudflare credentials not configured.",
            },
          };
        }
        try {
          const res = await this.cfProvider.generate(request);
          return {
            provider: "cloudflare",
            stage: 4,
            configured: true,
            health,
            inferenceTest: {
              attempted: true,
              success: true,
              statusCode: res.statusCode,
              latencyMs: Date.now() - start,
              preview: res.text.slice(0, 100),
              model: res.model,
            },
          };
        } catch (err: any) {
          return {
            provider: "cloudflare",
            stage: 4,
            configured: true,
            health,
            inferenceTest: {
              attempted: true,
              success: false,
              statusCode: err?.statusCode || 503,
              latencyMs: Date.now() - start,
              error: err?.message || String(err),
            },
          };
        }
      }
    }
  }

  async runFullDiagnostic(): Promise<DiagnosticResult[]> {
    const preferences: DiagnosticPreference[] = [
      "ayatrisya-only",
      "huggingface-only",
      "gemini-only",
      "cloudflare-only",
    ];
    const results: DiagnosticResult[] = [];
    for (const pref of preferences) {
      results.push(await this.runSingleProviderDiagnostic(pref));
    }
    return results;
  }
}

export const diagnosticRunner = new ChatDiagnosticRunner();
