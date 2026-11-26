// Real glTF 2.0 Binary (GLB) & Multi-Format 3D Model Generator for Ayatrisya AI
// Parent Company: Ametesx

import { build3DAsset } from "./3d-engine/mesh-builder";

export function generateProceduralGlb(prompt: string): Buffer {
  return build3DAsset({ prompt, format: "GLB", engine: "procedural" }).buffer;
}
