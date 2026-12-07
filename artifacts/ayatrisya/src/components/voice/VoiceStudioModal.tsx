import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Play,
  Plus,
  ShieldAlert,
  Sliders,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {
  createCustomVoiceProfile,
  deleteCustomVoiceProfile,
  fetchVoiceProfiles,
  getSelectedVoiceProfileId,
  setSelectedVoiceProfileId,
  synthesizeServerTts,
  updateCustomVoiceProfile,
  type CustomVoiceProfile,
  type SystemVoiceProfile,
} from './voice-client';
import { AudioChunkPlayer } from './voice-utils';

interface VoiceStudioModalProps {
  onSelectVoice?: (voiceId: string) => void;
  onClose: () => void;
}

const LANGUAGES = [
  { code: 'en', label: 'English (Global)' },
  { code: 'en-IN', label: 'English (Indian)' },
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'or-IN', label: 'Odia' },
];

const STYLES = ['balanced', 'warm', 'professional', 'expressive', 'calm'] as const;

export function VoiceStudioModal({ onSelectVoice, onClose }: VoiceStudioModalProps) {
  const [systemProfiles, setSystemProfiles] = useState<SystemVoiceProfile[]>([]);
  const [customProfiles, setCustomProfiles] = useState<CustomVoiceProfile[]>([]);
  const [selectedId, setSelectedId] = useState<string>(() => getSelectedVoiceProfileId());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [testText, setTestText] = useState('Hello! I am Ayatrisya, ready to assist you with real-time voice.');

  // New custom profile form state
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newBaseVoice, setNewBaseVoice] = useState<'ayatrisya-aura' | 'ayatrisya-orion' | 'ayatrisya-aria' | 'ayatrisya-vega'>('ayatrisya-aura');
  const [newLanguage, setNewLanguage] = useState('en');
  const [newStyle, setNewStyle] = useState<'balanced' | 'warm' | 'professional' | 'expressive' | 'calm'>('balanced');
  const [newSpeed, setNewSpeed] = useState(1.0);
  const [newPitch, setNewPitch] = useState(1.0);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [authorizedOwner, setAuthorizedOwner] = useState(false);
  const [sampleBase64, setSampleBase64] = useState<string | undefined>(undefined);
  const [sampleName, setSampleName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const playerRef = React.useRef<AudioChunkPlayer | null>(null);

  const loadProfiles = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchVoiceProfiles();
      setSystemProfiles(data.profiles || []);
      setCustomProfiles(data.customProfiles || []);
      if (data.defaultProfile && !localStorage.getItem('ayatrisya.voice.selectedProfile')) {
        setSelectedId(data.defaultProfile);
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load voice profiles.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    playerRef.current = new AudioChunkPlayer({
      onIdle: () => setPreviewingId(null),
      onError: () => setPreviewingId(null),
    });
    void loadProfiles();
    return () => {
      playerRef.current?.dispose();
    };
  }, []);

  const handleSelect = (voiceId: string) => {
    setSelectedId(voiceId);
    setSelectedVoiceProfileId(voiceId);
    onSelectVoice?.(voiceId);
  };

  const handlePreview = async (voiceId: string) => {
    playerRef.current?.stop();
    setPreviewingId(voiceId);
    setError(null);
    try {
      const { blob } = await synthesizeServerTts({
        text: testText.trim() || 'Ayatrisya voice preview active.',
        voice: voiceId,
      });
      playerRef.current?.enqueueBlob(blob);
    } catch (err: any) {
      setPreviewingId(null);
      setError(err?.message || 'Voice preview failed.');
    }
  };

  const handleSampleUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setError('Voice sample must be under 5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setSampleBase64(reader.result);
        setSampleName(file.name);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleCreateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) {
      setError('Profile name is required.');
      return;
    }
    if (!consentConfirmed || !authorizedOwner) {
      setError('Explicit consent and voice ownership authorization are required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const created = await createCustomVoiceProfile({
        name: newName.trim(),
        baseVoice: newBaseVoice,
        language: newLanguage,
        style: newStyle,
        speed: newSpeed,
        pitch: newPitch,
        consentConfirmed,
        authorizedOwner,
        sampleAudioBase64: sampleBase64,
        sampleMimeType: sampleBase64 ? 'audio/wav' : undefined,
        isDefault: true,
      });
      setCustomProfiles((prev) => [...prev.map((p) => ({ ...p, isDefault: false })), created]);
      handleSelect(created.id);
      setShowCreate(false);
      setNewName('');
      setConsentConfirmed(false);
      setAuthorizedOwner(false);
      setSampleBase64(undefined);
      setSampleName(null);
    } catch (err: any) {
      setError(err?.message || 'Failed to create voice profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleSetDefault = async (profileId: string) => {
    try {
      await updateCustomVoiceProfile(profileId, { isDefault: true });
      setCustomProfiles((prev) => prev.map((p) => ({ ...p, isDefault: p.id === profileId })));
      handleSelect(profileId);
    } catch (err: any) {
      setError(err?.message || 'Failed to update default voice.');
    }
  };

  const handleDelete = async (profileId: string) => {
    try {
      await deleteCustomVoiceProfile(profileId);
      setCustomProfiles((prev) => prev.filter((p) => p.id !== profileId));
      if (selectedId === profileId) {
        handleSelect('ayatrisya-neural');
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to delete profile.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label="Ayatrisya Custom Voice Studio"
      data-testid="voice-studio-modal"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0d0e15] text-slate-100 shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/[.08] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Sliders size={18} className="text-cyan-400" />
            <div>
              <h2 className="text-base font-semibold">Ayatrisya Voice Studio</h2>
              <p className="text-xs text-slate-400">Select, preview, and manage authorized voice profiles</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Voice Studio"
            className="grid size-8 place-items-center rounded-lg text-slate-400 hover:bg-white/[.08] hover:text-white"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              <ShieldAlert size={14} className="shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Test Speech Phrase</label>
            <input
              type="text"
              value={testText}
              onChange={(e) => setTestText(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400/50"
              placeholder="Enter text to preview any voice..."
            />
          </div>

          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Ayatrisya Voices</h3>
            {loading ? (
              <p className="text-xs text-slate-400">Loading voice profiles...</p>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {systemProfiles.map((p) => {
                  const active = selectedId === p.id;
                  return (
                    <div
                      key={p.id}
                      className={`flex flex-col justify-between rounded-xl border p-3 transition-colors ${
                        active ? 'border-cyan-400/50 bg-cyan-500/10' : 'border-white/[.08] bg-white/[.02]'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-medium">{p.name}</span>
                          {active && <CheckCircle2 size={14} className="text-cyan-400" />}
                        </div>
                        <p className="mt-1 text-[11px] leading-4 text-slate-400">{p.description}</p>
                      </div>
                      <div className="mt-3 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handlePreview(p.id)}
                          className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] px-2.5 py-1 text-[11px] hover:bg-white/[.1]"
                        >
                          {previewingId === p.id ? <Volume2 size={12} className="text-cyan-400" /> : <Play size={12} />}
                          <span>{previewingId === p.id ? 'Playing...' : 'Preview'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSelect(p.id)}
                          className={`rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                            active ? 'bg-cyan-500/20 text-cyan-200' : 'bg-violet-600/30 text-violet-100 hover:bg-violet-600/50'
                          }`}
                        >
                          {active ? 'Selected' : 'Use Voice'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Your Custom Profiles</h3>
              <button
                type="button"
                onClick={() => setShowCreate(!showCreate)}
                className="flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20"
                data-testid="button-new-voice-profile"
              >
                <Plus size={13} />
                <span>New Profile</span>
              </button>
            </div>

            {showCreate && (
              <form
                onSubmit={handleCreateProfile}
                className="mb-4 space-y-3 rounded-xl border border-white/10 bg-white/[.03] p-4"
                data-testid="form-create-voice-profile"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-300">Profile Name</label>
                    <input
                      type="text"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="e.g., My Narrator"
                      className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-300">Base Timbre</label>
                    <select
                      value={newBaseVoice}
                      onChange={(e) => setNewBaseVoice(e.target.value as any)}
                      className="w-full rounded-lg border border-white/10 bg-[#12131c] px-2.5 py-1.5 text-xs"
                    >
                      <option value="ayatrisya-aura">Ayatrisya Aura (Warm Female)</option>
                      <option value="ayatrisya-orion">Ayatrisya Orion (Deep Baritone)</option>
                      <option value="ayatrisya-aria">Ayatrisya Aria (Bright Expressive)</option>
                      <option value="ayatrisya-vega">Ayatrisya Vega (Calm Studio Male)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-300">Language</label>
                    <select
                      value={newLanguage}
                      onChange={(e) => setNewLanguage(e.target.value)}
                      className="w-full rounded-lg border border-white/10 bg-[#12131c] px-2.5 py-1.5 text-xs"
                    >
                      {LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>{l.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-300">Speaking Style</label>
                    <select
                      value={newStyle}
                      onChange={(e) => setNewStyle(e.target.value as any)}
                      className="w-full rounded-lg border border-white/10 bg-[#12131c] px-2.5 py-1.5 text-xs"
                    >
                      {STYLES.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-[11px] text-slate-300">
                    Speed ({newSpeed.toFixed(2)}x)
                    <input
                      type="range"
                      min="0.75"
                      max="1.5"
                      step="0.05"
                      value={newSpeed}
                      onChange={(e) => setNewSpeed(Number(e.target.value))}
                      className="mt-1 w-full accent-cyan-400"
                    />
                  </label>
                  <label className="block text-[11px] text-slate-300">
                    Pitch ({newPitch.toFixed(2)})
                    <input
                      type="range"
                      min="0.8"
                      max="1.3"
                      step="0.05"
                      value={newPitch}
                      onChange={(e) => setNewPitch(Number(e.target.value))}
                      className="mt-1 w-full accent-cyan-400"
                    />
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5 text-[11px] text-slate-300 hover:bg-white/[.05]">
                    <Upload size={12} />
                    <span>{sampleName || 'Upload permitted voice sample (WAV/MP3, optional)'}</span>
                    <input type="file" accept="audio/wav,audio/mpeg" onChange={handleSampleUpload} className="hidden" />
                  </label>
                </div>

                <div className="space-y-2 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-[11px] text-amber-100">
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={consentConfirmed}
                      onChange={(e) => setConsentConfirmed(e.target.checked)}
                      className="mt-0.5 accent-cyan-400"
                      data-testid="checkbox-voice-consent"
                    />
                    <span>I give explicit consent to store this voice profile configuration.</span>
                  </label>
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={authorizedOwner}
                      onChange={(e) => setAuthorizedOwner(e.target.checked)}
                      className="mt-0.5 accent-cyan-400"
                      data-testid="checkbox-voice-authorized"
                    />
                    <span>I confirm this is my own voice or I have explicit legal authorization (no unauthorized impersonation).</span>
                  </label>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCreate(false)}
                    className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                    data-testid="button-save-voice-profile"
                  >
                    {saving ? 'Saving...' : 'Create Profile'}
                  </button>
                </div>
              </form>
            )}

            {customProfiles.length === 0 ? (
              <p className="text-xs text-slate-500">No custom voice profiles yet.</p>
            ) : (
              <div className="space-y-2">
                {customProfiles.map((cp) => (
                  <div
                    key={cp.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[.08] bg-white/[.02] px-3 py-2.5"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium">{cp.name}</span>
                        {cp.isDefault && (
                          <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] text-cyan-200">Default</span>
                        )}
                      </div>
                      <span className="text-[11px] text-slate-400">
                        {cp.language} · {cp.style} · {cp.speed}x
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handlePreview(cp.id)}
                        className="rounded-lg border border-white/10 px-2 py-1 text-[11px] hover:bg-white/[.08]"
                      >
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSetDefault(cp.id)}
                        className="rounded-lg border border-white/10 px-2 py-1 text-[11px] hover:bg-white/[.08]"
                      >
                        Set Default
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(cp.id)}
                        aria-label={`Delete ${cp.name}`}
                        className="rounded-lg p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
