import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { verifiedFirebaseUid } from "../lib/firebase-auth";
import { normalizePhoneticsForSpeech } from "../lib/voice-engine/phonetic-normalizer";
import {
  checkVoiceWorkerHealth,
  createUserVoiceProfile,
  deleteUserVoiceProfile,
  getVoiceGatewayMetrics,
  listUserVoiceProfiles,
  splitSentencesForTts,
  synthesizeWithGateway,
  transcribeWithGateway,
  updateUserVoiceProfile,
} from "../lib/voice-engine/voice-gateway";

const router: IRouter = Router();

const authMessages = {
  missing: "Sign in to Ayatrisya to access speech synthesis.",
  unavailable: "Authentication service is temporarily unavailable.",
  invalid: "Your sign-in session expired. Sign in again and retry.",
};

const SYSTEM_PROFILES = [
  {
    id: "ayatrisya-aura",
    name: "Ayatrisya Aura",
    gender: "female",
    pitchHz: 180,
    language: "en",
    style: "warm",
    isSystem: true,
    description: "Warm, natural conversational female voice with studio presence and smooth prosody.",
  },
  {
    id: "ayatrisya-orion",
    name: "Ayatrisya Orion",
    gender: "male",
    pitchHz: 110,
    language: "en",
    style: "professional",
    isSystem: true,
    description: "Deep, authoritative studio baritone calibrated for executive briefs and technical clarity.",
  },
  {
    id: "ayatrisya-aria",
    name: "Ayatrisya Aria",
    gender: "female",
    pitchHz: 195,
    language: "en",
    style: "expressive",
    isSystem: true,
    description: "Bright, articulate, expressive voice crafted for interactive learning and storytelling.",
  },
  {
    id: "ayatrisya-vega",
    name: "Ayatrisya Vega",
    gender: "male",
    pitchHz: 128,
    language: "en",
    style: "calm",
    isSystem: true,
    description: "Calm, balanced studio male voice tuned for coding walkthroughs and multilingual speech.",
  },
];

const VOICE_BASE_ENUM = z.enum([
  "ayatrisya-aura",
  "ayatrisya-orion",
  "ayatrisya-aria",
  "ayatrisya-vega",
  "ayatrisya-neural",
  "ayatrisya-professional",
  "ayatrisya-expressive",
]);

const SynthesizeVoiceSchema = z.object({
  text: z.string().min(1, "Text is required for speech synthesis"),
  voice: z.string().min(1).optional().default("ayatrisya-aura"),
  engine: z.enum(["auto", "ayatrisya-model", "neural-hd"]).optional().default("auto"),
  language: z.string().optional().default("en"),
  style: z.string().optional().default("balanced"),
  speed: z.number().min(0.5).max(2.0).optional().default(1.0),
  pitch: z.number().min(0.7).max(1.5).optional().default(1.0),
  phoneticPreprocess: z.boolean().optional().default(true),
});

const CreateProfileSchema = z.object({
  name: z.string().min(2).max(60),
  baseVoice: VOICE_BASE_ENUM.optional().default("ayatrisya-aura"),
  language: z.string().min(2).max(16).optional().default("en"),
  style: z.enum(["balanced", "warm", "professional", "expressive", "calm"]).optional().default("balanced"),
  speed: z.number().min(0.5).max(2.0).optional().default(1.0),
  pitch: z.number().min(0.7).max(1.5).optional().default(1.0),
  consentConfirmed: z.literal(true, {
    errorMap: () => ({ message: "Explicit consent is required to create a custom voice profile." }),
  }),
  authorizedOwner: z.literal(true, {
    errorMap: () => ({ message: "You must confirm authorization to use this voice sample." }),
  }),
  sampleAudioBase64: z.string().optional(),
  sampleMimeType: z.string().optional(),
  isDefault: z.boolean().optional().default(false),
});

