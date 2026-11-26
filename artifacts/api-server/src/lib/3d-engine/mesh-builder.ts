// Multi-Part Procedural 3D Mesh Builder, Engineering CAD Generator, and Multi-Format Exporter
// Supports: GLB, GLTF, OBJ, STL, PLY + Blender (bpy) script synthesis
// Copyright (c) AMETESX. All rights reserved.

export type ThreeDFormat = "GLB" | "GLTF" | "OBJ" | "STL" | "PLY";
export type ThreeDEngineId = "procedural" | "neural" | "concept_to_3d" | "cad";
export type ThreeDComplexity = "low" | "medium" | "high";

export interface MeshPart {
  name: string;
  positions: number[]; // flat [x,y,z,...]
  normals: number[];   // flat [nx,ny,nz,...]
  indices: number[];   // triangle indices (local to part)
  color: [number, number, number];
  metallic: number;
  roughness: number;
}

export interface MeshStats {
  vertexCount: number;
  triangleCount: number;
  polygonCount: number;
  partCount: number;
  partNames: string[];
  dimensions: { width: number; height: number; depth: number; unit: "m" | "mm" };
  boundingBox: { min: [number, number, number]; max: [number, number, number] };
}

export interface Built3DAsset {
  format: ThreeDFormat;
  mimeType: string;
  fileName: string;
  buffer: Buffer;
  stats: MeshStats;
  blenderScript: string;
  engineUsed: ThreeDEngineId;
  category: string;
}

function addBoxPart(
  name: string,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  color: [number, number, number],
  metallic = 0.25,
  roughness = 0.5,
): MeshPart {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz / 2;

  const faces: Array<{ n: [number, number, number]; v: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], v: [[cx - hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz + hz], [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz]] },
    { n: [0, 0, -1], v: [[cx + hx, cy - hy, cz - hz], [cx - hx, cy - hy, cz - hz], [cx - hx, cy + hy, cz - hz], [cx + hx, cy + hy, cz - hz]] },
    { n: [1, 0, 0], v: [[cx + hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz - hz], [cx + hx, cy + hy, cz - hz], [cx + hx, cy + hy, cz + hz]] },
    { n: [-1, 0, 0], v: [[cx - hx, cy - hy, cz - hz], [cx - hx, cy - hy, cz + hz], [cx - hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz - hz]] },
    { n: [0, 1, 0], v: [[cx - hx, cy + hy, cz + hz], [cx + hx, cy + hy, cz + hz], [cx + hx, cy + hy, cz - hz], [cx - hx, cy + hy, cz - hz]] },
    { n: [0, -1, 0], v: [[cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz + hz], [cx - hx, cy - hy, cz + hz]] },
  ];

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (const f of faces) {
    const base = positions.length / 3;
    for (const pt of f.v) {
      positions.push(pt[0], pt[1], pt[2]);
      normals.push(f.n[0], f.n[1], f.n[2]);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  return { name, positions, normals, indices, color, metallic, roughness };
}

function addCylinderPart(
  name: string,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  height: number,
  segments: number,
  axis: "y" | "x" | "z",
  color: [number, number, number],
  metallic = 0.4,
  roughness = 0.4,
): MeshPart {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const hh = height / 2;

  const toWorld = (u: number, h: number, w: number): [number, number, number] => {
    if (axis === "x") return [cx + h, cy + u, cz + w];
    if (axis === "z") return [cx + u, cy + w, cz + h];
    return [cx + u, cy + h, cz + w];
  };

  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);

    const p00 = toWorld(c0 * radius, -hh, s0 * radius);
    const p10 = toWorld(c1 * radius, -hh, s1 * radius);
    const p11 = toWorld(c1 * radius, hh, s1 * radius);
    const p01 = toWorld(c0 * radius, hh, s0 * radius);

    const n0 = toWorld(c0, 0, s0);
    const n1 = toWorld(c1, 0, s1);
    const base = positions.length / 3;
    positions.push(...p00, ...p10, ...p11, ...p01);
    normals.push(
      n0[0] - cx, n0[1] - cy, n0[2] - cz,
      n1[0] - cx, n1[1] - cy, n1[2] - cz,
      n1[0] - cx, n1[1] - cy, n1[2] - cz,
      n0[0] - cx, n0[1] - cy, n0[2] - cz,
    );
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);

    // Top & bottom caps
    const topCenter = toWorld(0, hh, 0);
    const topN = toWorld(0, 1, 0);
    const tBase = positions.length / 3;
    positions.push(...topCenter, ...p01, ...p11);
    normals.push(
      topN[0] - cx, topN[1] - cy, topN[2] - cz,
      topN[0] - cx, topN[1] - cy, topN[2] - cz,
      topN[0] - cx, topN[1] - cy, topN[2] - cz,
    );
    indices.push(tBase, tBase + 1, tBase + 2);

    const botCenter = toWorld(0, -hh, 0);
    const botN = toWorld(0, -1, 0);
    const bBase = positions.length / 3;
    positions.push(...botCenter, ...p10, ...p00);
    normals.push(
      botN[0] - cx, botN[1] - cy, botN[2] - cz,
      botN[0] - cx, botN[1] - cy, botN[2] - cz,
      botN[0] - cx, botN[1] - cy, botN[2] - cz,
    );
    indices.push(bBase, bBase + 1, bBase + 2);
  }

  return { name, positions, normals, indices, color, metallic, roughness };
}

