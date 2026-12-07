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

    const particles: Particle[] = Array.from({ length: 26 }, (_, i) => ({
      angle: (i / 26) * Math.PI * 2,
      radius: 0.34 + (i % 5) * 0.09,
      speed: 0.004 + (i % 3) * 0.003,
      size: 1.2 + (i % 3) * 0.7,
      alpha: 0.28 + (i % 4) * 0.14,
    }));

    let smoothAmp = 0;
    let t = 0;
    let rafId = 0;

    const renderFrame = () => {
      const currentState = stateRef.current;
      const isReduced = reducedRef.current;
      const rawAmp = currentState === 'listening' || currentState === 'speaking' ? getAmpRef.current() : 0;
      smoothAmp += (rawAmp - smoothAmp) * 0.18;
      if (!isReduced) t += 0.016;

      const cx = size / 2;
      const cy = size / 2;
      ctx.clearRect(0, 0, size, size);

      // State palette (purple + electric cyan core, amber/rose on error/reconnecting)
      const isErr = currentState === 'error' || currentState === 'reconnecting';
      const primaryRgb = isErr ? '245, 158, 11' : currentState === 'listening' ? '34, 211, 238' : '139, 92, 246';
      const secondaryRgb = isErr ? '244, 63, 94' : '34, 211, 238';

      const breathe = isReduced ? 0 : Math.sin(t * 1.4) * 0.03;
      const ampScale = currentState === 'listening' || currentState === 'speaking' ? smoothAmp * 0.22 : 0;
      const baseRadius = size * 0.24 * (1 + breathe + ampScale);

      // Soft volumetric outer glow
      const glowRadius = size * (0.44 + ampScale * 0.35);
      const glow = ctx.createRadialGradient(cx, cy, baseRadius * 0.2, cx, cy, glowRadius);
      glow.addColorStop(0, `rgba(${primaryRgb}, ${0.32 + smoothAmp * 0.3})`);
      glow.addColorStop(0.55, `rgba(${secondaryRgb}, ${0.12 + smoothAmp * 0.15})`);
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, glowRadius, 0, Math.PI * 2);
      ctx.fill();

      // Concentric translucent rings
      const ringCount = 3;
      for (let r = 0; r < ringCount; r++) {
        const ringRadius = baseRadius * (1.28 + r * 0.26) + (r === 0 ? smoothAmp * 10 : smoothAmp * 5);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate((r % 2 === 0 ? 1 : -1) * t * (0.35 + r * 0.15));
        ctx.strokeStyle = `rgba(${r % 2 === 0 ? primaryRgb : secondaryRgb}, ${0.22 - r * 0.04 + smoothAmp * 0.2})`;
        ctx.lineWidth = r === 0 ? 1.6 : 1;
        if (currentState === 'thinking' || currentState === 'generating_speech' || currentState === 'reconnecting') {
          ctx.setLineDash([12, 8]);
        } else if (currentState === 'transcribing') {
          ctx.setLineDash([6, 6]);
        }
        ctx.beginPath();
        ctx.arc(0, 0, ringRadius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Live sound-wave bars around ring during listening, speaking, or transcribing
      if (!isReduced && (currentState === 'listening' || currentState === 'speaking' || currentState === 'transcribing')) {
        const bars = 36;
        const ringBase = baseRadius * 1.15;
        ctx.strokeStyle = `rgba(${secondaryRgb}, ${0.45 + smoothAmp * 0.45})`;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        for (let i = 0; i < bars; i++) {
          const angle = (i / bars) * Math.PI * 2 + t * 0.4;
          const wave =
            currentState === 'transcribing'
              ? Math.max(0.15, (Math.sin(t * 6 + i * 0.45) + 1) * 0.35)
              : smoothAmp * (0.55 + Math.sin(t * 7 + i * 0.7) * 0.45);
          const barLen = 3 + wave * 18;
          const x1 = cx + Math.cos(angle) * ringBase;
          const y1 = cy + Math.sin(angle) * ringBase;
          const x2 = cx + Math.cos(angle) * (ringBase + barLen);
          const y2 = cy + Math.sin(angle) * (ringBase + barLen);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
      }

      // Floating / inward-flowing particles
      if (!isReduced) {
        for (const pt of particles) {
          pt.angle += pt.speed * (currentState === 'thinking' ? 2.4 : 1);
          if (currentState === 'thinking') {
            pt.radius -= 0.0025;
            if (pt.radius < 0.14) pt.radius = 0.78;
          } else {
            pt.radius += Math.sin(t * 2 + pt.angle) * 0.0005;
          }
          const pr = size * 0.46 * pt.radius + smoothAmp * 12;
          const px = cx + Math.cos(pt.angle) * pr;
          const py = cy + Math.sin(pt.angle) * pr;
          ctx.fillStyle = `rgba(${secondaryRgb}, ${pt.alpha})`;
          ctx.beginPath();
          ctx.arc(px, py, pt.size, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Central volumetric orb core
      const coreGrad = ctx.createRadialGradient(
        cx - baseRadius * 0.28,
        cy - baseRadius * 0.28,
        baseRadius * 0.1,
        cx,
        cy,
        baseRadius,
      );
      coreGrad.addColorStop(0, `rgba(255, 255, 255, 0.92)`);
      coreGrad.addColorStop(0.35, `rgba(${secondaryRgb}, 0.85)`);
      coreGrad.addColorStop(0.75, `rgba(${primaryRgb}, 0.9)`);
      coreGrad.addColorStop(1, `rgba(16, 17, 24, 0.95)`);

      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius, 0, Math.PI * 2);
      ctx.fill();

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
      className="relative inline-flex aspect-square max-w-full items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer transition-transform active:scale-95"
      style={{ width: size, maxWidth: '100%', aspectRatio: '1 / 1' }}
    >
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', aspectRatio: '1 / 1' }} className="block rounded-full" />
    </button>
  );
}
