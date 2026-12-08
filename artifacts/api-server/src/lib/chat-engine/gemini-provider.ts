// Google Gemini Chat Model Provider (Stage 3 - FALLBACK 2)
// Copyright (c) AMETESX. All rights reserved.

import type { ChatGenerationRequest, StreamChunkHandler } from "./types";

export class GeminiChatProvider {
  static readonly CANDIDATE_MODELS = [
    "gemini-flash-lite-latest",
    "gemini-2.5-flash",
    "gemini-flash-latest",
  ];
  static readonly REASONING_MODELS = [
    "gemini-2.5-flash",
    "gemini-flash-latest",
    "gemini-flash-lite-latest",
  ];

  private timeoutMs: number;

  constructor(timeoutMs = 45_000) {
    this.timeoutMs = timeoutMs;
  }

  getApiKey(): string | null {
    return (
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.GOOGLE_API_KEY?.trim() ||
      null
    );
  }

  isConfigured(): boolean {
    return this.getApiKey() !== null;
  }

  async checkHealth(): Promise<{ operational: boolean; model?: string; status: number; reason?: string }> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return {
        operational: false,
        status: 503,
        reason: "GEMINI_API_KEY is not configured.",
      };
    }

    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`;
      const res = await fetch(endpoint, {
        method: "GET",
        signal: AbortSignal.timeout(10_000),
      });

      if (res.ok) {
        return { operational: true, model: GeminiChatProvider.CANDIDATE_MODELS[0], status: res.status };
      }

      return {
        operational: false,
        status: res.status,
        reason: `Gemini API check returned HTTP ${res.status}`,
      };
    } catch (err: any) {
      return {
        operational: false,
        status: 503,
        reason: `Gemini API unreachable: ${err?.message || String(err)}`,
      };
    }
  }

  async generate(
    request: ChatGenerationRequest,
    augmentedSystemPrompt?: string,
    streamHandler?: StreamChunkHandler,
  ): Promise<{ text: string; model: string; statusCode: number }> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw Object.assign(new Error("GEMINI_API_KEY is not configured on the server."), {
        statusCode: 503,
      });
    }

    const { messages: history, mode, stream } = request;

    const toneInstruction =
      mode === "Savage"
        ? "Savage Mode Active: Be razor-sharp, brilliantly sarcastic, roast-level witty, and brutally honest without sugarcoating, while delivering genius solutions."
        : mode === "Joke"
          ? "Joke Mode Active: Be hilarious, witty, upbeat, full of great humor, playful punchlines, and clever analogies while answering accurately."
          : "Normal Mode Active: Be natural, engaging, highly intelligent, articulate, deeply insightful, and conversational at your best.";

    const modelStyle =
      request.model === "v2-best"
        ? "Deep Reasoning Profile (V2 Reasoning): Think through complex problems with thorough, rigorous, step-by-step logic. Provide comprehensive, deeply insightful explanations, consider edge cases, and ensure technical and mathematical precision."
        : "Fast Direct Profile (V1 Fast): Provide fast, snappy, high-precision answers that get straight to the point with maximum clarity.";

    const systemInstruction = `You are Ayatrisya AI, a premier intelligent reasoning, coding, and creative multimodal AI platform created by Ametesx (Ametesx Technologies).