const UpdateProfileSchema = z.object({
  name: z.string().min(2).max(60).optional(),
  baseVoice: VOICE_BASE_ENUM.optional(),
  language: z.string().min(2).max(16).optional(),
  style: z.enum(["balanced", "warm", "professional", "expressive", "calm"]).optional(),
  speed: z.number().min(0.5).max(2.0).optional(),
  pitch: z.number().min(0.7).max(1.5).optional(),
  isDefault: z.boolean().optional(),
});

// GET /api/voice/profiles - public discovery
router.get("/voice/profiles", (_req: Request, res: Response) => {
  res.status(200).json({
    defaultProfile: "ayatrisya-aura",
    profiles: SYSTEM_PROFILES,
    customProfiles: [],
    supportedLanguages: ["English (Global & Indian)", "Hindi", "Odia"],
    audioFormats: ["audio/wav (24kHz 16-bit PCM)", "audio/wav (16kHz 16-bit PCM)", "audio/mpeg (Streaming HD)"],
    capabilities: {
      tts: true,
      streamingTts: true,
      customModelName: "AyatrisyaVoiceTransformer",
      customModelCapabilities: ["tts"],
      cloningNote: "Custom voice profiles customize timbre/cadence parameters; zero-shot cloning is not claimed for AyatrisyaVoiceTransformer.",
    },
  });
});

// GET /api/voice/profiles/custom - user's own custom voice profiles (authenticated)
router.get("/voice/profiles/custom", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;
  const customProfiles = listUserVoiceProfiles(uid);
  const userDefault = customProfiles.find((p) => p.isDefault);
  res.status(200).json({
    defaultProfile: userDefault?.id || "ayatrisya-aura",
    customProfiles,
  });
});

// GET /api/voice/status - live worker health & capabilities
router.get("/voice/status", async (_req: Request, res: Response) => {
  const health = await checkVoiceWorkerHealth();
  res.status(200).json({
    ...health,
    metrics: getVoiceGatewayMetrics(),
  });
});

// GET /api/voice/metrics - latency and throughput metrics
router.get("/voice/metrics", (_req: Request, res: Response) => {
  res.status(200).json(getVoiceGatewayMetrics());
});

// POST /api/voice/profiles - create custom voice profile with explicit consent (authenticated)
router.post("/voice/profiles", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;

  const parsed = CreateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid custom voice profile request",
      details: parsed.error.issues.map((i) => i.message),
    });
    return;
  }

  try {
    const profile = createUserVoiceProfile(uid, parsed.data);
    res.status(201).json({ profile });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Could not create voice profile." });
  }
});

// PATCH /api/voice/profiles/:id - rename/update/set default (authenticated)
router.patch("/voice/profiles/:id", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;

  const parsed = UpdateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid voice profile update",
      details: parsed.error.issues.map((i) => i.message),
    });
    return;
  }

  const updated = updateUserVoiceProfile(uid, String(req.params.id), parsed.data);
  if (!updated) {
    res.status(404).json({ error: "Voice profile not found." });
    return;
  }
  res.status(200).json({ profile: updated });
});

// DELETE /api/voice/profiles/:id (authenticated)
router.delete("/voice/profiles/:id", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;

  const removed = deleteUserVoiceProfile(uid, String(req.params.id));
  if (!removed) {
    res.status(404).json({ error: "Voice profile not found." });
    return;
  }
  res.status(200).json({ deleted: true, id: req.params.id });
});

// POST /api/voice/normalize (authenticated)
router.post("/voice/normalize", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;

  const text = req.body?.text;
  if (!text || typeof text !== "string") {
    res.status(400).json({ error: "Text string is required" });
    return;
  }

  const normalized = normalizePhoneticsForSpeech(text);
  res.status(200).json({
    originalText: text,
    normalizedText: normalized,
  });
});

