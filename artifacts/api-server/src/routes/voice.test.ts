import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import app from "../app";

describe("Voice Intelligence & Speech Synthesis API", () => {
  let server: http.Server;
  let baseUrl: string;
  const userAuth = "Bearer guest:alice";

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("GET /api/voice/profiles returns neural personas and multilingual capability publicly", async () => {
    const res = await fetch(`${baseUrl}/api/voice/profiles`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.defaultProfile).toBe("ayatrisya-neural");
    expect(data.profiles.length).toBe(3);
    expect(data.supportedLanguages).toContain("Hindi");
    expect(data.supportedLanguages).toContain("Odia");
  });

  it("rejects unauthenticated voice normalization and synthesis with 401", async () => {
    const normRes = await fetch(`${baseUrl}/api/voice/normalize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Hello" }),
    });
    expect(normRes.status).toBe(401);

    const synthRes = await fetch(`${baseUrl}/api/voice/synthesize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Hello" }),
    });
    expect(synthRes.status).toBe(401);
  });

  it("POST /api/voice/normalize correctly normalizes currency, acronyms, and Indian phonetics for authenticated user", async () => {
    const res = await fetch(`${baseUrl}/api/voice/normalize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: userAuth,
      },
      body: JSON.stringify({
        text: "Namaste! Welcome to Ayatrisya API. The subscription fee is ₹500 with 18% GST.",
      }),
    });

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.normalizedText).toContain("500 rupees");
    expect(data.normalizedText).toContain("percent");
    expect(data.normalizedText).toContain("A P I");
    expect(data.normalizedText).toContain("Aaya-tree-sha");
  });

  it("POST /api/voice/synthesize returns valid 24kHz PCM WAV audio binary for authenticated user", async () => {
    const res = await fetch(`${baseUrl}/api/voice/synthesize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: userAuth,
      },
      body: JSON.stringify({
        text: "Ayatrisya distributed engine is operational.",
        voice: "ayatrisya-neural",
        speed: 1.0,
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("audio/wav");

    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    expect(buffer.length).toBeGreaterThan(1000);

    // Verify RIFF and WAVE header magic
    expect(buffer.toString("ascii", 0, 4)).toBe("RIFF");
    expect(buffer.toString("ascii", 8, 12)).toBe("WAVE");
    expect(buffer.toString("ascii", 12, 16)).toBe("fmt ");
  });

  it("rejects invalid speech synthesis parameters with 400", async () => {
    const res = await fetch(`${baseUrl}/api/voice/synthesize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: userAuth,
      },
      body: JSON.stringify({
        text: "", // empty text
      }),
    });

    expect(res.status).toBe(400);
    const data = (await res.json()) as any;
    expect(data.error).toBeDefined();
  });

  it("streams ordered sentence audio chunks via POST /api/voice/tts/stream", async () => {
    const res = await fetch(`${baseUrl}/api/voice/tts/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: userAuth,
      },
      body: JSON.stringify({
        text: "First sentence ready immediately. Second sentence follows cleanly!",
        voice: "ayatrisya-neural",
        speed: 1.0,
      }),
    });

    expect(res.status).toBe(200);
    const raw = await res.text();
    const chunks = raw
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(chunks.length).toBe(2);
    expect(chunks[0].index).toBe(0);
    expect(chunks[1].index).toBe(1);
    expect(typeof chunks[0].audioBase64).toBe("string");
    expect(Buffer.from(chunks[0].audioBase64, "base64").toString("ascii", 0, 4)).toBe("RIFF");
  });

  it("enforces explicit consent and supports custom Voice Studio profile CRUD", async () => {
    // Reject without consentConfirmed + authorizedOwner
    const badRes = await fetch(`${baseUrl}/api/voice/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: userAuth },
      body: JSON.stringify({ name: "Unauthorized Clone", consentConfirmed: false, authorizedOwner: true }),
    });
    expect(badRes.status).toBe(400);

    // Create with explicit consent
    const createRes = await fetch(`${baseUrl}/api/voice/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: userAuth },
      body: JSON.stringify({
        name: "Studio Presenter",
        baseVoice: "ayatrisya-professional",
        language: "en-IN",
        style: "professional",
        speed: 1.1,
        pitch: 0.95,
        consentConfirmed: true,
        authorizedOwner: true,
        isDefault: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as any).profile;
    expect(created.name).toBe("Studio Presenter");
    expect(created.isDefault).toBe(true);

    // Rename & update
    const patchRes = await fetch(`${baseUrl}/api/voice/profiles/${created.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: userAuth },
      body: JSON.stringify({ name: "Studio Presenter v2" }),
    });
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as any).profile.name).toBe("Studio Presenter v2");

    // Delete
    const delRes = await fetch(`${baseUrl}/api/voice/profiles/${created.id}`, {
      method: "DELETE",
      headers: { Authorization: userAuth },
    });
    expect(delRes.status).toBe(200);
  });

  it("reports honest 503 when no server STT backend is loaded instead of fake text", async () => {
    const res = await fetch(`${baseUrl}/api/voice/stt`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: userAuth },
      body: JSON.stringify({ audioBase64: "UklGRiQAAABXQVZFZm10IBAAAAABAAEA" }),
    });
    expect(res.status).toBe(503);
    const data = (await res.json()) as any;
    expect(data.success).toBe(false);
    expect(data.error).toBe("server_stt_unavailable");
  });

  it("exposes /api/voice/status and /api/voice/metrics", async () => {
    const statusRes = await fetch(`${baseUrl}/api/voice/status`);
    expect(statusRes.status).toBe(200);
    const metricsRes = await fetch(`${baseUrl}/api/voice/metrics`);
    expect(metricsRes.status).toBe(200);
    const m = (await metricsRes.json()) as any;
    expect(m.totalRequests).toBeGreaterThan(0);
  });
});
