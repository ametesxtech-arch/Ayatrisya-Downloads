import React, { useEffect, useRef } from 'react';

export type VoiceOrbState =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'generating_speech'
  | 'speaking'
  | 'reconnecting'
  | 'error';

export interface VoiceOrbCanvasProps {
  state: VoiceOrbState;
  size?: number;
  getAmplitude: () => number;
  reducedMotion?: boolean;
  onClick?: () => void;
  ariaLabel?: string;
  testId?: string;
}

interface Particle {
  angle: number;
  radius: number;
  speed: number;
  size: number;
  alpha: number;
  phaseOffset: number;
}

interface PulseWave {
  progress: number;
  strength: number;
}

export function VoiceOrbCanvas({
  state,
  size = 240,
  getAmplitude,
  reducedMotion = false,
  onClick,
  ariaLabel,
  testId,
}: VoiceOrbCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<VoiceOrbState>(state);
  const getAmpRef = useRef(getAmplitude);
  const reducedRef = useRef(reducedMotion);

  stateRef.current = state;
  getAmpRef.current = getAmplitude;
  reducedRef.current = reducedMotion;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    ctx.scale(dpr, dpr);

    const particles: Particle[] = Array.from({ length: 34 }, (_, i) => ({
      angle: (i / 34) * Math.PI * 2,
      radius: 0.30 + (i % 6) * 0.085,
      speed: 0.005 + (i % 4) * 0.0032,
      size: 1.1 + (i % 3) * 0.65,
      alpha: 0.25 + (i % 5) * 0.12,
      phaseOffset: i * 0.41,
    }));

    const pulseWaves: PulseWave[] = [];
    let smoothAmp = 0;
    let lastPulseAt = 0;
    let t = 0;
    let rafId = 0;

    const renderFrame = () => {
      const currentState = stateRef.current;
      const isReduced = reducedRef.current;
      const rawAmp =
        currentState === 'listening' || currentState === 'speaking'
          ? getAmpRef.current()
          : currentState === 'thinking' || currentState === 'generating_speech'
            ? 0.26 + Math.abs(Math.sin(t * 2.8)) * 0.22
            : 0;
      smoothAmp += (rawAmp - smoothAmp) * 0.2;
      if (!isReduced) t += 0.018;

      const cx = size / 2;
      const cy = size / 2;
      ctx.clearRect(0, 0, size, size);

      // Dynamic state palette
      const isErr = currentState === 'error' || currentState === 'reconnecting';
      const isListening = currentState === 'listening';
      const isSpeaking = currentState === 'speaking';
      const isThinking = currentState === 'thinking' || currentState === 'generating_speech';

      const primaryRgb = isErr
        ? '245, 158, 11'
        : isListening
          ? '34, 211, 238'
          : isThinking
            ? '168, 85, 247'
            : '124, 58, 237';
      const secondaryRgb = isErr
        ? '244, 63, 94'
        : isSpeaking
          ? '56, 189, 248'
          : isThinking
            ? '244, 114, 182'
            : '34, 211, 238';
      const accentRgb = isErr ? '251, 191, 36' : '192, 132, 252';

      const breathe = isReduced ? 0 : Math.sin(t * 1.7) * 0.035;
      const ampScale = isListening || isSpeaking ? smoothAmp * 0.24 : isThinking ? 0.06 : 0;
      const baseRadius = size * 0.23 * (1 + breathe + ampScale);

      // Spawn expanding sonar pulse waves on vocal peaks
      if (!isReduced && (isListening || isSpeaking) && smoothAmp > 0.25 && t - lastPulseAt > 0.42) {
        pulseWaves.push({ progress: 0, strength: Math.min(1, smoothAmp) });
        lastPulseAt = t;
      }

      // 1. Volumetric multi-stop outer aura
      const glowRadius = size * (0.46 + ampScale * 0.45);
      const glow = ctx.createRadialGradient(cx, cy, baseRadius * 0.15, cx, cy, glowRadius);
      glow.addColorStop(0, `rgba(${primaryRgb}, ${0.38 + smoothAmp * 0.32})`);
      glow.addColorStop(0.45, `rgba(${secondaryRgb}, ${0.18 + smoothAmp * 0.18})`);
      glow.addColorStop(0.78, `rgba(${accentRgb}, ${0.06 + smoothAmp * 0.08})`);
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, glowRadius, 0, Math.PI * 2);
      ctx.fill();

      // 2. Expanding sonar shockwave rings
      if (!isReduced) {
        for (let i = pulseWaves.length - 1; i >= 0; i--) {
          const pw = pulseWaves[i];
          pw.progress += 0.024;
          if (pw.progress >= 1) {
            pulseWaves.splice(i, 1);
            continue;
          }
          const r = baseRadius * (1.1 + pw.progress * 1.25);
          const alpha = (1 - pw.progress) * 0.42 * pw.strength;
          ctx.strokeStyle = `rgba(${secondaryRgb}, ${alpha})`;
          ctx.lineWidth = 2.0 * (1 - pw.progress * 0.6);
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // 3. Organic morphing plasma/aurora ribbons (3 overlapping harmonic waves)
      if (!isReduced) {
        const ribbonCount = 3;
        for (let w = 0; w < ribbonCount; w++) {
          const pts = 64;
          const speedMult = isThinking ? 2.1 : isSpeaking ? 1.65 : isListening ? 1.35 : 0.7;
          const morphAmp =
            (isListening || isSpeaking ? 5 + smoothAmp * 16 : isThinking ? 7 : 2.5) *
            (1 - w * 0.18);
          const ribbonBase = baseRadius * (1.08 + w * 0.11);

          ctx.beginPath();
          for (let i = 0; i <= pts; i++) {
            const angle = (i / pts) * Math.PI * 2;
            const n1 = Math.sin(angle * 3 + t * 2.2 * speedMult + w * 2.1);
            const n2 = Math.cos(angle * 5 - t * 1.7 * speedMult + w * 1.3);
            const n3 = Math.sin(angle * 2 + t * 3.1 * speedMult);
            const r = ribbonBase + (n1 * 0.5 + n2 * 0.35 + n3 * 0.15) * morphAmp;
            const x = cx + Math.cos(angle) * r;
            const y = cy + Math.sin(angle) * r;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
          const ribbonRgb = w === 0 ? secondaryRgb : w === 1 ? primaryRgb : accentRgb;
          ctx.strokeStyle = `rgba(${ribbonRgb}, ${0.38 - w * 0.08 + smoothAmp * 0.25})`;
          ctx.lineWidth = w === 0 ? 2.2 : 1.4;
          ctx.stroke();
        }
      }

      // 4. Concentric rotating orbital rings
      const ringCount = 3;
      for (let r = 0; r < ringCount; r++) {
        const ringRadius = baseRadius * (1.34 + r * 0.24) + (r === 0 ? smoothAmp * 9 : smoothAmp * 4);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate((r % 2 === 0 ? 1 : -1) * t * (isThinking ? 1.15 : 0.42 + r * 0.18));
        ctx.strokeStyle = `rgba(${r % 2 === 0 ? primaryRgb : secondaryRgb}, ${0.24 - r * 0.05 + smoothAmp * 0.2})`;
        ctx.lineWidth = r === 0 ? 1.5 : 1;
        if (isThinking || currentState === 'reconnecting') {
          ctx.setLineDash([14, 9]);
        } else if (currentState === 'transcribing') {
          ctx.setLineDash([6, 6]);
        }
        ctx.beginPath();
        ctx.arc(0, 0, ringRadius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // 5. Reactive 48-bar radial frequency spectrum halo
      if (
        !isReduced &&
        (isListening || isSpeaking || currentState === 'transcribing' || isThinking)
      ) {
        const bars = 48;
        const ringBase = baseRadius * 1.16;
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        for (let i = 0; i < bars; i++) {
          const angle = (i / bars) * Math.PI * 2 + t * (isThinking ? 0.9 : 0.45);
          const wave =
            currentState === 'transcribing'
              ? Math.max(0.18, (Math.sin(t * 6.5 + i * 0.5) + 1) * 0.36)
              : isThinking
                ? Math.max(0.14, (Math.sin(t * 5.2 + i * 0.35) + 1) * 0.32)
                : smoothAmp * (0.48 + Math.sin(t * 8.0 + i * 0.65) * 0.52);
          const barLen = 3 + Math.max(0, wave) * 20;
          const x1 = cx + Math.cos(angle) * ringBase;
          const y1 = cy + Math.sin(angle) * ringBase;
          const x2 = cx + Math.cos(angle) * (ringBase + barLen);
          const y2 = cy + Math.sin(angle) * (ringBase + barLen);
          ctx.strokeStyle =
            i % 2 === 0
              ? `rgba(${secondaryRgb}, ${0.42 + smoothAmp * 0.5})`
              : `rgba(${accentRgb}, ${0.32 + smoothAmp * 0.45})`;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
      }

      // 6. Luminous orbiting particles
      if (!isReduced) {
        for (const pt of particles) {
          pt.angle += pt.speed * (isThinking ? 2.6 : isSpeaking ? 1.5 : 1.0);
          if (isThinking) {
            pt.radius -= 0.0028;
            if (pt.radius < 0.14) pt.radius = 0.80;
          } else {
            pt.radius += Math.sin(t * 2.2 + pt.phaseOffset) * 0.0007;
          }
          const pr = size * 0.46 * pt.radius + smoothAmp * 14;
          const px = cx + Math.cos(pt.angle) * pr;
          const py = cy + Math.sin(pt.angle) * pr;
          ctx.fillStyle = `rgba(${secondaryRgb}, ${Math.min(1, pt.alpha + smoothAmp * 0.25)})`;
          ctx.beginPath();
          ctx.arc(px, py, pt.size * (1 + smoothAmp * 0.3), 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 7. Volumetric glassmorphic core with orbiting caustic highlight
      const causticX = isReduced ? cx - baseRadius * 0.28 : cx + Math.cos(t * 1.1) * baseRadius * 0.28;
      const causticY = isReduced ? cy - baseRadius * 0.28 : cy + Math.sin(t * 1.1) * baseRadius * 0.28;
      const coreGrad = ctx.createRadialGradient(
        causticX,
        causticY,
        baseRadius * 0.08,
        cx,
        cy,
        baseRadius,
      );
      coreGrad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
      coreGrad.addColorStop(0.28, `rgba(${secondaryRgb}, 0.88)`);
      coreGrad.addColorStop(0.68, `rgba(${primaryRgb}, 0.92)`);
      coreGrad.addColorStop(1, 'rgba(12, 13, 22, 0.96)');

      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius, 0, Math.PI * 2);
      ctx.fill();

      // Subtle inner rim light
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.18 + smoothAmp * 0.25})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius - 0.8, 0, Math.PI * 2);
      ctx.stroke();

      if (!isReduced) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    renderFrame();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [size, state, reducedMotion]);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel || `Ayatrisya voice orb (${state})`}
      data-testid={testId || 'voice-orb-canvas'}
      data-agent-state={state}
      className="relative inline-flex aspect-square max-w-full items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer transition-transform duration-200 hover:scale-[1.02] active:scale-95"
      style={{ width: size, maxWidth: '100%', aspectRatio: '1 / 1' }}
    >
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', aspectRatio: '1 / 1' }} className="block rounded-full" />
    </button>
  );
}