// POST /api/voice/synthesize (authenticated)
router.post("/voice/synthesize", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;

  const parsed = SynthesizeVoiceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid speech synthesis parameters",
      details: parsed.error.issues.map((i) => i.message),
    });
    return;
  }

  try {
    const result = await synthesizeWithGateway({
      ...parsed.data,
      uid,
    });

    res.set({
      "Content-Type": result.mimeType,
      "Content-Length": result.buffer.length.toString(),
      "X-Speech-Engine": result.engine,
      "X-TTFA-Ms": String(result.ttfaMs),
      "Cache-Control": "no-store",
    });

    res.status(200).send(result.buffer);
  } catch (err: any) {
    res.status(err?.message?.includes("unavailable") ? 503 : 500).json({
      error: "Voice synthesis failed",
      message: err?.message,
    });
  }
});

// POST /api/voice/tts/chunk - ultra-light binary single-chunk TTS for low-latency producer-consumer streaming
router.post("/voice/tts/chunk", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;

  const parsed = SynthesizeVoiceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid TTS chunk parameters" });
    return;
  }

  const seq = Number(req.body?.seq ?? 0);
  const turnId = Number(req.body?.turnId ?? 0);

  try {
    const result = await synthesizeWithGateway({
      ...parsed.data,
      uid,
    });

    res.set({
      "Content-Type": result.mimeType,
      "Content-Length": result.buffer.length.toString(),
      "X-Speech-Engine": result.engine,
      "X-TTFA-Ms": String(result.ttfaMs),
      "X-Seq": String(seq),
      "X-Turn-Id": String(turnId),
      "Cache-Control": "no-store",
    });
    res.status(200).send(result.buffer);
  } catch (err: any) {
    res.status(503).json({
      error: "TTS chunk synthesis failed",
      message: err?.message,
    });
  }
});

// POST /api/voice/tts/stream - sentence-chunked NDJSON audio stream (authenticated)
router.post("/voice/tts/stream", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;

  const parsed = SynthesizeVoiceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid streaming synthesis parameters",
      details: parsed.error.issues.map((i) => i.message),
    });
    return;
  }

  const segments = splitSentencesForTts(parsed.data.text);
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Transfer-Encoding", "chunked");

  let aborted = false;
  req.on("close", () => {
    aborted = true;
  });

  try {
    for (let i = 0; i < segments.length; i++) {
      if (aborted) break;
      const chunkResult = await synthesizeWithGateway({
        ...parsed.data,
        text: segments[i],
        uid,
      });
      if (aborted) break;
      const line = JSON.stringify({
        index: i,
        total: segments.length,
        text: segments[i],
        mimeType: chunkResult.mimeType,
        engine: chunkResult.engine,
        ttfaMs: chunkResult.ttfaMs,
        audioBase64: chunkResult.buffer.toString("base64"),
      });
      res.write(line + "\n");
    }
    res.end();
  } catch (err: any) {
    if (!res.headersSent) {
      res.status(503).json({ error: err?.message || "Streaming synthesis failed" });
    } else {
      res.write(JSON.stringify({ error: err?.message || "Streaming interrupted" }) + "\n");
      res.end();
    }
  }
});

// POST /api/voice/stt - honest audio upload transcription (authenticated)
router.post("/voice/stt", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;

  let audioBase64 = "";
  let mimeType = "audio/wav";
  let language: string | undefined;

  if (Buffer.isBuffer(req.body)) {
    audioBase64 = req.body.toString("base64");
  } else if (typeof req.body?.audioBase64 === "string") {
    audioBase64 = req.body.audioBase64;
    mimeType = req.body.mimeType || mimeType;
    language = req.body.language;
  }

  if (!audioBase64 || audioBase64.length < 16) {
    res.status(400).json({ error: "Valid audioBase64 payload is required for transcription." });
    return;
  }

  const result = await transcribeWithGateway(audioBase64, mimeType, language);
  if (!result.ok) {
    res.status(result.status).json({
      error: "server_stt_unavailable",
      message: result.error,
      success: false,
    });
    return;
  }

  res.status(200).json({
    text: result.text,
    engine: result.engine,
    success: true,
  });
});

export default router;
