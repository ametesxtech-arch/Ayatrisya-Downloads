import { Router, type Request, type Response, type IRouter } from "express";
import { verifiedFirebaseUid } from "../lib/firebase-auth";
import {
  defaultThreeDJobManager,
  getThreeDEngineRegistry,
} from "../lib/3d-engine/registry";
import type { ThreeDComplexity, ThreeDEngineId, ThreeDFormat } from "../lib/3d-engine/mesh-builder";

const router: IRouter = Router();

const authMessages = {
  missing: "Sign in to Ayatrisya to use 3D Studio.",
  unavailable: "Authentication service is not configured.",
  invalid: "Your sign-in session expired. Sign in again to continue.",
};

router.get("/model/3d/engines", async (_req: Request, res: Response) => {
  res.status(200).json({ engines: getThreeDEngineRegistry() });
});

router.post("/model/3d/generate", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;

  const { prompt, engine, format, complexity } = req.body || {};
  if (typeof prompt !== "string" || !prompt.trim()) {
    res.status(400).json({ error: "A non-empty 3D prompt is required." });
    return;
  }

  const allowedEngines: ThreeDEngineId[] = ["procedural", "neural", "concept_to_3d", "cad"];
  const allowedFormats: ThreeDFormat[] = ["GLB", "GLTF", "OBJ", "STL", "PLY"];
  const allowedComplexity: ThreeDComplexity[] = ["low", "medium", "high"];

  const job = defaultThreeDJobManager.createJob({
    uid,
    prompt: prompt.trim(),
    engine: allowedEngines.includes(engine) ? engine : "procedural",
    format: allowedFormats.includes(format) ? format : "GLB",
    complexity: allowedComplexity.includes(complexity) ? complexity : "medium",
  });

  if (job.status === "failed") {
    res.status(503).json({
      jobId: job.jobId,
      status: job.status,
      error: job.error || "3D generation failed.",
    });
    return;
  }

  res.status(200).json({
    jobId: job.jobId,
    status: job.status,
    progress: job.progress,
    stageLabel: job.stageLabel,
    engine: job.engine,
    format: job.format,
    ...job.result,
  });
});

router.get("/model/3d/jobs/:jobId", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;
  const job = defaultThreeDJobManager.getJob(uid, String(req.params.jobId || ""));
  if (!job) {
    res.status(404).json({ error: "3D job not found." });
    return;
  }
  res.status(200).json(job);
});

router.post("/model/3d/jobs/:jobId/cancel", async (req: Request, res: Response) => {
  const uid = await verifiedFirebaseUid(req, res, authMessages);
  if (!uid) return;
  const job = defaultThreeDJobManager.cancelJob(uid, String(req.params.jobId || ""));
  if (!job) {
    res.status(404).json({ error: "3D job not found." });
    return;
  }
  res.status(200).json(job);
});

export default router;