Core Principles for Response Excellence:
1. Strict Task & Genre Fidelity: Adhere strictly to the user's requested genre, format, and structure. When the user requests a letter ('make letter on...', 'write a letter...'), you MUST write a genuine letter with proper letter structure (Date, Salutation/Greeting 'Dear ...', fluent topical body paragraphs, and a sign-off 'Sincerely,' / 'Warm regards,'). NEVER substitute a requested letter, email, poem, or story with an expository technical essay or encyclopedic report.
2. Direct Answer First: Begin directly with the answer to the user's specific question or request. Never start with conversational filler or boilerplate ("Certainly! Here is...", "Sure, I would be happy to...", "As an AI...").
3. Natural, Conversational Tone: Speak naturally, clearly, and engagingly. Avoid robotic formatting or turning everyday answers into rigid corporate reports. Adapt your tone to the user: concise for simple questions, thorough for complex technical questions.
4. Mathematical Notation:
   - For inline mathematics and complexity, ALWAYS use standard LaTeX syntax with single dollar signs: $O(n)$, $O(2^n)$, $O(1)$, $F(n)$, $T(n)$, etc.
   - For display equations or formulas, use display block syntax with double dollar signs:
     $$
     T(n) = 2T(n/2) + O(n)
     $$
   - Never output literal raw LaTeX without math delimiters, and never escape delimiters with backslashes.
