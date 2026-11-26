// Google Gemini / Imagen 3 Image Generation Provider (Stage 3)
// Copyright (c) AMETESX. All rights reserved.

import { validateImageBuffer } from "../cloudflare-image";
import type { ImageGenerationResult } from "./ayatrisya-model";

export class GeminiImageProvider {
  static readonly MODEL_ID = "imagen-3.0-generate-002";
  private apiKey: string | null = null;

  constructor() {
    this.apiKey =
      process.env.GEMINI_IMAGE_API_KEY?.trim() ||
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.GOOGLE_API_KEY?.trim() ||
      null;
  }

  isConfigured(): boolean {
    return this.apiKey !== null;
  }

  async generate(data: {
    prompt: string;
    aspectRatio?: string;
    format?: "PNG" | "JPEG";
    referenceImages?: Array<{ dataBase64: string; mimeType: string }>;
  }): Promise<ImageGenerationResult> {
    if (!this.apiKey) {
      throw new Error("GEMINI_API_KEY is not configured on the server.");
    }

    const prompt = data.prompt.trim();
    if (!prompt) {
      throw new Error("Prompt cannot be empty for Gemini image generation.");
    }

    const hasReferences = Array.isArray(data.referenceImages) && data.referenceImages.length > 0;

    // When reference images are provided (image editing), never send to text-only Imagen :predict.
    // Route directly to Gemini multimodal native image generation/editing.
    if (hasReferences) {
      const nativeModels = ["gemini-2.5-flash-image", "gemini-2.0-flash-exp-image-generation"];
      for (const nativeModel of nativeModels) {
        try {
          const nativeEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${nativeModel}:generateContent?key=${this.apiKey}`;
          const partsPayload: Array<Record<string, unknown>> = [
            ...data.referenceImages!.slice(0, 4).map((ref) => ({
              inlineData: {
                mimeType: ref.mimeType || "image/png",
                data: ref.dataBase64,
              },
            })),
            { text: prompt },
          ];
          const nativeRes = await fetch(nativeEndpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: partsPayload }],
              generationConfig: { responseModalities: ["IMAGE", "TEXT"] },
            }),
            signal: AbortSignal.timeout(45000),
          });
          if (!nativeRes.ok) continue;
          const nativeJson = (await nativeRes.json()) as any;
          const parts = nativeJson?.candidates?.[0]?.content?.parts || [];
          for (const part of parts) {
            const inline = part?.inlineData || part?.inline_data;
            if (inline?.data && typeof inline.data === "string") {
              const buf = Buffer.from(inline.data, "base64");
              const val = validateImageBuffer(buf);
              if (val.valid) {
                return {
                  fileName: `gemini-edit-${Date.now()}${val.ext}`,
                  mimeType: val.mimeType!,
                  dataBase64: inline.data,
                  provider: "gemini",
                  model: nativeModel,
                  stage: 3,
                  fallbackUsed: true,
                };
              }
            }
          }
        } catch {}
      }
      throw new Error("Gemini image editing failed across multimodal image models.");
    }

    // Map aspect ratios to Imagen supported values: "1:1", "3:4", "4:3", "9:16", "16:9"
    let aspect = "1:1";
    if (data.aspectRatio) {
      const allowed = ["1:1", "3:4", "4:3", "9:16", "16:9"];
      if (allowed.includes(data.aspectRatio)) {
        aspect = data.aspectRatio;
      }
    }

    const outputMimeType = data.format === "PNG" ? "image/png" : "image/jpeg";

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GeminiImageProvider.MODEL_ID}:predict?key=${this.apiKey}`;
    const payload = {
      instances: [{ prompt }],
      parameters: {
        sampleCount: 1,
        aspectRatio: aspect,
        outputMimeType,
      },
    };

    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(35000),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");

      // Safety block check
      if (/safety|block|prohibited|harm/i.test(errorText)) {
        const safetyErr = new Error(`Gemini Imagen safety refusal: Prompt triggered content safety filters.`);
        (safetyErr as any).isSafetyRefusal = true;
        throw safetyErr;
      }

      // Fallback to Gemini Native Image Generation (:generateContent) if Imagen 3 is unavailable
      const nativeModels = ["gemini-2.5-flash-image", "gemini-2.0-flash-exp-image-generation"];
      for (const nativeModel of nativeModels) {
        try {
          const nativeEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${nativeModel}:generateContent?key=${this.apiKey}`;
          const nativeRes = await fetch(nativeEndpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseModalities: ["IMAGE", "TEXT"] },
            }),
            signal: AbortSignal.timeout(40000),
          });
          if (!nativeRes.ok) continue;
          const nativeJson = (await nativeRes.json()) as any;
          const parts = nativeJson?.candidates?.[0]?.content?.parts || [];
          for (const part of parts) {
            const inline = part?.inlineData || part?.inline_data;
            if (inline?.data && typeof inline.data === "string") {
              const buf = Buffer.from(inline.data, "base64");
              const val = validateImageBuffer(buf);
              if (val.valid) {
                return {
                  fileName: `gemini-vision-${Date.now()}${val.ext}`,
                  mimeType: val.mimeType!,
                  dataBase64: inline.data,
                  provider: "gemini",
                  model: nativeModel,
                  stage: 3,
                  fallbackUsed: true,
                };
              }
            }
          }
        } catch {}
      }

      if (response.status === 404) {
        throw new Error(
          `Gemini image model (${GeminiImageProvider.MODEL_ID}) is unavailable or not accessible with the current API key/region.`
        );
      }

      throw new Error(`Gemini image generation HTTP ${response.status}: ${errorText.slice(0, 150)}`);
    }

    const json = (await response.json()) as any;

    // Check safety attributes in predictions
    if (json.predictions?.[0]?.safetyAttributes?.blocked) {
      const safetyErr = new Error("Gemini Imagen safety refusal: Generation was blocked by safety filters.");
      (safetyErr as any).isSafetyRefusal = true;
      throw safetyErr;
    }

    const base64Bytes = json.predictions?.[0]?.bytesBase64Encoded;
    if (!base64Bytes || typeof base64Bytes !== "string") {
      throw new Error("Gemini returned invalid or empty image prediction payload.");
    }

    const buf = Buffer.from(base64Bytes, "base64");
    const val = validateImageBuffer(buf);
    if (!val.valid) {
      throw new Error(val.error || "Gemini prediction data could not be validated as an image.");
    }

    return {
      fileName: `gemini-imagen-${Date.now()}${val.ext}`,
      mimeType: val.mimeType!,
      dataBase64: base64Bytes,
      provider: "gemini",
      model: GeminiImageProvider.MODEL_ID,
      stage: 3,
      fallbackUsed: true,
    };
  }
}

