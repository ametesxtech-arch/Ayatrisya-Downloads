import { apiFetch, buildApiUrl, getAuthToken } from '@/lib/api-config';

export interface SystemVoiceProfile {
  id: string;
  name: string;
  gender: string;
  pitchHz: number;
  language: string;
  style: string;
  isSystem: boolean;
  description: string;
}

export type AyatrisyaBaseVoiceId =
  | 'ayatrisya-aura'
  | 'ayatrisya-orion'
  | 'ayatrisya-aria'
  | 'ayatrisya-vega'
  | 'ayatrisya-neural'
  | 'ayatrisya-professional'
  | 'ayatrisya-expressive';

export interface CustomVoiceProfile {
  id: string;
  ownerUid: string;
  name: string;
  baseVoice: AyatrisyaBaseVoiceId;
  language: string;
  style: 'balanced' | 'warm' | 'professional' | 'expressive' | 'calm';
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

export interface VoiceProfilesResponse {
  defaultProfile: string;
  profiles: SystemVoiceProfile[];
  customProfiles: CustomVoiceProfile[];
  supportedLanguages: string[];
  audioFormats: string[];
  capabilities?: {
    tts: boolean;
    streamingTts: boolean;
    customModelName: string;
    customModelCapabilities: string[];
    cloningNote: string;
  };
}

export interface VoiceStatusResponse {
  workerReachable: boolean;
  workerUrl: string;
  capabilities: Record<string, unknown> | null;
  metrics: {
    totalRequests: number;
    failedRequests: number;
    workerHits: number;
    fallbackHits: number;
    avgTtfaMs: number;
    lastWorkerStatus: string;
  };
}

export interface TtsStreamChunk {
  index: number;
  total: number;
  text: string;
  mimeType: string;
  engine: string;
  ttfaMs: number;
  audioBase64: string;
}

const SELECTED_VOICE_KEY = 'ayatrisya.voice.selectedProfile';

const LEGACY_VOICE_ALIASES: Record<string, string> = {
  'ayatrisya-neural': 'ayatrisya-aura',
  'ayatrisya-professional': 'ayatrisya-orion',
  'ayatrisya-expressive': 'ayatrisya-aria',
};

export function normalizeVoiceProfileId(profileId?: string | null): string {
  const raw = (profileId || '').trim();
  if (!raw) return 'ayatrisya-aura';
  return LEGACY_VOICE_ALIASES[raw] || raw;
}

export function getSelectedVoiceProfileId(): string {
  try {
    return normalizeVoiceProfileId(localStorage.getItem(SELECTED_VOICE_KEY));
  } catch {
    return 'ayatrisya-aura';
  }
}

export function setSelectedVoiceProfileId(profileId: string): void {
  try {
    localStorage.setItem(SELECTED_VOICE_KEY, normalizeVoiceProfileId(profileId));
  } catch {
    // Ignore storage errors
  }
}

export async function fetchVoiceProfiles(): Promise<VoiceProfilesResponse> {
  const pub = await apiFetch<VoiceProfilesResponse>('/api/voice/profiles', { method: 'GET', timeoutMs: 8000 });
  try {
    const custom = await apiFetch<{ defaultProfile: string; customProfiles: CustomVoiceProfile[] }>(
      '/api/voice/profiles/custom',
      { method: 'GET', timeoutMs: 5000 },
    );
    return {
      ...pub,
      defaultProfile: custom.defaultProfile || pub.defaultProfile,
      customProfiles: custom.customProfiles || [],
    };
  } catch {
    return pub;
  }
}

export async function fetchVoiceStatus(): Promise<VoiceStatusResponse> {
  return apiFetch<VoiceStatusResponse>('/api/voice/status', { method: 'GET', timeoutMs: 5000 });
}

export async function createCustomVoiceProfile(payload: {
  name: string;
  baseVoice?: AyatrisyaBaseVoiceId;
  language?: string;
  style?: 'balanced' | 'warm' | 'professional' | 'expressive' | 'calm';
  speed?: number;
  pitch?: number;
  consentConfirmed: boolean;
  authorizedOwner: boolean;
  sampleAudioBase64?: string;
  sampleMimeType?: string;
  isDefault?: boolean;
}): Promise<CustomVoiceProfile> {
  const res = await apiFetch<{ profile: CustomVoiceProfile }>('/api/voice/profiles', {
    method: 'POST',
    body: JSON.stringify(payload),
    timeoutMs: 10000,
  });
  return res.profile;
}

export async function updateCustomVoiceProfile(
  id: string,
  patch: Partial<Pick<CustomVoiceProfile, 'name' | 'baseVoice' | 'language' | 'style' | 'speed' | 'pitch' | 'isDefault'>>,
): Promise<CustomVoiceProfile> {
  const res = await apiFetch<{ profile: CustomVoiceProfile }>(`/api/voice/profiles/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
    timeoutMs: 8000,
  });
  return res.profile;
}

export async function deleteCustomVoiceProfile(id: string): Promise<void> {
  await apiFetch(`/api/voice/profiles/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    timeoutMs: 8000,
  });
}

