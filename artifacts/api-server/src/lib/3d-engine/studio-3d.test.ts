import { describe, it, expect } from "vitest";
import { build3DAsset } from "./mesh-builder";
import { ThreeDJobManager, getThreeDEngineRegistry } from "./registry";

describe("Ayatrisya Text-to-3D Studio — Procedural, CAD, Neural & Export Acceptance Tests", () => {
  it("1. Generates a valid GLB cube", () => {
    const asset = build3DAsset({ prompt: "Create a cube", format: "GLB", engine: "procedural" });
    expect(asset.buffer.subarray(0, 4).toString("ascii")).toBe("glTF");
    expect(asset.buffer.readUInt32LE(4)).toBe(2);
    expect(asset.buffer.readUInt32LE(8)).toBe(asset.buffer.length);
    expect(asset.stats.triangleCount).toBe(12);
  });

  it("2. Generates a multi-part detailed office chair", () => {
    const asset = build3DAsset({ prompt: "Create a realistic office chair", format: "GLB", engine: "procedural" });
    expect(asset.category).toBe("furniture_chair");
    expect(asset.stats.partCount).toBeGreaterThanOrEqual(6);
    expect(asset.stats.partNames).toContain("SeatCushion");
    expect(asset.stats.partNames).toContain("Backrest");
  });

  it("3. Generates a multi-part red sports car", () => {
    const asset = build3DAsset({ prompt: "Create a realistic red sports car", format: "GLB", engine: "procedural" });
    expect(asset.category).toBe("vehicle_sports_car");
    expect(asset.stats.partCount).toBeGreaterThanOrEqual(10);
    expect(asset.stats.partNames).toContain("LowerChassis");
    expect(asset.stats.partNames).toContain("RearSpoiler");
  });

  it("4. Generates a two-storey house/building", () => {
    const asset = build3DAsset({ prompt: "Create a modern two-storey house", format: "GLB", engine: "procedural" });
    expect(asset.category).toBe("architecture_house");
    expect(asset.stats.partNames).toContain("GroundFloor");
    expect(asset.stats.partNames).toContain("SecondFloor");
    expect(asset.stats.partNames).toContain("RoofSlab");
  });

  it("5. Generates a mechanical bracket with exact CAD dimensions (120x60x80mm)", () => {
    const asset = build3DAsset({
      prompt: "Mechanical bracket 120x60x80mm",
      format: "STL",
      engine: "cad",
    });
    expect(asset.category).toBe("cad_bracket");
    expect(asset.stats.dimensions.unit).toBe("mm");
    expect(asset.stats.dimensions.width).toBeCloseTo(120, 0);
    expect(asset.stats.dimensions.height).toBeCloseTo(60, 0);
    // Validate binary STL length = 84 + 50 * triangleCount
    const triCount = asset.buffer.readUInt32LE(80);
    expect(triCount).toBe(asset.stats.triangleCount);
    expect(asset.buffer.length).toBe(84 + triCount * 50);
  });

  it("6. Exports valid GLTF, OBJ, and PLY formats", () => {
    const gltf = build3DAsset({ prompt: "Create a robotic arm", format: "GLTF" });
    const parsed = JSON.parse(gltf.buffer.toString("utf8"));
    expect(parsed.asset.version).toBe("2.0");

    const obj = build3DAsset({ prompt: "Create a low-poly forest environment", format: "OBJ" });
    const objText = obj.buffer.toString("utf8");
    expect(objText).toContain("o ForestTerrain");
    expect(objText).toContain("\nv ");
    expect(objText).toContain("\nf ");

    const ply = build3DAsset({ prompt: "Create a cube", format: "PLY" });
    const plyText = ply.buffer.toString("utf8");
    expect(plyText.startsWith("ply\nformat ascii 1.0")).toBe(true);
    expect(plyText).toContain("end_header");
  });

  it("7. Neural GPU job reports unavailable GPU capacity honestly & JobManager isolates jobs by uid", () => {
    const registry = getThreeDEngineRegistry();
    const neural = registry.find((e) => e.id === "neural");
    expect(neural?.requiresGpu).toBe(true);
    expect(neural?.available).toBe(false);

    const mgr = new ThreeDJobManager();
    const failedJob = mgr.createJob({ uid: "user-1", prompt: "character", engine: "neural" });
    expect(failedJob.status).toBe("failed");
    expect(failedJob.error).toMatch(/GPU worker/i);

    const okJob = mgr.createJob({ uid: "user-1", prompt: "sports car", engine: "procedural", format: "GLB" });
    expect(okJob.status).toBe("completed");
    expect(mgr.getJob("user-2", okJob.jobId)).toBeNull();
  });
});
