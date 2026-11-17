// Tests for 4-Stage Chat Provider Orchestrator, Fallback Priority & Request Telemetry
// Copyright (c) AMETESX. All rights reserved.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { ChatProviderOrchestrator } from "./orchestrator";

describe("ChatProviderOrchestrator - 4-Stage Sequential Fallback Protocol", () => {
  let orchestrator: ChatProviderOrchestrator;

  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    orchestrator = new ChatProviderOrchestrator();
  });

  const baseRequest = {
    messages: [{ role: "user" as const, content: "Explain gravity in one sentence." }],
    model: "v1-fast" as const,
    mode: "Normal" as const,
    stream: false,
  };

  it("1. Primary model success — completes at Stage 1 with NO fallback", async () => {
    vi.stubEnv("AYATRISYA_MODEL_ENDPOINT", "https://model-server.ayatrisya.internal");
    vi.stubEnv("AYATRISYA_MODEL_API_KEY", "primary-test-key");
    vi.stubEnv("GEMINI_API_KEY", "gemini-test-key");
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "cf-acc");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "cf-tok");

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("model-server.ayatrisya.internal/chat")) {
        return new Response(JSON.stringify({ text: "Gravity is spacetime curvature caused by mass." }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error("Unexpected fetch to: " + url);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await orchestrator.generateChat(baseRequest);

    expect(result.provider).toBe("ayatrisya-own-model");
    expect(result.stage).toBe(1);
    expect(result.fallbackUsed).toBe(false);
    expect(result.text).toBe("Gravity is spacetime curvature caused by mass.");
    expect(result.telemetry.primaryProvider).toBe("ayatrisya-own-model");
    expect(result.telemetry.actualProvider).toBe("ayatrisya-own-model");
    expect(result.telemetry.attemptOrder).toEqual(["ayatrisya-own-model"]);
    expect(result.telemetry.attempts).toHaveLength(1);
    expect(result.telemetry.attempts[0].status).toBe("success");
    expect(result.telemetry.outcome).toBe("success");
  });

  it("2. Primary model failure — Stage 2 (Hugging Face) is attempted and succeeds", async () => {
    vi.stubEnv("AYATRISYA_MODEL_ENDPOINT", "https://model-server.ayatrisya.internal");
    vi.stubEnv("AYATRISYA_MODEL_API_KEY", "primary-test-key");
    vi.stubEnv("HF_TOKEN", "hf_test_token_123");
    vi.stubEnv("GEMINI_API_KEY", "gemini-test-key");

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("model-server.ayatrisya.internal/chat")) {
        return new Response(JSON.stringify({ error: "Capacity stockout" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("router.huggingface.co")) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "HF response: Gravity attracts mass." } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error("Unexpected fetch to: " + url);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await orchestrator.generateChat(baseRequest);

    expect(result.provider).toBe("huggingface");
    expect(result.stage).toBe(2);
    expect(result.fallbackUsed).toBe(true);
    expect(result.text).toBe("HF response: Gravity attracts mass.");
    expect(result.telemetry.actualProvider).toBe("huggingface");
    expect(result.telemetry.attemptOrder).toEqual(["ayatrisya-own-model", "huggingface"]);
    expect(result.telemetry.attempts).toHaveLength(2);
    expect(result.telemetry.attempts[0].status).toBe("failed");
    expect(result.telemetry.attempts[1].status).toBe("success");
    expect(result.telemetry.fallbackTrigger).toContain("Stage 1 (ayatrisya-own-model) failed");
  });

  it("3. Primary & HF failure — Stage 3 (Gemini) is attempted and succeeds", async () => {
    vi.stubEnv("AYATRISYA_MODEL_ENDPOINT", "https://model-server.ayatrisya.internal");
    vi.stubEnv("AYATRISYA_MODEL_API_KEY", "primary-test-key");
    vi.stubEnv("HF_TOKEN", "hf_test_token");
    vi.stubEnv("GEMINI_API_KEY", "gemini-test-key");
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "cf-acc");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "cf-tok");

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("model-server.ayatrisya.internal/chat")) {
        return new Response("Internal Server Error", { status: 500 });
      }
      if (url.includes("router.huggingface.co")) {
        return new Response("HF Busy", { status: 429 });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "Gemini fallback response." }] } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error("Unexpected fetch to: " + url);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await orchestrator.generateChat(baseRequest);

    expect(result.provider).toBe("gemini");
    expect(result.stage).toBe(3);
    expect(result.fallbackUsed).toBe(true);
    expect(result.text).toBe("Gemini fallback response.");
    expect(result.telemetry.actualProvider).toBe("gemini");
    expect(result.telemetry.attemptOrder).toEqual(["ayatrisya-own-model", "huggingface", "gemini"]);
    expect(result.telemetry.attempts).toHaveLength(3);
    expect(result.telemetry.attempts[0].status).toBe("failed");
    expect(result.telemetry.attempts[1].status).toBe("failed");
    expect(result.telemetry.attempts[2].status).toBe("success");
  });

  it("4. Primary, HF & Gemini failure — Stage 4 (Cloudflare) is attempted and succeeds", async () => {
    vi.stubEnv("AYATRISYA_MODEL_ENDPOINT", "https://model-server.ayatrisya.internal");
    vi.stubEnv("AYATRISYA_MODEL_API_KEY", "primary-test-key");
    vi.stubEnv("HF_TOKEN", "hf_test_token");
    vi.stubEnv("GEMINI_API_KEY", "gemini-test-key");
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "cf-acc");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "cf-tok");

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("model-server.ayatrisya.internal/chat")) {
        return new Response("Down", { status: 502 });
      }
      if (url.includes("router.huggingface.co")) {
        return new Response("Overloaded", { status: 503 });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        return new Response("Gemini Quota Exceeded", { status: 429 });
      }
      if (url.includes("api.cloudflare.com")) {
        return new Response(
          JSON.stringify({
            result: { response: "Cloudflare Workers AI final response." },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error("Unexpected fetch to: " + url);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await orchestrator.generateChat(baseRequest);

    expect(result.provider).toBe("cloudflare");
    expect(result.stage).toBe(4);
    expect(result.fallbackUsed).toBe(true);
    expect(result.text).toBe("Cloudflare Workers AI final response.");
    expect(result.telemetry.actualProvider).toBe("cloudflare");
    expect(result.telemetry.attemptOrder).toEqual([
      "ayatrisya-own-model",
      "huggingface",
      "gemini",
      "cloudflare",
    ]);
    expect(result.telemetry.attempts).toHaveLength(4);
    expect(result.telemetry.attempts[3].status).toBe("success");
  });

  it("5. All providers unavailable — returns clear error with complete attempt telemetry", async () => {
    vi.stubEnv("AYATRISYA_MODEL_ENDPOINT", "https://model-server.ayatrisya.internal");
    vi.stubEnv("AYATRISYA_MODEL_API_KEY", "primary-test-key");
    vi.stubEnv("HF_TOKEN", "hf_test_token");
    vi.stubEnv("GEMINI_API_KEY", "gemini-test-key");
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "cf-acc");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "cf-tok");

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      return new Response("Provider failed", { status: 503 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(orchestrator.generateChat(baseRequest)).rejects.toMatchObject({
      statusCode: 503,
      telemetry: expect.objectContaining({
        outcome: "all_failed",
        fallbackUsed: true,
        actualProvider: "none",
        attempts: expect.arrayContaining([
          expect.objectContaining({ provider: "ayatrisya-own-model", status: "failed" }),
          expect.objectContaining({ provider: "huggingface", status: "failed" }),
          expect.objectContaining({ provider: "gemini", status: "failed" }),
          expect.objectContaining({ provider: "cloudflare", status: "failed" }),
        ]),
      }),
    });
  });

  it("6. Diagnostic Mode: 'ayatrisya-only' tests ONLY Stage 1 without fallback", async () => {
    vi.stubEnv("AYATRISYA_MODEL_ENDPOINT", "https://model-server.ayatrisya.internal");
    vi.stubEnv("AYATRISYA_MODEL_API_KEY", "primary-test-key");
    vi.stubEnv("GEMINI_API_KEY", "gemini-test-key");

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      return new Response("Primary unavailable", { status: 503 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      orchestrator.generateChat({
        ...baseRequest,
        diagnosticProvider: "ayatrisya-only",
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining("[Diagnostic Mode]"),
      telemetry: expect.objectContaining({
        diagnosticMode: "ayatrisya-only",
        attemptOrder: ["ayatrisya-own-model"],
        actualProvider: "none",
      }),
    });

    // Gemini was never called
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("7. Diagnostic Mode: 'cloudflare-only' isolates Stage 4 directly", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "cf-acc");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "cf-tok");

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("api.cloudflare.com")) {
        return new Response(
          JSON.stringify({ result: { response: "Direct CF diagnostic test ok." } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error("Unexpected call: " + url);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await orchestrator.generateChat({
      ...baseRequest,
      diagnosticProvider: "cloudflare-only",
    });

    expect(result.provider).toBe("cloudflare");
    expect(result.text).toBe("Direct CF diagnostic test ok.");
    expect(result.telemetry.attemptOrder).toEqual(["cloudflare"]);
    expect(result.telemetry.attempts).toHaveLength(1);
  });

  it("8. Streaming verification: yields tokens and accurately tags provider identity", async () => {
    vi.stubEnv("AYATRISYA_MODEL_ENDPOINT", "https://model-server.ayatrisya.internal");
    vi.stubEnv("AYATRISYA_MODEL_API_KEY", "primary-test-key");

    const tokensEmitted: string[] = [];
    const encoder = new TextEncoder();
    const streamBody = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('{"token":"Hello "}\n'));
        controller.enqueue(encoder.encode('{"token":"world!"}\n'));
        controller.close();
      },
    });

    const fetchMock = vi.fn(async () => {
      return new Response(streamBody, {
        status: 200,
        headers: { "Content-Type": "application/x-ndjson" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await orchestrator.generateChat(
      { ...baseRequest, stream: true },
      undefined,
      (tok) => tokensEmitted.push(tok),
    );

    expect(tokensEmitted).toEqual(["Hello ", "world!"]);
    expect(result.text).toBe("Hello world!");
    expect(result.provider).toBe("ayatrisya-own-model");
  });
});
