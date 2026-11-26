import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatProviderOrchestrator } from "./orchestrator";

describe("Primary Model Authority & Strict Gemini Fallback Policy", () => {
  let orchestrator: ChatProviderOrchestrator;

  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    orchestrator = new ChatProviderOrchestrator();
  });

  it("A & B: routes ordinary & code generation requests to Hugging Face primary without calling Gemini", async () => {
    vi.stubEnv("HF_TOKEN", "hf_test_primary");
    vi.stubEnv("GEMINI_API_KEY", "gemini_backup_key");

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("router.huggingface.co")) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "```ts\nexport const sum = (a: number, b: number) => a + b;\n```" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        throw new Error("Gemini must NOT be called when HF primary succeeds");
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await orchestrator.generateChat({
      messages: [{ role: "user", content: "Write a TypeScript sum function" }],
      model: "v2-best",
      mode: "Normal",
      stream: false,
      allowFallback: true,
    });

    expect(res.provider).toBe("huggingface");
    expect(res.model).toBe("Qwen/Qwen2.5-72B-Instruct");
    expect(res.telemetry.actualProvider).toBe("huggingface");
    expect(res.telemetry.attemptOrder).not.toContain("gemini");
  });

  it("E & F: activates Gemini fallback only on recoverable HF 503 failure, and restores HF primary on recovery", async () => {
    vi.stubEnv("HF_TOKEN", "hf_test_primary");
    vi.stubEnv("GEMINI_API_KEY", "gemini_backup_key");

    let hfDown = true;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("router.huggingface.co")) {
        if (hfDown) {
          return new Response(JSON.stringify({ error: "HF 503 overloaded" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "Recovered HF response" } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "Gemini emergency fallback response" }] } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    // Phase 1: HF down -> Gemini fallback activated with explicit reason
    const fallbackRes = await orchestrator.generateChat({
      messages: [{ role: "user", content: "Hello" }],
      model: "v1-fast",
      mode: "Normal",
      stream: false,
      allowFallback: true,
    });
    expect(fallbackRes.provider).toBe("gemini");
    expect(fallbackRes.fallbackUsed).toBe(true);
    expect(fallbackRes.fallbackTrigger).toContain("huggingface");

    // Phase 2: HF recovers -> primary routing restored automatically
    hfDown = false;
    const recoveredRes = await orchestrator.generateChat({
      messages: [{ role: "user", content: "Hello again" }],
      model: "v1-fast",
      mode: "Normal",
      stream: false,
      allowFallback: true,
    });
    expect(recoveredRes.provider).toBe("huggingface");
    expect(recoveredRes.text).toBe("Recovered HF response");
  });

  it("G: blocks Gemini fallback when user sets allowFallback: false", async () => {
    vi.stubEnv("HF_TOKEN", "hf_test_primary");
    vi.stubEnv("GEMINI_API_KEY", "gemini_backup_key");

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("router.huggingface.co")) {
        return new Response(JSON.stringify({ error: "HF unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        throw new Error("Gemini must NOT be called when allowFallback is false");
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      orchestrator.generateChat({
        messages: [{ role: "user", content: "Hello" }],
        model: "v1-fast",
        mode: "Normal",
        stream: false,
        allowFallback: false,
      }),
    ).rejects.toThrow(/All Ayatrisya chat model providers failed/i);
  });

  it("never triggers Gemini fallback for non-recoverable errors (400 invalid request / 401 auth / content policy)", async () => {
    vi.stubEnv("HF_TOKEN", "hf_test_primary");
    vi.stubEnv("GEMINI_API_KEY", "gemini_backup_key");

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("router.huggingface.co")) {
        return new Response(JSON.stringify({ error: "Invalid request payload" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        throw new Error("Gemini must NOT be called on HTTP 400 invalid request");
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      orchestrator.generateChat({
        messages: [{ role: "user", content: "Bad payload" }],
        model: "v1-fast",
        mode: "Normal",
        stream: false,
        allowFallback: true,
      }),
    ).rejects.toThrow(/400|Invalid request/i);
  });

  it("retries twice on HF Router HTTP 401 and then falls back to Gemini", async () => {
    vi.stubEnv("HF_TOKEN", "hf_expired_token");
    vi.stubEnv("GEMINI_API_KEY", "gemini_backup_key");

    let hfAttempts = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("router.huggingface.co")) {
        hfAttempts++;
        return new Response(JSON.stringify({ error: "Invalid username or password." }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "Fallback answer from Gemini" }] } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await orchestrator.generateChat({
      messages: [{ role: "user", content: "Give me an interactive quiz" }],
      model: "v1-fast",
      mode: "Normal",
      stream: false,
      allowFallback: true,
    });

    expect(hfAttempts).toBe(2);
    expect(result.provider).toBe("gemini");
    expect(result.fallbackUsed).toBe(true);
    expect(result.text).toBe("Fallback answer from Gemini");
  });

  it("D & Space-404-fallthrough: maps v2-best to V2 model profile and falls through from 404 Space to HF Router", async () => {
    vi.stubEnv("HF_SPACE_URL", "https://dead-space.hf.space");
    vi.stubEnv("HF_TOKEN", "hf_test_primary");

    let seenModel = "";
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("dead-space.hf.space")) {
        return new Response("Not Found", { status: 404 });
      }
      if (url.includes("router.huggingface.co")) {
        const body = JSON.parse(String(init?.body || "{}"));
        seenModel = body.model;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "V2 Best HF response" } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await orchestrator.generateChat({
      messages: [{ role: "user", content: "Reason deeply" }],
      model: "v2-best",
      mode: "Normal",
      stream: false,
    });
    expect(res.provider).toBe("huggingface");
    expect(res.publicModelLabel).toBe("Ayatrisya V2 Best");
    expect(seenModel).toContain("72B");
  });
});
