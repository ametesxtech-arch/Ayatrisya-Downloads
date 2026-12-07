import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { synthesizeSpeechWithMetaViaHf } from "../hf-space-client";
import { validateAudioBuffer } from "../audio-validator";
import { normalizePhoneticsForSpeech } from "./phonetic-normalizer";
import { synthesizeEnhancedSpeechWav, type VoicePersona } from "./voice-synthesizer";

export type CustomBaseVoiceId =
  | "ayatrisya-aura"
  | "ayatrisya-orion"
  | "ayatrisya-aria"
  | "ayatrisya-vega"
  | VoicePersona;

const CANONICAL_VOICE_MAP: Record<string, "ayatrisya-aura" | "ayatrisya-orion" | "ayatrisya-aria" | "ayatrisya-vega"> = {
  "ayatrisya-aura": "ayatrisya-aura",
  "ayatrisya-orion": "ayatrisya-orion",
  "ayatrisya-aria": "ayatrisya-aria",
  "ayatrisya-vega": "ayatrisya-vega",
  "ayatrisya-neural": "ayatrisya-aura",
  "ayatrisya-professional": "ayatrisya-orion",
  "ayatrisya-expressive": "ayatrisya-aria",
};

export interface CustomVoiceProfile {
  id: string;
  ownerUid: string;
  name: string;
  baseVoice: CustomBaseVoiceId;
  language: string;
  style: "balanced" | "warm" | "professional" | "expressive" | "calm";
  speed: number;
  pitch: number;
  consentConfirmed: boolean;
  authorizedOwner: boolean;
  hasReferenceSample: boolean;
  sampleMimeType?: string;
  sampleDurationSeconds?: number;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VoiceGatewayMetrics {
  totalRequests: number;
  failedRequests: number;
  workerHits: number;
  fallbackHits: number;
  avgTtfaMs: number;
  lastWorkerStatus: "ready" | "unreachable" | "unknown";
  lastWorkerCheckAt: number;
}

const IS_PRODUCTION = process.env.NODE_ENV === "production";
const ENABLE_LOCAL_TTS = !IS_PRODUCTION && process.env.ENABLE_LOCAL_TTS === "true";
const TTS_CLOUD_ENDPOINT = (
  process.env.TTS_CLOUD_ENDPOINT ||
  process.env.HF_TTS_SPACE ||
  "https://grpax-ayatrisya-chat-model-server.hf.space"
).replace(/\/+$/, "");
const TTS_API_KEY = process.env.TTS_API_KEY || process.env.HF_TOKEN || "";
const TTS_TIMEOUT_MS = Math.max(5000, Number(process.env.TTS_TIMEOUT || 45000));
const TTS_MAX_RETRIES = Math.max(0, Math.min(4, Number(process.env.TTS_MAX_RETRIES || 2)));
const LOCAL_DEV_WORKER_URL = ENABLE_LOCAL_TTS
  ? (process.env.AYATRISYA_VOICE_WORKER_URL || "http://127.0.0.1:8001").replace(/\/+$/, "")
  : "";
const PROFILES_STORE_PATH =
  process.env.AYATRISYA_VOICE_PROFILES_PATH ||
  path.resolve(process.cwd(), ".ayatrisya-voice-profiles.json");

const userProfiles = new Map<string, CustomVoiceProfile[]>();
const ttfaSamples: number[] = [];
const metricsState: VoiceGatewayMetrics = {
  totalRequests: 0,
  failedRequests: 0,
  workerHits: 0,
  fallbackHits: 0,
  avgTtfaMs: 0,
  lastWorkerStatus: "unknown",
  lastWorkerCheckAt: 0,
};

function loadProfilesFromDisk(): void {
  try {
    if (!fs.existsSync(PROFILES_STORE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(PROFILES_STORE_PATH, "utf-8"));
    if (raw && typeof raw === "object") {
      for (const [uid, list] of Object.entries(raw)) {
        if (Array.isArray(list)) {
          userProfiles.set(uid, list as CustomVoiceProfile[]);
        }
      }
    }
  } catch {
    // Non-fatal: start with empty profile store
  }
}

function saveProfilesToDisk(): void {
  try {
    const obj: Record<string, CustomVoiceProfile[]> = {};
    for (const [uid, list] of userProfiles.entries()) {
      obj[uid] = list;
    }
    fs.writeFileSync(PROFILES_STORE_PATH, JSON.stringify(obj, null, 2), "utf-8");
  } catch {
    // Non-fatal in read-only environments
  }
}

loadProfilesFromDisk();

function recordTtfa(ms: number): void {
  ttfaSamples.push(ms);
  if (ttfaSamples.length > 50) ttfaSamples.shift();
  metricsState.avgTtfaMs = Math.round(
    (ttfaSamples.reduce((acc, v) => acc + v, 0) / ttfaSamples.length) * 100,
  ) / 100;
}

export function getVoiceGatewayMetrics(): VoiceGatewayMetrics {
  return { ...metricsState };
}

export class CloudTtsError extends Error {
  constructor(
    public readonly category: "cold_start" | "timeout" | "service_unavailable" | "inference_failure",
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "CloudTtsError";
  }
}

export async function checkVoiceWorkerHealth(): Promise<{
  workerReachable: boolean;
  workerUrl: string;
  mode: "production_cloud" | "development";
  statusCategory: "ready" | "cold_start" | "unavailable";
  capabilities: Record<string, unknown> | null;
}> {
  const targetUrl = ENABLE_LOCAL_TTS && LOCAL_DEV_WORKER_URL ? LOCAL_DEV_WORKER_URL : TTS_CLOUD_ENDPOINT;
  if (!targetUrl || (IS_PRODUCTION && /(127\.0\.0\.1|localhost)/i.test(targetUrl))) {
    metricsState.lastWorkerStatus = "unreachable";
    metricsState.lastWorkerCheckAt = Date.now();
    return {
      workerReachable: false,
      workerUrl: "",
      mode: IS_PRODUCTION ? "production_cloud" : "development",
      statusCategory: "unavailable",
      capabilities: null,
    };
  }

  try {
    const headers: Record<string, string> = {};
    if (TTS_API_KEY) headers["Authorization"] = `Bearer ${TTS_API_KEY}`;
    const res = await fetch(`${targetUrl}/health`, {
      headers,
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const capabilities = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      metricsState.lastWorkerStatus = "ready";
      metricsState.lastWorkerCheckAt = Date.now();
      return {
        workerReachable: true,
        workerUrl: targetUrl,
        mode: IS_PRODUCTION ? "production_cloud" : "development",
        statusCategory: "ready",
        capabilities,
      };
    }
    const statusCategory = res.status === 503 || res.status === 504 ? "cold_start" : "unavailable";
    metricsState.lastWorkerStatus = "unreachable";
    metricsState.lastWorkerCheckAt = Date.now();
    return {
      workerReachable: false,
      workerUrl: targetUrl,
      mode: IS_PRODUCTION ? "production_cloud" : "development",
      statusCategory,
      capabilities: null,
    };
  } catch {
    metricsState.lastWorkerStatus = "unreachable";
    metricsState.lastWorkerCheckAt = Date.now();
    return {
      workerReachable: false,
      workerUrl: targetUrl,
      mode: IS_PRODUCTION ? "production_cloud" : "development",
      statusCategory: "unavailable",
      capabilities: null,
    };
  }
}

export function splitSentencesForTts(text: string): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const parts = clean
    .split(/(?<=[.!?।])\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let buf = "";
  for (const part of parts) {
    if (buf && buf.length < 24) {
      buf = `${buf} ${part}`.trim();
    } else {
      if (buf) chunks.push(buf);
      buf = part;
    }
  }
  if (buf) chunks.push(buf);
  return chunks.length > 0 ? chunks : [clean];
}

export interface GatewayTtsRequest {
  text: string;
  voice?: string;
  engine?: "auto" | "ayatrisya-model" | "neural-hd";
  language?: string;
  style?: string;
  speed?: number;
  pitch?: number;
  phoneticPreprocess?: boolean;
  uid?: string;
}

export interface GatewayTtsResult {
  buffer: Buffer;
  mimeType: string;
  engine: string;
  ttfaMs: number;
}

export async function synthesizeWithGateway(req: GatewayTtsRequest): Promise<GatewayTtsResult> {
  const t0 = performance.now();
  metricsState.totalRequests += 1;

  // Resolve custom profile if voice matches a user profile ID
  let resolvedVoice = req.voice || "ayatrisya-neural";
  let resolvedSpeed = req.speed ?? 1.0;
  let resolvedPitch = req.pitch ?? 1.0;
  let resolvedLanguage = req.language ?? "en";
  let resolvedStyle = req.style ?? "balanced";

  if (req.uid) {
    const custom = (userProfiles.get(req.uid) || []).find((p) => p.id === resolvedVoice);
    if (custom) {
      resolvedVoice = custom.baseVoice;
      if (req.speed === undefined) resolvedSpeed = custom.speed;
      if (req.pitch === undefined) resolvedPitch = custom.pitch;
      if (req.language === undefined) resolvedLanguage = custom.language;
      if (req.style === undefined) resolvedStyle = custom.style;
    }
  }

  const normalizedText =
    req.phoneticPreprocess !== false ? normalizePhoneticsForSpeech(req.text) : req.text.trim();
  const engine = req.engine || "auto";

  // 1. Optional Developer-Only Local TTS (strictly disabled in production)
  if (ENABLE_LOCAL_TTS && LOCAL_DEV_WORKER_URL) {
    try {
      const localRes = await fetch(`${LOCAL_DEV_WORKER_URL}/v1/tts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: normalizedText,
          voice: resolvedVoice,
          engine,
          language: resolvedLanguage,
          style: resolvedStyle,
          speed: resolvedSpeed,
          pitch: resolvedPitch,
        }),
        signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
      });
      if (localRes.ok) {
        const buf = Buffer.from(await localRes.arrayBuffer());
        const validation = validateAudioBuffer(buf);
        if (validation.valid) {
          const ttfaMs = Math.round((performance.now() - t0) * 100) / 100;
          metricsState.workerHits += 1;
          metricsState.lastWorkerStatus = "ready";
          recordTtfa(ttfaMs);
          return {
            buffer: buf,
            mimeType: localRes.headers.get("content-type") || "audio/wav",
            engine: localRes.headers.get("x-speech-engine") || "ayatrisya-dev-local",
            ttfaMs,
          };
        }
      }
    } catch {
      // Fall through to cloud endpoint or dev fallback
    }
  }

  // 2. Remote Cloud TTS Endpoint (Primary in Production, no localhost fallback)
  const cloudEndpoint = TTS_CLOUD_ENDPOINT;
  const isLocalHostUrl = /(127\.0\.0\.1|localhost)/i.test(cloudEndpoint);
  if (IS_PRODUCTION && (!cloudEndpoint || isLocalHostUrl)) {
    metricsState.failedRequests += 1;
    throw new CloudTtsError(
      "service_unavailable",
      503,
      "Cloud TTS endpoint is not configured for production (localhost is forbidden).",
    );
  }

  if (cloudEndpoint && !isLocalHostUrl && process.env.NODE_ENV !== "test") {
    let lastErr: CloudTtsError | null = null;
    for (let attempt = 0; attempt <= TTS_MAX_RETRIES; attempt++) {
      try {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (TTS_API_KEY) headers["Authorization"] = `Bearer ${TTS_API_KEY}`;

        if (cloudEndpoint.includes(".hf.space")) {
          const voiceStyle = CANONICAL_VOICE_MAP[resolvedVoice] || "ayatrisya-aura";
          const hfRes = await synthesizeSpeechWithMetaViaHf(
            { spaceUrl: cloudEndpoint, readToken: TTS_API_KEY || undefined },
            {
              text: normalizedText,
              voice: voiceStyle,
              speed: resolvedSpeed,
              language: resolvedLanguage,
              engine: engine === "neural-hd" ? "neural" : engine,
            },
          );
          const validation = validateAudioBuffer(hfRes.buffer);
          if (!validation.valid) {
            throw new CloudTtsError("inference_failure", 502, validation.error || "Cloud TTS returned invalid audio.");
          }
          const ttfaMs = Math.round((performance.now() - t0) * 100) / 100;
          metricsState.workerHits += 1;
          metricsState.lastWorkerStatus = "ready";
          recordTtfa(ttfaMs);
          return {
            buffer: hfRes.buffer,
            mimeType: "audio/wav",
            engine: hfRes.engine,
            ttfaMs,
          };
        }

        const cloudRes = await fetch(`${cloudEndpoint}/v1/tts`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            text: normalizedText,
            voice: resolvedVoice,
            language: resolvedLanguage,
            style: resolvedStyle,
            speed: resolvedSpeed,
            pitch: resolvedPitch,
          }),
          signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
        });

        if (cloudRes.ok) {
          const buf = Buffer.from(await cloudRes.arrayBuffer());
          const validation = validateAudioBuffer(buf);
          if (!validation.valid) {
            throw new CloudTtsError("inference_failure", 502, validation.error || "Invalid audio returned by cloud TTS.");
          }
          const ttfaMs = Math.round((performance.now() - t0) * 100) / 100;
          metricsState.workerHits += 1;
          metricsState.lastWorkerStatus = "ready";
          recordTtfa(ttfaMs);
          return {
            buffer: buf,
            mimeType: cloudRes.headers.get("content-type") || "audio/wav",
            engine: cloudRes.headers.get("x-speech-engine") || "ayatrisya-cloud-tts",
            ttfaMs,
          };
        }

        if (cloudRes.status === 503 || cloudRes.status === 504 || cloudRes.status === 429) {
          lastErr = new CloudTtsError(
            "cold_start",
            503,
            `Cloud TTS service is waking up or busy (HTTP ${cloudRes.status}). Please retry shortly.`,
          );
        } else {
          lastErr = new CloudTtsError(
            "inference_failure",
            502,
            `Cloud TTS inference failed with HTTP ${cloudRes.status}.`,
          );
          break;
        }
      } catch (err: any) {
        if (err instanceof CloudTtsError) {
          lastErr = err;
        } else if (err?.name === "TimeoutError" || err?.name === "AbortError") {
          lastErr = new CloudTtsError("timeout", 504, "Cloud TTS request timed out.");
        } else {
          lastErr = new CloudTtsError("service_unavailable", 503, "Cloud TTS service is unreachable.");
        }
      }

      if (attempt < TTS_MAX_RETRIES) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
      }
    }

    if (IS_PRODUCTION) {
      metricsState.failedRequests += 1;
      metricsState.lastWorkerStatus = "unreachable";
      throw lastErr || new CloudTtsError("service_unavailable", 503, "Cloud TTS unavailable.");
    }
  }

  if (IS_PRODUCTION) {
    metricsState.failedRequests += 1;
    throw new CloudTtsError("service_unavailable", 503, "Cloud TTS endpoint is unavailable in production.");
  }

  // 3. Development/Test-only deterministic fallback (never reached in production)
  const persona: VoicePersona =
    resolvedVoice === "ayatrisya-professional" || resolvedVoice === "ayatrisya-expressive"
      ? resolvedVoice
      : "ayatrisya-neural";
  const wavBuffer = synthesizeEnhancedSpeechWav(normalizedText, {
    voice: persona,
    speed: resolvedSpeed,
    pitch: resolvedPitch,
    phoneticPreprocess: false,
  });
  const ttfaMs = Math.round((performance.now() - t0) * 100) / 100;
  metricsState.fallbackHits += 1;
  recordTtfa(ttfaMs);
  return {
    buffer: wavBuffer,
    mimeType: "audio/wav",
    engine: "ayatrisya-dev-fallback",
    ttfaMs,
  };
}

export function listUserVoiceProfiles(uid: string): CustomVoiceProfile[] {
  return [...(userProfiles.get(uid) || [])];
}

export function createUserVoiceProfile(
  uid: string,
  input: {
    name: string;
    baseVoice?: CustomBaseVoiceId;
    language?: string;
    style?: CustomVoiceProfile["style"];
    speed?: number;
    pitch?: number;
    consentConfirmed: boolean;
    authorizedOwner: boolean;
    sampleAudioBase64?: string;
    sampleMimeType?: string;
    isDefault?: boolean;
  },
): CustomVoiceProfile {
  if (!input.consentConfirmed || !input.authorizedOwner) {
    throw new Error(
      "Explicit consent and voice ownership authorization are required before creating a custom voice profile.",
    );
  }

  let hasReferenceSample = false;
  let sampleDurationSeconds: number | undefined;
  if (input.sampleAudioBase64) {
    const rawBuf = Buffer.from(input.sampleAudioBase64.replace(/^data:[^;]+;base64,/, ""), "base64");
    const validation = validateAudioBuffer(rawBuf);
    if (!validation.valid) {
      throw new Error(validation.error || "Invalid voice sample audio format.");
    }
    hasReferenceSample = true;
    sampleDurationSeconds = validation.durationSeconds;
  }

  const list = [...(userProfiles.get(uid) || [])];
  const now = new Date().toISOString();
  if (input.isDefault) {
    for (const p of list) p.isDefault = false;
  }
  const profile: CustomVoiceProfile = {
    id: `custom-${crypto.randomBytes(6).toString("hex")}`,
    ownerUid: uid,
    name: input.name.trim(),
    baseVoice: input.baseVoice || "ayatrisya-neural",
    language: input.language || "en",
    style: input.style || "balanced",
    speed: Math.max(0.5, Math.min(2.0, input.speed ?? 1.0)),
    pitch: Math.max(0.7, Math.min(1.5, input.pitch ?? 1.0)),
    consentConfirmed: true,
    authorizedOwner: true,
    hasReferenceSample,
    sampleMimeType: hasReferenceSample ? input.sampleMimeType || "audio/wav" : undefined,
    sampleDurationSeconds,
    isDefault: Boolean(input.isDefault),
    createdAt: now,
    updatedAt: now,
  };
  list.push(profile);
  userProfiles.set(uid, list);
  saveProfilesToDisk();
  return profile;
}

export function updateUserVoiceProfile(
  uid: string,
  profileId: string,
  patch: Partial<Pick<CustomVoiceProfile, "name" | "baseVoice" | "language" | "style" | "speed" | "pitch" | "isDefault">>,
): CustomVoiceProfile | null {
  const list = userProfiles.get(uid);
  if (!list) return null;
  const target = list.find((p) => p.id === profileId);
  if (!target) return null;
  if (patch.isDefault) {
    for (const p of list) p.isDefault = false;
  }
  if (typeof patch.name === "string" && patch.name.trim()) target.name = patch.name.trim();
  if (patch.baseVoice) target.baseVoice = patch.baseVoice;
  if (patch.language) target.language = patch.language;
  if (patch.style) target.style = patch.style;
  if (typeof patch.speed === "number") target.speed = Math.max(0.5, Math.min(2.0, patch.speed));
  if (typeof patch.pitch === "number") target.pitch = Math.max(0.7, Math.min(1.5, patch.pitch));
  if (typeof patch.isDefault === "boolean") target.isDefault = patch.isDefault;
  target.updatedAt = new Date().toISOString();
  saveProfilesToDisk();
  return target;
}

export function deleteUserVoiceProfile(uid: string, profileId: string): boolean {
  const list = userProfiles.get(uid);
  if (!list) return false;
  const next = list.filter((p) => p.id !== profileId);
  if (next.length === list.length) return false;
  userProfiles.set(uid, next);
  saveProfilesToDisk();
  return true;
}

export async function transcribeWithGateway(
  audioBase64: string,
  mimeType = "audio/wav",
  language?: string,
): Promise<{ ok: true; text: string; engine: string } | { ok: false; status: number; error: string }> {
  if (ENABLE_LOCAL_TTS && LOCAL_DEV_WORKER_URL) {
    try {
      const res = await fetch(`${LOCAL_DEV_WORKER_URL}/v1/stt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audioBase64, mimeType, language }),
        signal: AbortSignal.timeout(15000),
      });
      const data = (await res.json().catch(() => ({}))) as any;
      if (res.ok && typeof data?.text === "string" && data.text.trim()) {
        return { ok: true, text: data.text, engine: data.engine || "ayatrisya-stt" };
      }
    } catch {
      // Fall through to honest unavailable
    }
  }

  return {
    ok: false,
    status: 503,
    error: "Server speech-to-text is unavailable. Use browser live speech recognition or configure an ASR endpoint.",
  };
}
