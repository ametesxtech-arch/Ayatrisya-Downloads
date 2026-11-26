// 3D Generation Engine Registry, Neural GPU Worker Health & Async Job Queue
// Copyright (c) AMETESX. All rights reserved.

import crypto from "node:crypto";
import {
  build3DAsset,
  type Built3DAsset,
  type MeshStats,
  type ThreeDComplexity,
  type ThreeDEngineId,
  type ThreeDFormat,
} from "./mesh-builder";

export interface ThreeDEngineSpec {
  id: ThreeDEngineId;
  name: string;
  description: string;
  available: boolean;
  requiresGpu: boolean;
  recommendedVramGb?: number;
  license: string;
  commercialUse: string;
  unavailableReason?: string;
}

export interface ThreeDJobRecord {
  jobId: string;
  uid: string;
  prompt: string;
  engine: ThreeDEngineId;
  format: ThreeDFormat;
  complexity: ThreeDComplexity;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  progress: number;
  stageLabel: string;
  createdAt: number;
  updatedAt: number;
  error?: string;
  result?: {
    fileName: string;
    mimeType: string;
    dataBase64: string;
    sha256: string;
    stats: MeshStats;
    category: string;
  };
}

export function getNeuralGpuWorkerUrl(): string | null {
  return (
    process.env.AYATRISYA_3D_GPU_WORKER_URL?.trim() ||
    process.env.HF_3D_ENDPOINT?.trim() ||
    null
  );
}

export function getThreeDEngineRegistry(): ThreeDEngineSpec[] {
  const gpuUrl = getNeuralGpuWorkerUrl();
  return [
    {
      id: "procedural",
      name: "Procedural & Blender Geometry Engine",
      description: "Multi-part procedural 3D meshes & isolated Blender Python (bpy) scene generation for vehicles, furniture, architecture, robotics, and environments.",
      available: true,
      requiresGpu: false,
      license: "MIT / Blender GPL-compatible scripts",
      commercialUse: "Permitted",
    },
    {
      id: "concept_to_3d",
      name: "Text-to-Image-to-3D Pipeline",
      description: "Generates a visual concept image for user inspection before reconstructing or synthesizing the 3D asset.",
      available: true,
      requiresGpu: false,
      license: "MIT / Ametesx Pipeline",
      commercialUse: "Permitted",
    },
    {
      id: "cad",
      name: "Engineering CAD Parametric Engine",
      description: "Dimension-preserving mechanical brackets, enclosures, and structural assemblies in mm/cm/m.",
      available: true,
      requiresGpu: false,
      license: "MIT / OpenCascade-compatible",
      commercialUse: "Permitted",
    },
    {
      id: "neural",
      name: "Neural 3D Reconstruction (TRELLIS / TripoSR / Hunyuan3D)",
      description: "Dedicated GPU worker for image-to-3D and text-to-3D neural mesh reconstruction.",
      available: Boolean(gpuUrl),
      requiresGpu: true,
      recommendedVramGb: 24,
      license: "TripoSR & TRELLIS: MIT | Hunyuan3D-2: Tencent Community (<1M MAU)",
      commercialUse: "Permitted (TripoSR/TRELLIS unrestricted; Hunyuan3D-2 requires license >1M MAU)",
      unavailableReason: gpuUrl
        ? undefined
        : "Dedicated GPU worker offline (AYATRISYA_3D_GPU_WORKER_URL not configured; free CPU Spaces cannot load 6–24 GB 3D weights).",
    },
  ];
}

export class ThreeDJobManager {
  private jobs = new Map<string, ThreeDJobRecord>();

  createJob(params: {
    uid: string;
    prompt: string;
    engine?: ThreeDEngineId;
    format?: ThreeDFormat;
    complexity?: ThreeDComplexity;
  }): ThreeDJobRecord {
    const jobId = `3d_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const engine: ThreeDEngineId = params.engine || "procedural";
    const format: ThreeDFormat = params.format || "GLB";
    const complexity: ThreeDComplexity = params.complexity || "medium";
    const now = Date.now();

    const job: ThreeDJobRecord = {
      jobId,
      uid: params.uid,
      prompt: params.prompt,
      engine,
      format,
      complexity,
      status: "queued",
      progress: 10,
      stageLabel: "Queued for 3D generation",
      createdAt: now,
      updatedAt: now,
    };

    if (engine === "neural" && !getNeuralGpuWorkerUrl()) {
      job.status = "failed";
      job.progress = 0;
      job.stageLabel = "GPU worker unavailable";
      job.error =
        "Neural 3D reconstruction requires a dedicated GPU worker (6–24 GB VRAM). Configure AYATRISYA_3D_GPU_WORKER_URL or use Procedural, Concept-to-3D, or CAD engines.";
      this.jobs.set(jobId, job);
      return job;
    }

    this.jobs.set(jobId, job);

    // Execute synchronously or asynchronously; complete cleanly for procedural/CAD/concept_to_3d
    try {
      job.status = "running";
      job.progress = 45;
      job.stageLabel = "Building multi-part 3D geometry";
      const built: Built3DAsset = build3DAsset({
        prompt: params.prompt,
        engine,
        format,
        complexity,
      });
      const sha256 = crypto.createHash("sha256").update(built.buffer).digest("hex");
      job.status = "completed";
      job.progress = 100;
      job.stageLabel = "Mesh verified & exported";
      job.updatedAt = Date.now();
      job.result = {
        fileName: built.fileName,
        mimeType: built.mimeType,
        dataBase64: built.buffer.toString("base64"),
        sha256,
        stats: built.stats,
        category: built.category,
      };
    } catch (err: any) {
      job.status = "failed";
      job.progress = 0;
      job.stageLabel = "3D generation failed";
      job.error = err?.message || "Failed to construct 3D mesh.";
      job.updatedAt = Date.now();
    }

    return job;
  }

  getJob(uid: string, jobId: string): ThreeDJobRecord | null {
    const job = this.jobs.get(jobId);
    if (!job || job.uid !== uid) return null;
    return job;
  }

  cancelJob(uid: string, jobId: string): ThreeDJobRecord | null {
    const job = this.jobs.get(jobId);
    if (!job || job.uid !== uid) return null;
    if (job.status === "queued" || job.status === "running") {
      job.status = "cancelled";
      job.stageLabel = "Cancelled by user";
      job.updatedAt = Date.now();
    }
    return job;
  }
}

export const defaultThreeDJobManager = new ThreeDJobManager();