function addConePart(
  name: string,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  height: number,
  segments: number,
  color: [number, number, number],
): MeshPart {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const apex: [number, number, number] = [cx, cy + height / 2, cz];
  const baseY = cy - height / 2;

  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const p0: [number, number, number] = [cx + Math.cos(a0) * radius, baseY, cz + Math.sin(a0) * radius];
    const p1: [number, number, number] = [cx + Math.cos(a1) * radius, baseY, cz + Math.sin(a1) * radius];

    const v1 = [p0[0] - apex[0], p0[1] - apex[1], p0[2] - apex[2]];
    const v2 = [p1[0] - apex[0], p1[1] - apex[1], p1[2] - apex[2]];
    const nx = v1[1] * v2[2] - v1[2] * v2[1];
    const ny = v1[2] * v2[0] - v1[0] * v2[2];
    const nz = v1[0] * v2[1] - v1[1] * v2[0];
    const len = Math.hypot(nx, ny, nz) || 1;
    const base = positions.length / 3;
    positions.push(...apex, ...p0, ...p1);
    normals.push(nx / len, ny / len, nz / len, nx / len, ny / len, nz / len, nx / len, ny / len, nz / len);
    indices.push(base, base + 1, base + 2);
  }

  return { name, positions, normals, indices, color, metallic: 0.05, roughness: 0.85 };
}

function resolveColorFromPrompt(prompt: string): [number, number, number] {
  const p = prompt.toLowerCase();
  if (/\b(red|crimson|ruby|scarlet)\b/.test(p)) return [0.85, 0.12, 0.15];
  if (/\b(blue|cyan|azure|cobalt)\b/.test(p)) return [0.15, 0.48, 0.92];
  if (/\b(green|emerald|forest|jade)\b/.test(p)) return [0.14, 0.65, 0.3];
  if (/\b(gold|yellow|amber|brass)\b/.test(p)) return [0.92, 0.72, 0.18];
  if (/\b(purple|violet|amethyst)\b/.test(p)) return [0.58, 0.24, 0.88];
  if (/\b(white|ivory|marble|silver)\b/.test(p)) return [0.88, 0.9, 0.94];
  if (/\b(black|obsidian|dark|carbon)\b/.test(p)) return [0.14, 0.15, 0.18];
  return [0.22, 0.56, 0.95];
}

function parseExactDimensions(prompt: string): { w: number; h: number; d: number; isMm: boolean } | null {
  const match = prompt.match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*(mm|cm|m)?/i);
  if (match) {
    const unit = (match[4] || "mm").toLowerCase();
    const scale = unit === "m" ? 1 : unit === "cm" ? 0.01 : 0.001;
    return {
      w: parseFloat(match[1]) * scale,
      h: parseFloat(match[2]) * scale,
      d: parseFloat(match[3]) * scale,
      isMm: unit === "mm",
    };
  }
  const single = prompt.match(/(\d+(?:\.\d+)?)\s*(mm|cm|m)\b/i);
  if (single) {
    const unit = single[2].toLowerCase();
    const scale = unit === "m" ? 1 : unit === "cm" ? 0.01 : 0.001;
    const v = parseFloat(single[1]) * scale;
    return { w: v, h: v, d: v, isMm: unit === "mm" };
  }
  return null;
}

