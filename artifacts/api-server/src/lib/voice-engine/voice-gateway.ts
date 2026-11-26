import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { validateAudioBuffer } from "../audio-validator";
import { normalizePhoneticsForSpeech } from "./phonetic-normalizer";
import { synthesizeEnhancedSpeechWav, type VoicePersona } from "./voice-synthesizer";

export interface CustomVoiceProfile {
  id: string;
  ownerUid: string;
  name: string;
  baseVoice: VoicePersona;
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

const DEFAULT_WORKER_URL = (process.env.AYATRISYA_VOICE_WORKER_URL || "http://127.0.0.1:8001").replace(/\/+$/, "");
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

export async function checkVoiceWorkerHealth(): Promise<{
  workerReachable: boolean;
  workerUrl: string;
  capabilities: Record<string, unknown> | null;
}> {
  try {
    const res = await fetch(`${DEFAULT_WORKER_URL}/capabilities`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      metricsState.lastWorkerStatus = "unreachable";
      metricsState.lastWorkerCheckAt = Date.now();
      return { workerReachable: false, workerUrl: DEFAULT_WORKER_URL, capabilities: null };
    }
    const capabilities = (await res.json()) as Record<string, unknown>;
    metricsState.lastWorkerStatus = "ready";
    metricsState.lastWorkerCheckAt = Date.now();
    return { workerReachable: true, workerUrl: DEFAULT_WORKER_URL, capabilities };
  } catch {
    metricsState.lastWorkerStatus = "unreachable";
    metricsState.lastWorkerCheckAt = Date.now();
    return { workerReachable: false, workerUrl: DEFAULT_WORKER_URL, capabilities: null };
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

  try {
    const workerRes = await fetch(`${DEFAULT_WORKER_URL}/v1/tts`, {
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
      signal: AbortSignal.timeout(12000),
    });

    if (workerRes.ok) {
      const buf = Buffer.from(await workerRes.arrayBuffer());
      const ttfaMs = Math.round((performance.now() - t0) * 100) / 100;
      metricsState.workerHits += 1;
      metricsState.lastWorkerStatus = "ready";
      recordTtfa(ttfaMs);
      return {
        buffer: buf,
        mimeType: workerRes.headers.get("content-type") || "audio/wav",
        engine: workerRes.headers.get("x-speech-engine") || "ayatrisya-voice-v1",
        ttfaMs,
      };
    }

    if (engine === "ayatrisya-model") {
      metricsState.failedRequests += 1;
      throw new Error(`Primary AyatrisyaVoiceTransformer worker returned ${workerRes.status}`);
    }
  } catch (err: any) {
    metricsState.lastWorkerStatus = "unreachable";
    if (engine === "ayatrisya-model") {
      metricsState.failedRequests += 1;
      throw new Error(
        `Primary AyatrisyaVoiceTransformer worker is unavailable: ${err?.message || "connection failed"}`,
      );
    }
  }

  // Fallback to local Node WAV synthesizer when worker is not running and engine === "auto"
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
    engine: "ayatrisya-node-fallback",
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
    baseVoice?: VoicePersona;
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
  try {
    const res = await fetch(`${DEFAULT_WORKER_URL}/v1/stt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audioBase64, mimeType, language }),
      signal: AbortSignal.timeout(15000),
    });
    const data = (await res.json().catch(() => ({}))) as any;
    if (res.ok && typeof data?.text === "string" && data.text.trim()) {
      return { ok: true, text: data.text, engine: data.engine || "ayatrisya-stt" };
    }
    return {
      ok: false,
      status: res.status >= 400 ? res.status : 503,
      error: data?.message || data?.error || "Server speech-to-text is unavailable.",
    };
  } catch {
    return {
      ok: false,
      status: 503,
      error: "Server speech-to-text worker is unavailable. Use live browser speech recognition or configure an ASR endpoint.",
    };
  }
}
