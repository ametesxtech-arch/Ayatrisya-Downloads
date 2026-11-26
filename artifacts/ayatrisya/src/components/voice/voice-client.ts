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

export interface CustomVoiceProfile {
  id: string;
  ownerUid: string;
  name: string;
  baseVoice: 'ayatrisya-neural' | 'ayatrisya-professional' | 'ayatrisya-expressive';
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

export function getSelectedVoiceProfileId(): string {
  try {
    return localStorage.getItem(SELECTED_VOICE_KEY) || 'ayatrisya-neural';
  } catch {
    return 'ayatrisya-neural';
  }
}

export function setSelectedVoiceProfileId(profileId: string): void {
  try {
    localStorage.setItem(SELECTED_VOICE_KEY, profileId);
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
  baseVoice?: 'ayatrisya-neural' | 'ayatrisya-professional' | 'ayatrisya-expressive';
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