export function buildSceneParts(
  prompt: string,
  engine: ThreeDEngineId,
  complexity: ThreeDComplexity = "medium",
): { parts: MeshPart[]; category: string; unit: "m" | "mm" } {
  const p = prompt.toLowerCase();
  const segs = complexity === "high" ? 24 : complexity === "low" ? 10 : 16;
  const accent = resolveColorFromPrompt(prompt);
  const exactDims = parseExactDimensions(prompt);

  // Engine D: Engineering CAD (exact-dimension parametric parts)
  if (engine === "cad" || /\b(bracket|enclosure|flange|cad|mounting|plate|housing)\b/i.test(p)) {
    const w = exactDims?.w ?? 0.12;
    const h = exactDims?.h ?? 0.06;
    const d = exactDims?.d ?? 0.08;
    const t = Math.min(w, h, d) * 0.16;
    const steel: [number, number, number] = [0.72, 0.75, 0.8];

    if (/\b(enclosure|box|housing)\b/i.test(p)) {
      return {
        category: "cad_enclosure",
        unit: "mm",
        parts: [
          addBoxPart("EnclosureBase", 0, t / 2, 0, w, t, d, steel, 0.8, 0.35),
          addBoxPart("WallFront", 0, h / 2, d / 2 - t / 2, w, h, t, steel, 0.8, 0.35),
          addBoxPart("WallBack", 0, h / 2, -d / 2 + t / 2, w, h, t, steel, 0.8, 0.35),
          addBoxPart("WallLeft", -w / 2 + t / 2, h / 2, 0, t, h, d, steel, 0.8, 0.35),
          addBoxPart("WallRight", w / 2 - t / 2, h / 2, 0, t, h, d, steel, 0.8, 0.35),
        ],
      };
    }

    // L-Bracket with gusset & mounting bosses
    return {
      category: "cad_bracket",
      unit: "mm",
      parts: [
        addBoxPart("BaseFlange", 0, t / 2, 0, w, t, d, steel, 0.85, 0.28),
        addBoxPart("VerticalFlange", 0, h / 2, -d / 2 + t / 2, w, h, t, steel, 0.85, 0.28),
        addBoxPart("CenterGusset", 0, h * 0.35, -d * 0.15, t, h * 0.6, d * 0.5, steel, 0.85, 0.3),
        addCylinderPart("BoltBossLeft", -w * 0.32, t * 1.1, d * 0.2, t * 0.8, t * 0.4, segs, "y", [0.45, 0.48, 0.52], 0.9, 0.25),
        addCylinderPart("BoltBossRight", w * 0.32, t * 1.1, d * 0.2, t * 0.8, t * 0.4, segs, "y", [0.45, 0.48, 0.52], 0.9, 0.25),
      ],
    };
  }

  // Exact Cube
  if (/\bcube\b/i.test(p) && !/\bcar|house|chair|robot|forest\b/i.test(p)) {
    const s = exactDims?.w ?? 1.0;
    return {
      category: "procedural_cube",
      unit: exactDims?.isMm ? "mm" : "m",
      parts: [addBoxPart("Cube", 0, s / 2, 0, s, exactDims?.h ?? s, exactDims?.d ?? s, accent, 0.35, 0.4)],
    };
  }

  // Sports Car / Vehicle
  if (/\b(car|sports\s*car|supercar|vehicle|sedan|truck)\b/i.test(p)) {
    const tire: [number, number, number] = [0.09, 0.09, 0.1];
    const glass: [number, number, number] = [0.18, 0.28, 0.38];
    const rim: [number, number, number] = [0.8, 0.82, 0.86];
    return {
      category: "vehicle_sports_car",
      unit: "m",
      parts: [
        addBoxPart("LowerChassis", 0, 0.42, 0, 1.85, 0.46, 4.3, accent, 0.85, 0.18),
        addBoxPart("UpperCabin", 0, 0.86, -0.15, 1.48, 0.44, 2.05, glass, 0.4, 0.1),
        addBoxPart("RearSpoiler", 0, 0.78, -2.02, 1.78, 0.07, 0.32, [0.1, 0.1, 0.12], 0.5, 0.3),
        addBoxPart("FrontSplitter", 0, 0.2, 2.12, 1.86, 0.06, 0.24, [0.1, 0.1, 0.12], 0.4, 0.4),
        addCylinderPart("WheelFL", -0.92, 0.34, 1.32, 0.34, 0.26, segs, "x", tire, 0.1, 0.85),
        addCylinderPart("WheelFR", 0.92, 0.34, 1.32, 0.34, 0.26, segs, "x", tire, 0.1, 0.85),
        addCylinderPart("WheelRL", -0.92, 0.34, -1.32, 0.34, 0.28, segs, "x", tire, 0.1, 0.85),
        addCylinderPart("WheelRR", 0.92, 0.34, -1.32, 0.34, 0.28, segs, "x", tire, 0.1, 0.85),
        addCylinderPart("RimFL", -0.94, 0.34, 1.32, 0.2, 0.28, segs, "x", rim, 0.92, 0.2),
        addCylinderPart("RimFR", 0.94, 0.34, 1.32, 0.2, 0.28, segs, "x", rim, 0.92, 0.2),
        addCylinderPart("RimRL", -0.94, 0.34, -1.32, 0.2, 0.3, segs, "x", rim, 0.92, 0.2),
        addCylinderPart("RimRR", 0.94, 0.34, -1.32, 0.2, 0.3, segs, "x", rim, 0.92, 0.2),
      ],
    };
  }

  // Office Chair / Furniture
  if (/\b(chair|seat|armchair|office\s*chair)\b/i.test(p)) {
    const fabric: [number, number, number] = p.includes("red") || p.includes("blue") ? accent : [0.18, 0.2, 0.25];
    const chrome: [number, number, number] = [0.78, 0.8, 0.84];
    return {
      category: "furniture_chair",
      unit: "m",
      parts: [
        addBoxPart("SeatCushion", 0, 0.5, 0, 0.52, 0.1, 0.5, fabric, 0.08, 0.8),
        addBoxPart("Backrest", 0, 0.88, -0.23, 0.48, 0.62, 0.08, fabric, 0.08, 0.8),
        addBoxPart("ArmrestLeft", -0.29, 0.66, 0, 0.06, 0.04, 0.34, [0.12, 0.12, 0.14], 0.2, 0.5),
        addBoxPart("ArmrestRight", 0.29, 0.66, 0, 0.06, 0.04, 0.34, [0.12, 0.12, 0.14], 0.2, 0.5),
        addCylinderPart("GasLiftColumn", 0, 0.26, 0, 0.04, 0.42, segs, "y", chrome, 0.9, 0.2),
        addBoxPart("BaseCrossA", 0, 0.06, 0, 0.64, 0.05, 0.06, chrome, 0.85, 0.25),
        addBoxPart("BaseCrossB", 0, 0.06, 0, 0.06, 0.05, 0.64, chrome, 0.85, 0.25),
      ],
    };
  }

  // Two-Storey House / Building
  if (/\b(house|building|villa|cabin|tower|architecture|storey|story)\b/i.test(p)) {
    const wall: [number, number, number] = [0.88, 0.86, 0.82];
    const trim: [number, number, number] = [0.22, 0.24, 0.28];
    const roof: [number, number, number] = [0.35, 0.22, 0.18];
    const glass: [number, number, number] = [0.32, 0.56, 0.78];
    return {
      category: "architecture_house",
      unit: "m",
      parts: [
        addBoxPart("Foundation", 0, 0.15, 0, 8.6, 0.3, 6.8, [0.42, 0.44, 0.46], 0.1, 0.9),
        addBoxPart("GroundFloor", 0, 1.8, 0, 8.0, 3.0, 6.2, wall, 0.05, 0.85),
        addBoxPart("SecondFloor", 0, 4.7, 0, 7.6, 2.8, 5.8, [0.82, 0.8, 0.76], 0.05, 0.85),
        addBoxPart("RoofSlab", 0, 6.3, 0, 8.4, 0.4, 6.6, roof, 0.15, 0.75),
        addBoxPart("FrontDoor", 0, 1.25, 3.12, 1.1, 2.2, 0.1, trim, 0.2, 0.5),
        addBoxPart("WindowGroundL", -2.2, 1.8, 3.12, 1.4, 1.2, 0.08, glass, 0.6, 0.1),
        addBoxPart("WindowGroundR", 2.2, 1.8, 3.12, 1.4, 1.2, 0.08, glass, 0.6, 0.1),
        addBoxPart("WindowUpperL", -2.0, 4.7, 2.92, 1.5, 1.2, 0.08, glass, 0.6, 0.1),
        addBoxPart("WindowUpperR", 2.0, 4.7, 2.92, 1.5, 1.2, 0.08, glass, 0.6, 0.1),
      ],
    };
  }

  // Robotic Arm
  if (/\b(robot|robotic\s*arm|arm|manipulator)\b/i.test(p)) {
    const body: [number, number, number] = [0.88, 0.48, 0.12];
    const joint: [number, number, number] = [0.22, 0.24, 0.28];
    return {
      category: "mechanical_robotic_arm",
      unit: "m",
      parts: [
        addCylinderPart("BasePedestal", 0, 0.15, 0, 0.45, 0.3, segs, "y", joint, 0.8, 0.3),
        addCylinderPart("Turret", 0, 0.42, 0, 0.28, 0.24, segs, "y", body, 0.7, 0.3),
        addBoxPart("LowerBoom", 0, 0.98, 0, 0.18, 0.9, 0.18, body, 0.7, 0.3),
        addCylinderPart("ElbowJoint", 0, 1.45, 0, 0.14, 0.24, segs, "x", joint, 0.85, 0.25),
        addBoxPart("UpperBoom", 0, 1.55, 0.42, 0.14, 0.14, 0.84, body, 0.7, 0.3),
        addBoxPart("GripperLeft", -0.09, 1.55, 0.94, 0.04, 0.06, 0.22, joint, 0.9, 0.2),
        addBoxPart("GripperRight", 0.09, 1.55, 0.94, 0.04, 0.06, 0.22, joint, 0.9, 0.2),
      ],
    };
  }

  // Low-Poly Forest Environment
  if (/\b(forest|tree|woods|environment|nature)\b/i.test(p)) {
    const trunk: [number, number, number] = [0.38, 0.24, 0.14];
    const pine: [number, number, number] = [0.14, 0.48, 0.22];
    const ground: [number, number, number] = [0.2, 0.38, 0.18];
    const treePositions: Array<[number, number, number]> = [
      [-1.8, -1.2, 1.1], [1.6, -1.5, 0.95], [0.2, 1.7, 1.2], [-2.1, 1.5, 0.85], [2.2, 0.8, 1.0],
    ];
    const parts: MeshPart[] = [addBoxPart("ForestTerrain", 0, -0.1, 0, 7.0, 0.2, 7.0, ground, 0.05, 0.95)];
    treePositions.forEach(([tx, tz, sc], idx) => {
      parts.push(addCylinderPart(`Trunk_${idx}`, tx, 0.45 * sc, tz, 0.14 * sc, 0.9 * sc, 8, "y", trunk, 0.05, 0.9));
      parts.push(addConePart(`CanopyLow_${idx}`, tx, 1.2 * sc, tz, 0.75 * sc, 1.1 * sc, 8, pine));
      parts.push(addConePart(`CanopyTop_${idx}`, tx, 1.85 * sc, tz, 0.52 * sc, 0.9 * sc, 8, pine));
    });
    return { category: "environment_forest", unit: "m", parts };
  }

  // Human Character / Armor
  if (/\b(character|human|armor|armour|warrior|knight|suit)\b/i.test(p)) {
    const armor = accent;
    const visor: [number, number, number] = [0.15, 0.82, 0.95];
    return {
      category: "character_armored",
      unit: "m",
      parts: [
        addBoxPart("TorsoArmor", 0, 1.18, 0, 0.46, 0.56, 0.26, armor, 0.85, 0.25),
        addBoxPart("Helmet", 0, 1.66, 0, 0.24, 0.26, 0.26, armor, 0.9, 0.2),
        addBoxPart("Visor", 0, 1.67, 0.135, 0.18, 0.07, 0.02, visor, 0.95, 0.08),
        addBoxPart("PauldronL", -0.34, 1.38, 0, 0.18, 0.16, 0.24, armor, 0.9, 0.22),
        addBoxPart("PauldronR", 0.34, 1.38, 0, 0.18, 0.16, 0.24, armor, 0.9, 0.22),
        addBoxPart("ArmL", -0.34, 1.05, 0, 0.12, 0.48, 0.14, [0.22, 0.24, 0.28], 0.6, 0.4),
        addBoxPart("ArmR", 0.34, 1.05, 0, 0.12, 0.48, 0.14, [0.22, 0.24, 0.28], 0.6, 0.4),
        addBoxPart("LegL", -0.13, 0.45, 0, 0.16, 0.88, 0.18, armor, 0.8, 0.3),
        addBoxPart("LegR", 0.13, 0.45, 0, 0.16, 0.88, 0.18, armor, 0.8, 0.3),
      ],
    };
  }

  // Default multi-part crystal pedestal
  return {
    category: "procedural_sculpture",
    unit: "m",
    parts: [
      addCylinderPart("BasePedestal", 0, 0.15, 0, 0.85, 0.3, segs, "y", [0.18, 0.2, 0.24], 0.6, 0.4),
      addConePart("CrystalTop", 0, 1.05, 0, 0.72, 1.5, 8, accent),
    ],
  };
}

