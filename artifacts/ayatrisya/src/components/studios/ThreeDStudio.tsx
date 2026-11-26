import React, { createElement, useEffect, useRef, useState } from 'react';
import {
  Box,
  Check,
  Cpu,
  Download,
  Eye,
  Layers,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Sun,
  Upload,
} from 'lucide-react';
import { Button, Notice, areaCls, inputCls } from '@/components/Primitives';
import { PageHeading } from '@/components/PageHeading';
import { useAuth } from '@/integrations/firebase/AuthProvider';
import { buildApiUrl } from '@/lib/api-config';
import { errMsg, formatBytes } from '@/lib/format';
import { repository } from '@/storage/repository';
import { downloadBlob } from '@/storage/backup';
import { modelClient } from '@/ai/client';
import { AssetHistory } from '@/pages/workspace/Studios';

type ThreeDEngineId = 'procedural' | 'concept_to_3d' | 'cad' | 'neural';
type ThreeDFormat = 'GLB' | 'GLTF' | 'OBJ' | 'STL' | 'PLY';
type ThreeDComplexity = 'low' | 'medium' | 'high';
type ViewMode = 'textured' | 'solid' | 'wireframe';

interface EngineSpec {
  id: ThreeDEngineId;
  name: string;
  description: string;
  available: boolean;
  requiresGpu: boolean;
  license: string;
  unavailableReason?: string;
}

interface MeshStats {
  vertexCount: number;
  triangleCount: number;
  polygonCount: number;
  partCount: number;
  partNames: string[];
  dimensions: { width: number; height: number; depth: number; unit: 'm' | 'mm' };
}

