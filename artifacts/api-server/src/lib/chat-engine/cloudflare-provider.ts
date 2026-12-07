// Cloudflare Workers AI Chat Model Provider (Stage 4 - FINAL FALLBACK)
// Copyright (c) AMETESX. All rights reserved.

import type { ChatGenerationRequest, StreamChunkHandler } from "./types";

export class CloudflareChatProvider {
  static readonly MODEL_ID = "@cf/meta/llama-3.1-8b-instruct";
  static readonly REASONING_MODEL_ID = "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b";
  private timeoutMs: number;

  constructor(timeoutMs = 45_000) {
    this.timeoutMs = timeoutMs;
  }

  getCredentials(): { accountId: string; apiToken: string } | null {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
    const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
    if (!accountId || !apiToken) return null;
    return { accountId, apiToken };
  }

  isConfigured(): boolean {
    return this.getCredentials() !== null;
  }

  async checkHealth(): Promise<{ operational: boolean; model: string; status: number; reason?: string }> {
    const creds = this.getCredentials();
    if (!creds) {
      return {
        operational: false,
        model: CloudflareChatProvider.MODEL_ID,
        status: 503,
        reason: "CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN is not configured.",
      };
    }
    return { operational: true, model: CloudflareChatProvider.MODEL_ID, status: 200 };
  }

  async generate(
    request: ChatGenerationRequest,
    augmentedSystemPrompt?: string,
    streamHandler?: StreamChunkHandler,
  ): Promise<{ text: string; model: string; statusCode: number }> {
    const creds = this.getCredentials();
    if (!creds) {
      throw Object.assign(
        new Error("Cloudflare Workers AI is not configured (missing accountId or apiToken)."),
        { statusCode: 503 },
      );
    }

    const { messages: history, mode, stream } = request;

    const toneInstruction =
      mode === "Savage"
        ? "Savage Mode: Be razor-sharp, brilliantly sarcastic, roast-level witty, but deliver excellent solutions."
        : mode === "Joke"
          ? "Joke Mode: Be humorous, playful, witty, and high-energy."
          : "Normal Mode: Be articulate, deeply helpful, clear, and direct.";

    const systemInstruction = `You are Ayatrisya AI, a premier intelligent reasoning, coding, and creative multimodal AI platform created by Ametesx.
Tone: ${toneInstruction}
${augmentedSystemPrompt || ""}

Guidelines:
1. Provide direct answers immediately without filler boilerplate ("Certainly!", "Sure!").
2. When asked to create games, scripts, or apps in Python, JavaScript, HTML, etc., write complete, working, runnable code.
3. Always wrap code in appropriate markdown fences (e.g. \`\`\`python, \`\`\`html, \`\`\`javascript).
4. For math and complexity, format with LaTeX dollar signs: $O(n)$, $O(1)$.
5. Interactive Blocks: When asked for quizzes, MCQs, comparisons, or tools, output valid \`\`\`interactive JSON or markdown components.`;

    const cfMessages = [
      { role: "system", content: systemInstruction },
      ...history.map((m) => ({
        role: m.role === "assistant" ? "assistant" : "user",
        content: m.content || " ",
      })),
    ];

    const selectedModel =
      request.model === "v2-best"
        ? CloudflareChatProvider.REASONING_MODEL_ID
        : CloudflareChatProvider.MODEL_ID;
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/ai/run/${selectedModel}`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: cfMessages,
        stream: Boolean(stream && streamHandler),
        temperature: mode === "Savage" ? 0.9 : 0.7,
        max_tokens: 4096,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw Object.assign(
        new Error(`Cloudflare Workers AI returned HTTP ${res.status}: ${errText.slice(0, 200)}`),
        { statusCode: res.status },
      );
    }

    if (stream && streamHandler && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let fullText = "";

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
            const token = parsed.response || parsed.token || "";
            if (token) {
              fullText += token;
              streamHandler.onToken(token);
            }
          } catch {}
        }
      }

      return { text: fullText, model: CloudflareChatProvider.MODEL_ID, statusCode: res.status };
    }

    const data = await res.json() as any;
    const text = data?.result?.response || data?.response || "";
    return { text, model: CloudflareChatProvider.MODEL_ID, statusCode: res.status };
  }
}