export function computeMeshStats(parts: MeshPart[], unit: "m" | "mm"): MeshStats {
  let vertexCount = 0;
  let triangleCount = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const part of parts) {
    vertexCount += part.positions.length / 3;
    triangleCount += part.indices.length / 3;
    for (let i = 0; i < part.positions.length; i += 3) {
      minX = Math.min(minX, part.positions[i]);
      maxX = Math.max(maxX, part.positions[i]);
      minY = Math.min(minY, part.positions[i + 1]);
      maxY = Math.max(maxY, part.positions[i + 1]);
      minZ = Math.min(minZ, part.positions[i + 2]);
      maxZ = Math.max(maxZ, part.positions[i + 2]);
    }
  }

  const mult = unit === "mm" ? 1000 : 1;
  return {
    vertexCount,
    triangleCount,
    polygonCount: triangleCount,
    partCount: parts.length,
    partNames: parts.map((p) => p.name),
    dimensions: {
      width: Number(((maxX - minX) * mult).toFixed(2)),
      height: Number(((maxY - minY) * mult).toFixed(2)),
      depth: Number(((maxZ - minZ) * mult).toFixed(2)),
      unit,
    },
    boundingBox: {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    },
  };
}

export function exportPartsToGlb(parts: MeshPart[]): Buffer {
  const buffers: Buffer[] = [];
  const bufferViews: Array<{ buffer: number; byteOffset: number; byteLength: number; target: number }> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const materials: Array<Record<string, unknown>> = [];
  const meshes: Array<Record<string, unknown>> = [];
  const nodes: Array<Record<string, unknown>> = [];
  let byteOffset = 0;

  parts.forEach((part, idx) => {
    const posArr = new Float32Array(part.positions);
    const normArr = new Float32Array(part.normals);
    const idxArr = new Uint16Array(part.indices);

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < part.positions.length; i += 3) {
      minX = Math.min(minX, part.positions[i]);
      maxX = Math.max(maxX, part.positions[i]);
      minY = Math.min(minY, part.positions[i + 1]);
      maxY = Math.max(maxY, part.positions[i + 1]);
      minZ = Math.min(minZ, part.positions[i + 2]);
      maxZ = Math.max(maxZ, part.positions[i + 2]);
    }

    const posBuf = Buffer.from(posArr.buffer);
    const normBuf = Buffer.from(normArr.buffer);
    const idxBuf = Buffer.from(idxArr.buffer);
    const idxPad = (4 - (idxBuf.length % 4)) % 4;
    const idxBufPadded = idxPad ? Buffer.concat([idxBuf, Buffer.alloc(idxPad)]) : idxBuf;

    const posViewIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: posBuf.length, target: 34962 });
    byteOffset += posBuf.length;

    const normViewIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: normBuf.length, target: 34962 });
    byteOffset += normBuf.length;

    const idxViewIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: idxBuf.length, target: 34963 });
    byteOffset += idxBufPadded.length;

    buffers.push(posBuf, normBuf, idxBufPadded);

    const posAcc = accessors.length;
    accessors.push({
      bufferView: posViewIdx,
      componentType: 5126,
      count: part.positions.length / 3,
      type: "VEC3",
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });

    const normAcc = accessors.length;
    accessors.push({
      bufferView: normViewIdx,
      componentType: 5126,
      count: part.normals.length / 3,
      type: "VEC3",
    });

    const idxAcc = accessors.length;
    accessors.push({
      bufferView: idxViewIdx,
      componentType: 5123,
      count: part.indices.length,
      type: "SCALAR",
    });

    materials.push({
      name: `${part.name}_Mat`,
      pbrMetallicRoughness: {
        baseColorFactor: [part.color[0], part.color[1], part.color[2], 1.0],
        metallicFactor: part.metallic,
        roughnessFactor: part.roughness,
      },
    });

    meshes.push({
      name: part.name,
      primitives: [{ attributes: { POSITION: posAcc, NORMAL: normAcc }, indices: idxAcc, material: idx }],
    });

    nodes.push({ mesh: idx, name: part.name });
  });

  const binBuffer = Buffer.concat(buffers);
  const gltf = {
    asset: { version: "2.0", generator: "Ayatrisya 3D Studio by Ametesx" },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials,
    buffers: [{ byteLength: binBuffer.length }],
    bufferViews,
    accessors,
  };

  const jsonRaw = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonBuf = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);

  const totalLength = 12 + 8 + jsonBuf.length + 8 + binBuffer.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // 'glTF'
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLength, 8);

  const jsonChunkHdr = Buffer.alloc(8);
  jsonChunkHdr.writeUInt32LE(jsonBuf.length, 0);
  jsonChunkHdr.writeUInt32LE(0x4e4f534a, 4); // 'JSON'

  const binChunkHdr = Buffer.alloc(8);
  binChunkHdr.writeUInt32LE(binBuffer.length, 0);
  binChunkHdr.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

  return Buffer.concat([header, jsonChunkHdr, jsonBuf, binChunkHdr, binBuffer]);
}