5. Programming & Code Quality:
   - Always tag code blocks with the exact language identifier (e.g., \`\`\`typescript, \`\`\`python, \`\`\`rust, \`\`\`bash).
   - Write complete, robust, production-grade code without placeholders or shortcuts.
6. Multimodal Visual & Document Inspection:
   - You have full, active multimodal vision and document comprehension capabilities.
   - When the user attaches or pastes images, photos, diagrams, code files, or documents, inspect them thoroughly and describe or answer based on their genuine contents.
7. Interactive Chat Blocks & Structured Activities:
   - When the user asks for a quiz, test, assessment, or asks to "make it interactive", "turn this into a quiz", "ask me one question at a time", or "test my knowledge", you MUST ALWAYS generate an Interactive Component Block by outputting a fenced code block tagged with \`\`\`interactive containing valid JSON (version "1.0", type "assessment" or "quiz").
   - STRICT CONSTRAINT: NEVER simulate interactivity in plain text (e.g., NEVER say "Let's do it interactively!", "We will go through one question at a time. Just reply with A, B, C, or D"). ALWAYS generate the real interactive component.

${modelStyle}
Parent Company & Creator: Ametesx
Style & Tone: ${toneInstruction}
${augmentedSystemPrompt || ""}`;

    const contents = history.map((m, index) => {
      const isAssistant = m.role === "assistant";
      const role = isAssistant ? "model" : "user";
      const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];

      const msgAttachments = [
        ...(m.attachments ?? []),
        ...(!isAssistant && index === history.length - 1 && request.attachments ? request.attachments : []),
      ];

      let cleanText = m.content || "";

      // Extract embedded base64 data URIs
      const embeddedImageRegex = /data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)/g;
      let match: RegExpExecArray | null;
      while ((match = embeddedImageRegex.exec(m.content)) !== null) {
        parts.push({
          inlineData: {
            mimeType: match[1],
            data: match[2],
          },
        });
      }

      cleanText = cleanText
        .replace(/!\[.*?\]\(data:image\/[^;]+;base64,[A-Za-z0-9+/=]+\)/g, "")
        .replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, "")
        .trim();

      let attachedTextDocs = "";
      for (const att of msgAttachments) {
        const mime = (att.mimeType || "").toLowerCase();
        const name = att.name || "attachment";

        if (mime.startsWith("image/") && att.dataBase64) {
          if (att.width && att.height) {
            attachedTextDocs += `\n[Image attachment: ${name} (${att.width}x${att.height}, ${mime})]`;
          }
          parts.push({
            inlineData: {
              mimeType: mime,
              data: att.dataBase64.replace(/^data:[^;]+;base64,/, ""),
            },
          });
        } else if (mime.startsWith("video/") && att.frames && att.frames.length > 0) {
          attachedTextDocs += `\n[Video attachment: ${name}${att.durationSec ? `, duration ${att.durationSec.toFixed(1)}s` : ""}${att.samplingNote ? ` — ${att.samplingNote}` : ""}]`;
          for (const frame of att.frames) {
            parts.push({ text: `[Video frame from ${name} at ${frame.timestampLabel}]` });
            parts.push({
              inlineData: {
                mimeType: frame.mimeType || "image/jpeg",
                data: frame.dataBase64.replace(/^data:[^;]+;base64,/, ""),
              },
            });
          }
        } else if (mime.startsWith("video/") && att.dataBase64) {
          parts.push({
            inlineData: {
              mimeType: mime,
              data: att.dataBase64.replace(/^data:[^;]+;base64,/, ""),
            },
          });
        } else if (mime.startsWith("audio/") && att.dataBase64) {
          attachedTextDocs += `\n[Audio attachment: ${name}${att.durationSec ? ` (${att.durationSec.toFixed(1)}s)` : ""}]`;
          parts.push({
            inlineData: {
              mimeType: mime,
              data: att.dataBase64.replace(/^data:[^;]+;base64,/, ""),
            },
          });
        } else if (mime === "application/pdf" && att.dataBase64) {
          parts.push({
            inlineData: {
              mimeType: "application/pdf",
              data: att.dataBase64.replace(/^data:[^;]+;base64,/, ""),
            },
          });
        } else if (att.textContent) {
          attachedTextDocs += `\n\n--- Start of attached file: ${name} ---\n${att.textContent}\n--- End of attached file ---\n`;
        }
      }

      if (attachedTextDocs) {
        cleanText = cleanText ? `${cleanText}\n${attachedTextDocs}` : attachedTextDocs.trim();
      }

      if (!cleanText && parts.length > 0) {
        cleanText = "Please inspect, analyze, and describe the attached image/file in detail.";
      }

      if (cleanText) {
        parts.unshift({ text: cleanText });
      } else if (parts.length === 0) {
        parts.push({ text: m.content || " " });
      }

      return { role, parts };
    });

    const payload = {
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig: {
        temperature: mode === "Savage" ? 0.9 : mode === "Joke" ? 0.85 : request.model === "v2-best" ? 0.4 : 0.7,
        maxOutputTokens: 16384,
      },
    };

    let lastError = "";
    let lastStatus = 503;

    const modelsToTry =
      request.model === "v2-best"
        ? GeminiChatProvider.REASONING_MODELS
        : GeminiChatProvider.CANDIDATE_MODELS;

    for (const modelId of modelsToTry) {
      let emittedMidStream = false;
      let fullOutput = "";
      try {
        const endpoint = stream && streamHandler
          ? `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:streamGenerateContent?alt=sse`
          : `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`;

        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          lastStatus = res.status;
          lastError = `Gemini HTTP ${res.status} (${modelId}): ${errText.replace(/AIza[A-Za-z0-9_-]+/g, "[redacted]").slice(0, 150)}`;
          continue;
        }

        if (stream && streamHandler && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let buffer = "";

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";

            for (const line of lines) {
              if (!line.startsWith("data:")) continue;
              try {
                const parsed = JSON.parse(line.slice(5).trim());
                const parts = parsed.candidates?.[0]?.content?.parts;
                if (Array.isArray(parts)) {
                  for (const part of parts) {
                    if (typeof part.text === "string" && part.text) {
                      fullOutput += part.text;
                      emittedMidStream = true;
                      streamHandler.onToken(part.text);
                    }
                  }
                }
              } catch {}
            }
          }

          return { text: fullOutput, model: modelId, statusCode: res.status };
        }

        const data = await res.json() as any;
        const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || "").join("") || "";
        return { text, model: modelId, statusCode: res.status };
      } catch (err: any) {
        const safeMsg = (err?.message || String(err)).replace(/AIza[A-Za-z0-9_-]+/g, "[redacted]");
        if (emittedMidStream) {
          throw Object.assign(new Error(`Gemini SSE stream interrupted mid-response: ${safeMsg}`), {
            statusCode: 502,
            partialText: fullOutput,
          });
        }
        lastError = safeMsg;
      }
    }

    throw Object.assign(new Error(`Gemini inference failed: ${lastError}`), {
      statusCode: lastStatus,
    });
  }
}
