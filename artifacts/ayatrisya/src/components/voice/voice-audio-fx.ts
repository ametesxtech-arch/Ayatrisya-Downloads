/**
 * Web Audio API AnalyserNode controller & subtle sound-effect synthesizer
 * for Ayatrisya Live Voice.
 */

export interface AudioAnalyserHandle {
  getAmplitude: () => number;
  getBins: (target: Uint8Array) => void;
  cleanup: () => void;
}

export function createMicAnalyser(stream: MediaStream): AudioAnalyserHandle {
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;

  if (!AudioCtx) {
    return {
      getAmplitude: () => 0,
      getBins: (t) => t.fill(0),
      cleanup: () => undefined,
    };
  }

  let ctx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let data: Uint8Array<ArrayBuffer> | null = null;

  try {
    ctx = new AudioCtx();
    const source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 64;
    analyser.smoothingTimeConstant = 0.82;
    source.connect(analyser);
    data = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
  } catch {
    return {
      getAmplitude: () => 0,
      getBins: (t) => t.fill(0),
      cleanup: () => undefined,
    };
  }

  return {
    getAmplitude: () => {
      if (!analyser || !data) return 0;
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i];
      const avg = sum / (data.length * 255);
      // Settle to 0 when microphone is silent
      return avg < 0.015 ? 0 : Math.min(1, avg * 2.8);
    },
    getBins: (target: Uint8Array) => {
      if (!analyser || !data) {
        target.fill(0);
        return;
      }
      analyser.getByteFrequencyData(data);
      const len = Math.min(target.length, data.length);
      for (let i = 0; i < len; i++) target[i] = data[i];
    },
    cleanup: () => {
      if (ctx && ctx.state !== 'closed') {
        void ctx.close().catch(() => undefined);
      }
      ctx = null;
      analyser = null;
      data = null;
    },
  };
}

export type VoiceCueType = 'start' | 'listen' | 'complete';

export function playVoiceCue(cue: VoiceCueType, enabled: boolean): void {
  if (!enabled || typeof window === 'undefined') return;
  const AudioCtx =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const now = ctx.currentTime;

    osc.type = 'sine';
    if (cue === 'start') {
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.exponentialRampToValueAtTime(659.25, now + 0.12);
    } else if (cue === 'listen') {
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.1);
    } else {
      osc.frequency.setValueAtTime(659.25, now);
      osc.frequency.exponentialRampToValueAtTime(523.25, now + 0.12);
    }

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.045, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.17);
    osc.onended = () => {
      void ctx.close().catch(() => undefined);
    };
  } catch {
    // Audio cue is optional; ignore autoplay/context restrictions
  }
}