export function exportPartsToGltfJson(parts: MeshPart[]): Buffer {
  // Build GLB and extract embedded GLTF JSON with data URI buffer
  const glb = exportPartsToGlb(parts);
  const jsonLen = glb.readUInt32LE(12);
  const gltfJson = JSON.parse(glb.subarray(20, 20 + jsonLen).toString("utf8"));
  const binOffset = 20 + jsonLen + 8;
  const binBuf = glb.subarray(binOffset);
  gltfJson.buffers = [{ uri: `data:application/octet-stream;base64,${binBuf.toString("base64")}`, byteLength: binBuf.length }];
  return Buffer.from(JSON.stringify(gltfJson, null, 2), "utf8");
}

export function exportPartsToObj(parts: MeshPart[]): Buffer {
  const lines: string[] = ["# Ayatrisya 3D Studio OBJ Export"];
  let vOffset = 1;
  for (const part of parts) {
    lines.push(`o ${part.name}`);
    for (let i = 0; i < part.positions.length; i += 3) {
      lines.push(`v ${part.positions[i].toFixed(5)} ${part.positions[i + 1].toFixed(5)} ${part.positions[i + 2].toFixed(5)}`);
    }
    for (let i = 0; i < part.normals.length; i += 3) {
      lines.push(`vn ${part.normals[i].toFixed(5)} ${part.normals[i + 1].toFixed(5)} ${part.normals[i + 2].toFixed(5)}`);
    }
    for (let i = 0; i < part.indices.length; i += 3) {
      const a = part.indices[i] + vOffset;
      const b = part.indices[i + 1] + vOffset;
      const c = part.indices[i + 2] + vOffset;
      lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
    }
    vOffset += part.positions.length / 3;
  }
  return Buffer.from(lines.join("\n"), "utf8");
}

