// Cloudflare Workers AI Image Generation Provider (Stage 4 - Final Fallback)
// Copyright (c) AMETESX. All rights reserved.

import {
  getCloudflareConfig,
  isCloudflareConfigured,
  validateImageBuffer,
  CLOUDFLARE_PRIMARY_IMAGE_MODEL,
  CLOUDFLARE_FALLBACK_IMAGE_MODELS,
} from "../cloudflare-image";
import type { ImageGenerationResult } from "./ayatrisya-model";

export const CLOUDFLARE_FLUX2_MODELS = [
  "@cf/black-forest-labs/flux-2-klein-9b",
  "@cf/black-forest-labs/flux-2-klein-4b",
  "@cf/black-forest-labs/flux-2-dev",
];

export class CloudflareImageProvider {
  isConfigured(): boolean {
    return isCloudflareConfigured();
  }

  async generate(data: {
    prompt: string;
    aspectRatio?: string;
    width?: number;
    height?: number;
    seed?: number;
    format?: "PNG" | "JPEG";
    referenceImages?: Array<{ dataBase64: string; mimeType: string }>;
  }): Promise<ImageGenerationResult> {
    const config = getCloudflareConfig();
    if (!config) {
      throw new Error(
        "Cloudflare Workers AI credentials are not configured. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN."
      );
    }

    const prompt = data.prompt.trim();
    if (!prompt) {
      throw new Error("Prompt cannot be empty for Cloudflare image generation.");
    }

    const hasReferences = Array.isArray(data.referenceImages) && data.referenceImages.length > 0;
    // When editing / using reference images, only FLUX.2 multipart models support input images
    const modelsToTry = hasReferences
      ? CLOUDFLARE_FLUX2_MODELS
      : [
          ...CLOUDFLARE_FLUX2_MODELS,
          CLOUDFLARE_PRIMARY_IMAGE_MODEL,
          ...CLOUDFLARE_FALLBACK_IMAGE_MODELS,
        ];
    let lastError = "";

    for (const model of modelsToTry) {
      try {
        const endpoint = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/ai/run/${model}`;
        const isFlux2 = model.includes("flux-2-");

        let response: Response;
        if (isFlux2) {
          const form = new FormData();
          form.append("prompt", prompt);
          if (data.width) form.append("width", String(data.width));
          if (data.height) form.append("height", String(data.height));
          if (data.seed !== undefined) form.append("seed", String(data.seed));
          if (model.includes("flux-2-dev")) form.append("steps", "25");
          if (hasReferences) {
            data.referenceImages!.slice(0, 4).forEach((ref, idx) => {
              const raw = Buffer.from(ref.dataBase64, "base64");
              const blob = new Blob([raw], { type: ref.mimeType || "image/png" });
              form.append(`input_image_${idx}`, blob, `ref_${idx}.png`);
            });
          }
          response = await fetch(endpoint, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${config.apiToken}`,
              Accept: "image/png, image/jpeg, application/json",
            },
            body: form,
            signal: AbortSignal.timeout(45000),
          });
        } else {
          const bodyPayload: Record<string, any> = { prompt };
          if (data.width) bodyPayload.width = data.width;
          if (data.height) bodyPayload.height = data.height;
          if (data.seed !== undefined) bodyPayload.seed = data.seed;
          if (model.includes("flux-1-schnell")) {
            bodyPayload.steps = 8;
          } else if (model.includes("stable-diffusion")) {
            bodyPayload.num_steps = 20;
            bodyPayload.guidance = 7.5;
          }
          response = await fetch(endpoint, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${config.apiToken}`,
              "Content-Type": "application/json",
              Accept: "image/png, image/jpeg, application/json",
            },
            body: JSON.stringify(bodyPayload),
            signal: AbortSignal.timeout(35000),
          });
        }

        if (response.status === 429) {
          const errJson = (await response.json().catch(() => ({}))) as any;
          const cfMsg = errJson?.errors?.[0]?.message || "";
          const quotaErr = new Error(
            `Cloudflare Workers AI daily quota exceeded or rate limit reached (10,000 free Neurons/day limit reached). Cloudflare free tier resets at 00:00 UTC. ${cfMsg}`.trim()
          );
          (quotaErr as any).status = 429;
          (quotaErr as any).isRateLimit = true;
          throw quotaErr;
        }

        const contentType = response.headers.get("content-type") || "";
        let buffer: Buffer;

        if (contentType.startsWith("image/")) {
          const arrayBuffer = await response.arrayBuffer();
          buffer = Buffer.from(arrayBuffer);
        } else {
          const json = (await response.json()) as any;
          if (json.result?.image) {
            buffer = Buffer.from(json.result.image, "base64");
          } else if (json.image) {
            buffer = Buffer.from(json.image, "base64");
          } else {
            lastError = `Cloudflare ${model} returned unexpected JSON structure.`;
            continue;
          }
        }

        const validation = validateImageBuffer(buffer);
        if (!validation.valid) {
          lastError = `Cloudflare ${model} returned invalid image: ${validation.error}`;
          continue;
        }

        return {
          fileName: `cf-${Date.now()}${validation.ext}`,
          mimeType: validation.mimeType!,
          dataBase64: buffer.toString("base64"),
          provider: "cloudflare",
          model,
          stage: 4,
          fallbackUsed: true,
        };
      } catch (err: any) {
        if (err.isSafetyRefusal || err.isRateLimit) throw err;
        lastError = err?.message || String(err);
      }
    }

    throw new Error(`Cloudflare Workers AI generation failed: ${lastError || "All candidate models failed."}`);
  }
}