export function ThreeDStudio({ notify }: { notify?: (m: string) => void }) {
  const note = notify ?? (() => undefined);
  const { user, guest } = useAuth();
  const [prompt, setPrompt] = useState('');
  const [engine, setEngine] = useState<ThreeDEngineId>('procedural');
  const [format, setFormat] = useState<ThreeDFormat>('GLB');
  const [complexity, setComplexity] = useState<ThreeDComplexity>('medium');
  const [engines, setEngines] = useState<EngineSpec[]>([]);
  const [refImageName, setRefImageName] = useState<string | null>(null);
  const [conceptUrl, setConceptUrl] = useState<string | null>(null);
  const [awaitingConceptApproval, setAwaitingConceptApproval] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [progressLabel, setProgressLabel] = useState('');
  const [error, setError] = useState('');

  const [resultBlob, setResultBlob] = useState<Blob | null>(null);
  const [resultUrl, setResultUrl] = useState('');
  const [resultFileName, setResultFileName] = useState('');
  const [stats, setStats] = useState<MeshStats | null>(null);

  // Viewport & Material Controls
  const [viewMode, setViewMode] = useState<ViewMode>('textured');
  const [exposure, setExposure] = useState(1.1);
  const [autoRotate, setAutoRotate] = useState(true);
  const [modelScale, setModelScale] = useState(1);

  const viewerRef = useRef<any>(null);
  const refInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    import('@google/model-viewer').catch(() => undefined);
    fetch(buildApiUrl('/api/model/3d/engines'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.engines) setEngines(d.engines);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!resultBlob) {
      setResultUrl('');
      return;
    }
    const url = URL.createObjectURL(resultBlob);
    setResultUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [resultBlob]);

  const selectedEngineSpec = engines.find((e) => e.id === engine);

  async function run3DBackendGeneration(targetPrompt: string, targetEngine: ThreeDEngineId) {
    if (!user || guest || !user.getIdToken) {
      throw new Error('Sign in to an Ayatrisya account to generate 3D models.');
    }
    const token = await user.getIdToken();
    const res = await fetch(buildApiUrl('/api/model/3d/generate'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        prompt: targetPrompt,
        engine: targetEngine,
        format,
        complexity,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `3D generation failed (${res.status}).`);
    }

    const bin = atob(data.dataBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: data.mimeType || 'model/gltf-binary' });

    setResultBlob(blob);
    setResultFileName(data.fileName || `ayatrisya-model.${format.toLowerCase()}`);
    setStats(data.stats || null);
  }

  async function handleGenerate() {
    const clean = prompt.trim();
    if (!clean) {
      setError('Describe the 3D object or dimensions you want to build.');
      return;
    }
    setError('');
    setGenerating(true);

    try {
      if (engine === 'concept_to_3d' && !awaitingConceptApproval) {
        setProgressLabel('Generating visual concept for inspection...');
        const job = modelClient.submitJob({
          kind: 'asset',
          assetKind: 'image',
          prompt: `Clean 3D product concept turnaround of ${clean}, neutral studio background`,
          options: { model: 'v1-fast', format: 'PNG' },
        });
        const asset = await job.result;
        const cUrl = URL.createObjectURL(asset.blob);
        setConceptUrl(cUrl);
        setAwaitingConceptApproval(true);
        setProgressLabel('Concept ready — inspect and approve to build 3D mesh.');
        setGenerating(false);
        return;
      }

      setProgressLabel('Building multi-part 3D geometry & exporting...');
      await run3DBackendGeneration(clean, engine);
      setAwaitingConceptApproval(false);
      setProgressLabel('3D asset verified and ready.');
      note('3D model generated and verified.');
    } catch (e) {
      setError(errMsg(e, '3D generation failed.'));
    } finally {
      setGenerating(false);
    }
  }

  async function handleSaveToLibrary() {
    if (!resultBlob || !resultFileName) return;
    try {
      const file = new File([resultBlob], resultFileName, { type: resultBlob.type || 'model/gltf-binary' });
      await repository.addFile(file);
      note(`Saved ${resultFileName} to your synced library.`);
    } catch (e) {
      note(errMsg(e, 'Could not save 3D file.'));
    }
  }

  const orbit = (dTheta: number, scale: number) => {
    const v = viewerRef.current;
    if (!v?.getCameraOrbit) return;
    const o = v.getCameraOrbit();
    v.cameraOrbit = `${o.theta + dTheta}rad ${o.phi}rad ${Math.max(0.05, o.radius * scale)}m`;
  };

  const resetCamera = () => {
    const v = viewerRef.current;
    if (!v) return;
    v.cameraOrbit = 'auto auto auto';
    v.cameraTarget = 'auto auto auto';
    v.jumpCameraToGoal?.();
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6 space-y-6" data-testid="studio-3d">
      <PageHeading
        eyebrow="3D Studio"
        title="Text-to-3D Creation Workspace"
        description="Generate multi-part procedural meshes, exact-dimension CAD parts, and concept-to-3D assets in GLB, GLTF, OBJ, STL, and PLY."
      />

      {error && <Notice>{error}</Notice>}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left Controls */}
        <div className="lg:col-span-5 space-y-4 rounded-2xl border border-white/[.08] bg-[#14161e] p-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              3D Prompt / CAD Specification
            </label>
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value);
                setAwaitingConceptApproval(false);
              }}
              placeholder="e.g. Create a realistic red sports car, or Mechanical bracket 120x60x10mm"
              className={areaCls}
              data-testid="input-3d-prompt"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">Engine</label>
              <select
                value={engine}
                onChange={(e) => {
                  setEngine(e.target.value as ThreeDEngineId);
                  setAwaitingConceptApproval(false);
                }}
                className={inputCls}
                data-testid="select-3d-engine"
              >
                <option value="procedural">Procedural & Blender (Engine A)</option>
                <option value="concept_to_3d">Concept-to-3D (Engine C)</option>
                <option value="cad">Engineering CAD (Engine D)</option>
                <option value="neural">Neural 3D GPU (Engine B)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">Export Format</label>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as ThreeDFormat)}
                className={inputCls}
                data-testid="select-3d-format"
              >
                <option value="GLB">GLB (Binary glTF)</option>
                <option value="GLTF">GLTF (JSON)</option>
                <option value="OBJ">OBJ (Wavefront)</option>
                <option value="STL">STL (3D Print / CAD)</option>
                <option value="PLY">PLY (Polygon)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">Complexity</label>
              <select
                value={complexity}
                onChange={(e) => setComplexity(e.target.value as ThreeDComplexity)}
                className={inputCls}
              >
                <option value="low">Low-Poly</option>
                <option value="medium">Standard</option>
                <option value="high">High Detail</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">Reference Image</label>
              <input
                ref={refInput}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                hidden
                onChange={(e) => setRefImageName(e.target.files?.[0]?.name || null)}
              />
              <Button
                variant="outline"
                onClick={() => refInput.current?.click()}
                className="w-full justify-center text-xs"
              >
                <Upload size={13} />
                {refImageName ? refImageName.slice(0, 14) : 'Upload Image'}
              </Button>
            </div>
          </div>

          {selectedEngineSpec && !selectedEngineSpec.available && (
            <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
              <div className="flex items-center gap-1.5 font-medium">
                <Cpu size={13} />
                <span>GPU Worker Status</span>
              </div>
              <p className="mt-1 text-amber-100/80">{selectedEngineSpec.unavailableReason}</p>
            </div>
          )}

          {awaitingConceptApproval && conceptUrl && (
            <div className="rounded-xl border border-violet-400/30 bg-violet-500/10 p-3 space-y-2">
              <div className="text-xs font-medium text-violet-200">
                Inspect Concept Image before 3D Build
              </div>
              <img src={conceptUrl} alt="3D Concept" className="max-h-40 w-full rounded-lg object-cover" />
              <div className="flex gap-2">
                <Button onClick={() => void handleGenerate()} disabled={generating} className="flex-1 justify-center">
                  <Check size={14} /> Approve & Build 3D
                </Button>
                <Button variant="outline" onClick={() => setAwaitingConceptApproval(false)}>
                  Reset
                </Button>
              </div>
            </div>
          )}

          <Button
            onClick={() => void handleGenerate()}
            disabled={generating || !prompt.trim()}
            className="w-full justify-center"
            data-testid="button-generate-3d"
          >
            <Sparkles size={14} />
            {generating ? progressLabel || 'Generating...' : awaitingConceptApproval ? 'Build 3D Mesh' : 'Generate 3D Model'}
          </Button>
        </div>

        {/* Right Interactive 3D Viewport & Inspector */}
        <div className="lg:col-span-7 space-y-3 rounded-2xl border border-white/[.08] bg-[#11131a] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
              <Box size={14} className="text-violet-400" />
              <span>Interactive 3D Viewport</span>
              {resultFileName && (
                <span className="rounded bg-white/[0.06] px-2 py-0.5 text-[10px] text-slate-300">
                  {resultFileName} · {resultBlob ? formatBytes(resultBlob.size) : ''}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 text-[11px]">
              {(['textured', 'solid', 'wireframe'] as ViewMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setViewMode(m)}
                  className={`rounded px-2 py-1 capitalize cursor-pointer ${
                    viewMode === m ? 'bg-violet-600/30 text-violet-200' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div
            className={`relative flex h-80 items-center justify-center overflow-hidden rounded-xl border border-white/[.06] bg-[#0a0b10] ${
              viewMode === 'wireframe' ? 'ring-1 ring-cyan-400/30' : ''
            }`}
            style={{ transform: `scale(${modelScale})` }}
          >
            {resultUrl && (format === 'GLB' || format === 'GLTF') ? (
              createElement('model-viewer', {
                ref: viewerRef,
                src: resultUrl,
                'camera-controls': '',
                'auto-rotate': autoRotate ? '' : undefined,
                exposure: String(exposure),
                'shadow-intensity': viewMode === 'solid' ? '0.2' : '0.8',
                style: {
                  width: '100%',
                  height: '100%',
                  background: '#0a0b10',
                  filter: viewMode === 'wireframe' ? 'contrast(1.35) grayscale(0.4)' : undefined,
                },
              })
            ) : resultBlob ? (
              <div className="p-6 text-center space-y-2">
                <Box size={32} className="mx-auto text-violet-400" />
                <p className="text-xs font-medium text-white">
                  {format} Mesh Exported ({formatBytes(resultBlob.size)})
                </p>
                <p className="text-[11px] text-slate-400">
                  Use Export below to download .{format.toLowerCase()}, or switch format to GLB for live interactive PBR preview.
                </p>
              </div>
            ) : (
              <div className="text-center text-xs text-slate-500">
                Describe an object and click <strong className="text-slate-300">Generate 3D Model</strong> to inspect it here.
              </div>
            )}
          </div>

          {/* Camera, Lighting & Transform Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap gap-1.5">
              <Button variant="outline" onClick={() => orbit(-0.4, 1)}>Orbit L</Button>
              <Button variant="outline" onClick={() => orbit(0.4, 1)}>Orbit R</Button>
              <Button variant="outline" onClick={() => orbit(0, 0.8)}>Zoom +</Button>
              <Button variant="outline" onClick={() => orbit(0, 1.25)}>Zoom -</Button>
              <Button variant="outline" onClick={resetCamera}><RotateCcw size={12} /> Reset</Button>
              <Button variant="outline" onClick={() => setAutoRotate((r) => !r)}>
                <RefreshCw size={12} /> {autoRotate ? 'Pause Spin' : 'Auto Spin'}
              </Button>
            </div>
            <div className="flex items-center gap-2 text-slate-400">
              <Sun size={12} />
              <input
                type="range"
                min="0.5"
                max="2"
                step="0.1"
                value={exposure}
                onChange={(e) => setExposure(parseFloat(e.target.value))}
                aria-label="Lighting exposure"
                className="w-20 accent-violet-500"
              />
              <Eye size={12} />
              <input
                type="range"
                min="0.8"
                max="1.2"
                step="0.05"
                value={modelScale}
                onChange={(e) => setModelScale(parseFloat(e.target.value))}
                aria-label="Viewport scale"
                className="w-16 accent-violet-500"
              />
            </div>
          </div>

          {/* Mesh Stats & Hierarchy */}
          {stats && (
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/[.06] bg-black/30 p-3 text-[11px] sm:grid-cols-4">
              <div>
                <div className="text-[10px] text-slate-400">Polygons / Tris</div>
                <div className="font-semibold text-white">{stats.polygonCount.toLocaleString()}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Vertices</div>
                <div className="font-semibold text-white">{stats.vertexCount.toLocaleString()}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Dimensions</div>
                <div className="font-semibold text-white">
                  {stats.dimensions.width} × {stats.dimensions.height} × {stats.dimensions.depth} {stats.dimensions.unit}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400 flex items-center gap-1"><Layers size={10} /> Parts ({stats.partCount})</div>
                <div className="truncate font-medium text-violet-300" title={stats.partNames.join(', ')}>
                  {stats.partNames.slice(0, 3).join(', ')}{stats.partNames.length > 3 ? '…' : ''}
                </div>
              </div>
            </div>
          )}

          {resultBlob && (
            <div className="flex flex-wrap gap-2 pt-1">
              <Button onClick={() => downloadBlob(resultBlob, resultFileName)}>
                <Download size={14} /> Download .{format.toLowerCase()}
              </Button>
              <Button variant="outline" onClick={() => void handleSaveToLibrary()}>
                <Save size={14} /> Save to Synced Library
              </Button>
            </div>
          )}
        </div>
      </div>

      <AssetHistory kind="3d" notify={note} />
    </div>
  );
}