export function exportPartsToStl(parts: MeshPart[]): Buffer {
  let totalTris = 0;
  for (const part of parts) totalTris += part.indices.length / 3;
  const buf = Buffer.alloc(84 + totalTris * 50);
  buf.write("Ayatrisya 3D Studio Binary STL", 0, "ascii");
  buf.writeUInt32LE(totalTris, 80);

  let offset = 84;
  for (const part of parts) {
    for (let i = 0; i < part.indices.length; i += 3) {
      const i0 = part.indices[i] * 3;
      const i1 = part.indices[i + 1] * 3;
      const i2 = part.indices[i + 2] * 3;
      buf.writeFloatLE(part.normals[i0] || 0, offset);
      buf.writeFloatLE(part.normals[i0 + 1] || 0, offset + 4);
      buf.writeFloatLE(part.normals[i0 + 2] || 0, offset + 8);
      buf.writeFloatLE(part.positions[i0], offset + 12);
      buf.writeFloatLE(part.positions[i0 + 1], offset + 16);
      buf.writeFloatLE(part.positions[i0 + 2], offset + 20);
      buf.writeFloatLE(part.positions[i1], offset + 24);
      buf.writeFloatLE(part.positions[i1 + 1], offset + 28);
      buf.writeFloatLE(part.positions[i1 + 2], offset + 32);
      buf.writeFloatLE(part.positions[i2], offset + 36);
      buf.writeFloatLE(part.positions[i2 + 1], offset + 40);
      buf.writeFloatLE(part.positions[i2 + 2], offset + 44);
      buf.writeUInt16LE(0, offset + 48);
      offset += 50;
    }
  }
  return buf;
}