export async function synthesizeServerTts(opts: {
  text: string;
  voice?: string;
  language?: string;
  style?: string;
  speed?: number;
  pitch?: number;
  signal?: AbortSignal;
}): Promise<{ blob: Blob; engine: string; ttfaMs: number }> {
  const token = await getAuthToken();
  const res = await fetch(buildApiUrl('/api/voice/synthesize'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      text: opts.text,
      voice: opts.voice || getSelectedVoiceProfileId(),
      language: opts.language || 'en',
      style: opts.style || 'balanced',
      speed: opts.speed ?? 1.0,
      pitch: opts.pitch ?? 1.0,
    }),
    signal: opts.signal,
  });

  if (!res.ok) {
    throw new Error(`Speech synthesis failed (${res.status})`);
  }

  const blob = await res.blob();
  const engine = res.headers.get('X-Speech-Engine') || 'ayatrisya-voice';
  const ttfaMs = Number(res.headers.get('X-TTFA-Ms') || '0');
  return { blob, engine, ttfaMs };
}

export async function streamServerTts(
  opts: {
    text: string;
    voice?: string;
    language?: string;
    style?: string;
    speed?: number;
    pitch?: number;
    signal?: AbortSignal;
  },
  onChunk: (chunk: TtsStreamChunk) => void,
): Promise<void> {
  const token = await getAuthToken();
  const res = await fetch(buildApiUrl('/api/voice/tts/stream'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      text: opts.text,
      voice: opts.voice || getSelectedVoiceProfileId(),
      language: opts.language || 'en',
      style: opts.style || 'balanced',
      speed: opts.speed ?? 1.0,
      pitch: opts.pitch ?? 1.0,
    }),
    signal: opts.signal,
  });

  if (!res.ok || !res.body) {
    throw new Error(`Streaming synthesis unavailable (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) {
        try {
          const parsed = JSON.parse(line) as TtsStreamChunk & { error?: string };
          if (parsed.error) throw new Error(parsed.error);
          onChunk(parsed);
        } catch (err) {
          if (err instanceof SyntaxError) continue;
          throw err;
        }
      }
      nl = buffer.indexOf('\n');
    }
  }
}

export interface LiveVoiceTurnMetrics {
  turnId: number;
  micCaptureMs: number;
  eouDetectedMs: number;
  firstSttPartialMs: number | null;
  finalSttMs: number | null;
  firstAiTokenMs: number | null;
  firstSentenceMs: number | null;
  firstTtsChunkMs: number | null;
  firstAudiblePlaybackMs: number | null;
  totalCompletionMs: number | null;
}

/**
 * Binary WebSocket client for ultra-low-latency TTS chunk delivery (/api/voice/ws),
 * with automatic binary HTTP fallback (POST /api/voice/tts/chunk) when WebSockets are unavailable.
 */
export class LiveVoiceTransport {
  private ws: WebSocket | null = null;
  private isConnecting = false;
  private pendingResolvers = new Map<
    string,
    { resolve: (blob: Blob) => void; reject: (err: Error) => void }
  >();
  private lastMimeMap = new Map<string, string>();
  private cancelledTurns = new Set<number>();

  private getWsUrl(): string | null {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return null;
    try {
      const httpUrl = buildApiUrl('/api/voice/ws');
      return httpUrl.replace(/^http(s?):/, 'ws$1:');
    } catch {
      return null;
    }
  }

  connect(): void {
    const wsUrl = this.getWsUrl();
    if (!wsUrl || this.ws?.readyState === WebSocket.OPEN || this.isConnecting) return;

    try {
      this.isConnecting = true;
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        this.isConnecting = false;
      };

      ws.onmessage = (event) => {
        if (typeof event.data === 'string') {
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === 'tts_chunk_meta') {
              this.lastMimeMap.set(`${msg.turnId}:${msg.seq}`, msg.mimeType || 'audio/wav');
            } else if (msg.type === 'tts_error') {
              const key = `${msg.turnId}:${msg.seq}`;
              const p = this.pendingResolvers.get(key);
              if (p) {
                this.pendingResolvers.delete(key);
                p.reject(new Error(msg.message || 'TTS chunk error'));
              }
            }
          } catch {}
          return;
        }

        if (event.data instanceof ArrayBuffer && event.data.byteLength > 9) {
          const view = new DataView(event.data);
          const turnId = view.getUint32(0, false);
          const seq = view.getUint32(4, false);
          const flags = view.getUint8(8);
          const key = `${turnId}:${seq}`;
          const mimeType =
            this.lastMimeMap.get(key) || (flags & 1 ? 'audio/mpeg' : 'audio/wav');
          this.lastMimeMap.delete(key);

          const p = this.pendingResolvers.get(key);
          if (p) {
            this.pendingResolvers.delete(key);
            if (this.cancelledTurns.has(turnId)) {
              p.reject(new Error('Turn cancelled'));
              return;
            }
            const audioBytes = event.data.slice(9);
            p.resolve(new Blob([audioBytes], { type: mimeType }));
          }
        }
      };

      ws.onclose = () => {
        this.isConnecting = false;
        this.ws = null;
        for (const [key, p] of this.pendingResolvers.entries()) {
          this.pendingResolvers.delete(key);
          p.reject(new Error('WebSocket closed'));
        }
      };

      ws.onerror = () => {
        this.isConnecting = false;
      };

      this.ws = ws;
    } catch {
      this.isConnecting = false;
    }
  }

  cancelTurn(turnId: number): void {
    this.cancelledTurns.add(turnId);
    if (this.ws?.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: 'cancel', turnId }));
      } catch {}
    }
    for (const [key, p] of this.pendingResolvers.entries()) {
      if (key.startsWith(`${turnId}:`)) {
        this.pendingResolvers.delete(key);
        p.reject(new Error('Turn cancelled'));
      }
    }
  }

  async synthesizeChunk(opts: {
    turnId: number;
    seq: number;
    text: string;
    voice?: string;
    speed?: number;
    signal?: AbortSignal;
  }): Promise<Blob> {
    if (this.cancelledTurns.has(opts.turnId) || opts.signal?.aborted) {
      throw new Error('Turn cancelled');
    }

    // Prefer open binary WebSocket transport
    if (this.ws?.readyState === WebSocket.OPEN) {
      const key = `${opts.turnId}:${opts.seq}`;
      try {
        return await new Promise<Blob>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pendingResolvers.delete(key);
            reject(new Error('WebSocket TTS chunk timeout'));
          }, 10_000);

          this.pendingResolvers.set(key, {
            resolve: (b) => {
              clearTimeout(timer);
              resolve(b);
            },
            reject: (e) => {
              clearTimeout(timer);
              reject(e);
            },
          });

          this.ws!.send(
            JSON.stringify({
              type: 'tts_chunk',
              turnId: opts.turnId,
              seq: opts.seq,
              text: opts.text,
              voice: opts.voice || getSelectedVoiceProfileId(),
              speed: opts.speed ?? 1.0,
            }),
          );
        });
      } catch {
        if (this.cancelledTurns.has(opts.turnId) || opts.signal?.aborted) {
          throw new Error('Turn cancelled');
        }
        // Fall through to binary HTTP chunk endpoint
      }
    }

    const token = await getAuthToken();
    const res = await fetch(buildApiUrl('/api/voice/tts/chunk'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        text: opts.text,
        voice: opts.voice || getSelectedVoiceProfileId(),
        speed: opts.speed ?? 1.0,
        seq: opts.seq,
        turnId: opts.turnId,
      }),
      signal: opts.signal,
    });
    if (!res.ok) {
      throw new Error(`TTS chunk failed (${res.status})`);
    }
    return await res.blob();
  }

  close(): void {
    if (this.ws) {
      try {
        this.ws.close(1000, 'Client closed');
      } catch {}
      this.ws = null;
    }
    this.pendingResolvers.clear();
  }
}

export async function transcribeAudioBlob(
  blob: Blob,
  language?: string,
  signal?: AbortSignal,
): Promise<{ text: string; engine: string }> {
  const arrayBuf = await blob.arrayBuffer();
  const bytes = new Uint8Array(arrayBuf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const audioBase64 = btoa(binary);

  const res = await apiFetch<{ text: string; engine: string; success: boolean }>('/api/voice/stt', {
    method: 'POST',
    body: JSON.stringify({
      audioBase64,
      mimeType: blob.type || 'audio/wav',
      language,
    }),
    signal,
    timeoutMs: 20000,
  });
  return { text: res.text, engine: res.engine };
}