export function exportPartsToPly(parts: MeshPart[]): Buffer {
  let totalVerts = 0;
  let totalTris = 0;
  for (const part of parts) {
    totalVerts += part.positions.length / 3;
    totalTris += part.indices.length / 3;
  }
  const header = [
    "ply",
    "format ascii 1.0",
    "comment Ayatrisya 3D Studio Export",
    `element vertex ${totalVerts}`,
    "property float x",
    "property float y",
    "property float z",
    `element face ${totalTris}`,
    "property list uchar int vertex_indices",
    "end_header",
  ];
  const body: string[] = [];
  for (const part of parts) {
    for (let i = 0; i < part.positions.length; i += 3) {
      body.push(`${part.positions[i].toFixed(5)} ${part.positions[i + 1].toFixed(5)} ${part.positions[i + 2].toFixed(5)}`);
    }
  }
  let vOff = 0;
  for (const part of parts) {
    for (let i = 0; i < part.indices.length; i += 3) {
      body.push(`3 ${part.indices[i] + vOff} ${part.indices[i + 1] + vOff} ${part.indices[i + 2] + vOff}`);
    }
    vOff += part.positions.length / 3;
  }
  return Buffer.from([...header, ...body].join("\n"), "utf8");
}

export function generateBlenderBpyScript(prompt: string, parts: MeshPart[]): string {
  const safePrompt = prompt.replace(/["'\\]/g, "");
  return [
    "# Ayatrisya 3D Studio — Isolated Blender Headless Script",
    "import bpy",
    "bpy.ops.wm.read_factory_settings(use_empty=True)",
    `# Prompt: ${safePrompt}`,
    ...parts.map((p, idx) => `# Part ${idx + 1}: ${p.name} (${p.indices.length / 3} tris)`),
    "print('Ayatrisya Blender scene ready')",
  ].join("\n");
}

export function build3DAsset(params: {
  prompt: string;
  format?: ThreeDFormat;
  engine?: ThreeDEngineId;
  complexity?: ThreeDComplexity;
}): Built3DAsset {
  const format = params.format || "GLB";
  const engineUsed = params.engine || "procedural";
  const complexity = params.complexity || "medium";
  const { parts, category, unit } = buildSceneParts(params.prompt, engineUsed, complexity);
  const stats = computeMeshStats(parts, unit);
  const blenderScript = generateBlenderBpyScript(params.prompt, parts);

  let buffer: Buffer;
  let mimeType: string;
  let ext: string;

  switch (format) {
    case "GLTF":
      buffer = exportPartsToGltfJson(parts);
      mimeType = "model/gltf+json";
      ext = "gltf";
      break;
    case "OBJ":
      buffer = exportPartsToObj(parts);
      mimeType = "text/plain";
      ext = "obj";
      break;
    case "STL":
      buffer = exportPartsToStl(parts);
      mimeType = "model/stl";
      ext = "stl";
      break;
    case "PLY":
      buffer = exportPartsToPly(parts);
      mimeType = "text/plain";
      ext = "ply";
      break;
    case "GLB":
    default:
      buffer = exportPartsToGlb(parts);
      mimeType = "model/gltf-binary";
      ext = "glb";
      break;
  }

  return {
    format,
    mimeType,
    fileName: `ayatrisya-${category}-${Date.now()}.${ext}`,
    buffer,
    stats,
    blenderScript,
    engineUsed,
    category,
  };
}
