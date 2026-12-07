import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  MessageSquare,
  Mic,
  MicOff,
  Pause,
  Play,
  RotateCcw,
  Sliders,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  AudioChunkPlayer,
  cleanTextForSpeech,
  createSpeechRecognizer,
  requestMicrophoneAccess,
  type SpeechRecognitionController,
} from './voice-utils';
import {
  getSelectedVoiceProfileId,
  LiveVoiceTransport,
  setSelectedVoiceProfileId,
  type LiveVoiceTurnMetrics,
} from './voice-client';
import { VoiceStudioModal } from './VoiceStudioModal';
import { createMicAnalyser, playVoiceCue, type AudioAnalyserHandle } from './voice-audio-fx';
import { VoiceOrbCanvas, type VoiceOrbState } from './VoiceOrbCanvas';
import { modelClient } from '@/ai/client';
import { applyPersonalization } from '@/ai/personalization';
import { usePrefs } from '@/hooks/use-prefs';
import { repository } from '@/storage/repository';
import { IntelligentMemoryContextManager } from '@/storage/intelligent-memory-context-manager';

interface SpeechToSpeechModalProps {
  conversationId: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  onNewMessage: (role: 'user' | 'assistant', content: string) => Promise<void>;
  onClose: () => void;
}

export type StsState = VoiceOrbState;

interface TranscriptEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  isPartial?: boolean;
}

const STS_CUSTOM_VOICES = [
  { id: 'ayatrisya-aura', label: 'Aura', tag: 'Warm' },
  { id: 'ayatrisya-orion', label: 'Orion', tag: 'Baritone' },
  { id: 'ayatrisya-aria', label: 'Aria', tag: 'Bright' },
  { id: 'ayatrisya-vega', label: 'Vega', tag: 'Calm' },
] as const;

const STATE_LABELS: Record<StsState, { title: string; subtitle: string }> = {
  idle: { title: 'Ready', subtitle: 'Tap the orb or press Space to speak' },
  listening: { title: 'Listening', subtitle: 'Speak naturally — tap orb when finished' },
  transcribing: { title: 'Transcribing', subtitle: 'Finalizing your spoken words' },
  thinking: { title: 'Thinking', subtitle: 'Understanding your message' },
  generating_speech: { title: 'Preparing Voice', subtitle: 'Synthesizing first audio chunk' },
  speaking: { title: 'Speaking', subtitle: 'Tap orb anytime to interrupt' },
  reconnecting: { title: 'Reconnecting', subtitle: 'Restoring voice connection...' },
  error: { title: 'Connection Issue', subtitle: 'Voice pipeline paused' },
};

export function SpeechToSpeechModal({
  conversationId,
  history,
  onNewMessage,
  onClose,
}: SpeechToSpeechModalProps) {
  const { prefs } = usePrefs();
  const [state, setState] = useState<StsState>('idle');
  const [partialUserText, setPartialUserText] = useState('');
  const [streamingAssistantText, setStreamingAssistantText] = useState('');
  const [transcriptTurns, setTranscriptTurns] = useState<TranscriptEntry[]>(() =>
    history.slice(-6).map((h, i) => ({
      id: `init_${i}`,
      role: h.role,
      text: h.role === 'assistant' ? cleanTextForSpeech(h.content) : h.content,
    })),
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [autoListenAfterSpeech, setAutoListenAfterSpeech] = useState(true);
  const [soundEffectsEnabled, setSoundEffectsEnabled] = useState(true);
  const [isPaused, setIsPaused] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState(() => getSelectedVoiceProfileId());
  const [showStudio, setShowStudio] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );
  const [reducedMotion, setReducedMotion] = useState(() =>
    Boolean(prefs.reducedMotion) ||
    (typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches),
  );

  const recognizerRef = useRef<SpeechRecognitionController | null>(null);
  const audioPlayerRef = useRef<AudioChunkPlayer | null>(null);
  const transportRef = useRef<LiveVoiceTransport | null>(null);
  const activeTurnIdRef = useRef<number>(0);
  const turnMetricsRef = useRef<LiveVoiceTurnMetrics | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const micAnalyserRef = useRef<AudioAnalyserHandle | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const localHistoryRef = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>(history);
  const isMountedRef = useRef(true);
  const autoListenTimerRef = useRef<number | null>(null);
  const autoListenRef = useRef(autoListenAfterSpeech);
  const soundFxRef = useRef(soundEffectsEnabled);
  const speakCadenceRef = useRef(0);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<StsState>(state);
  const partialTextRef = useRef(partialUserText);

  autoListenRef.current = autoListenAfterSpeech;
  soundFxRef.current = soundEffectsEnabled;
  stateRef.current = state;
  partialTextRef.current = partialUserText;

  const cleanupMediaAndAudio = useCallback(() => {
    activeTurnIdRef.current += 1;
    transportRef.current?.cancelTurn(activeTurnIdRef.current - 1);
    if (autoListenTimerRef.current !== null) {
      clearTimeout(autoListenTimerRef.current);
      autoListenTimerRef.current = null;
    }
    if (recognizerRef.current) {
      recognizerRef.current.abort();
      recognizerRef.current = null;
    }
    if (audioPlayerRef.current) {
      audioPlayerRef.current.stop();
    }
    if (micAnalyserRef.current) {
      micAnalyserRef.current.cleanup();
      micAnalyserRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    speakCadenceRef.current = 0;
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    playVoiceCue('start', soundFxRef.current);
    if (!transportRef.current) {
      transportRef.current = new LiveVoiceTransport();
      transportRef.current.connect();
    }

    const onOnline = () => {
      setIsOnline(true);
      setState((prev) => (prev === 'reconnecting' ? 'idle' : prev));
    };
    const onOffline = () => {
      setIsOnline(false);
      setState((prev) => (prev === 'thinking' ? 'reconnecting' : prev));
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      isMountedRef.current = false;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      cleanupMediaAndAudio();
      transportRef.current?.close();
      audioPlayerRef.current?.dispose();
    };
  }, [cleanupMediaAndAudio]);

  // Keep newest spoken transcript visible without layout jumps
  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'end' });
  }, [transcriptTurns.length, partialUserText, streamingAssistantText, reducedMotion]);

  // Smooth decay for speaking cadence when not actively playing
  useEffect(() => {
    if (state !== 'speaking' || isPaused) {
      speakCadenceRef.current = 0;
      return undefined;
    }
    let rafId = 0;
    let phase = 0;
    const tick = () => {
      phase += 0.14;
      const base = 0.42 + Math.abs(Math.sin(phase)) * 0.35 + Math.abs(Math.sin(phase * 2.3)) * 0.18;
      speakCadenceRef.current = Math.min(1, base);
      rafId = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(rafId);
  }, [state, isPaused]);

  const getOrbAmplitude = useCallback((): number => {
    if (stateRef.current === 'listening' && micAnalyserRef.current) {
      return isMuted ? 0 : micAnalyserRef.current.getAmplitude();
    }
    if (stateRef.current === 'speaking') {
      const realOut = audioPlayerRef.current?.getOutputAmplitude() ?? 0;
      return realOut > 0.01 ? realOut : speakCadenceRef.current;
    }
    return 0;
  }, [isMuted]);

  const finishSpeakingTurn = useCallback(() => {
    if (!isMountedRef.current) return;
    playVoiceCue('complete', soundFxRef.current);
    setIsPaused(false);
    if (autoListenRef.current) {
      setState('idle');
      autoListenTimerRef.current = window.setTimeout(() => {
        if (isMountedRef.current && autoListenRef.current) {
          void startListening();
        }
      }, 450);
    } else {
      setState('idle');
    }
  }, []);

  const handleUserUtterance = useCallback(
    async (userPrompt: string) => {
      const cleanPrompt = userPrompt.trim();
      if (!cleanPrompt) {
        setState('idle');
        return;
      }

      setState('transcribing');
      setPartialUserText('');
      setTranscriptTurns((prev) => [
        ...prev,
        { id: `u_${Date.now()}`, role: 'user', text: cleanPrompt },
      ]);

      localHistoryRef.current = [...localHistoryRef.current, { role: 'user', content: cleanPrompt }];
      void onNewMessage('user', cleanPrompt);

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setState('reconnecting');
        setErrorMessage('Network disconnected. Reconnect to continue your voice conversation.');
        return;
      }

      setState('thinking');
      setStreamingAssistantText('');

      const turnId = ++activeTurnIdRef.current;
      const turnT0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const metrics: LiveVoiceTurnMetrics = {
        turnId,
        micCaptureMs: 0,
        eouDetectedMs: 0,
        firstSttPartialMs: null,
        finalSttMs: 0,
        firstAiTokenMs: null,
        firstSentenceMs: null,
        firstTtsChunkMs: null,
        firstAudiblePlaybackMs: null,
        totalCompletionMs: null,
      };
      turnMetricsRef.current = metrics;

      const ac = new AbortController();
      abortControllerRef.current = ac;

      if (!audioPlayerRef.current) {
        audioPlayerRef.current = new AudioChunkPlayer();
      }
      if (!transportRef.current) {
        transportRef.current = new LiveVoiceTransport();
        transportRef.current.connect();
      }
      const player = audioPlayerRef.current;
      const transport = transportRef.current;
      player.stop();

      let serverTtsSucceeded = false;
      let serverTtsFailed = false;
      let sentenceBuf = '';
      let nextSeq = 0;
      let pendingCount = 0;
      const MAX_PENDING_SENTENCES = 6;
      let ttsChain = Promise.resolve();
      let streamFinished = false;

      player.setCallbacks({
        onStart: () => {
          if (!isMountedRef.current || ac.signal.aborted || activeTurnIdRef.current !== turnId) return;
          if (metrics.firstAudiblePlaybackMs === null) {
            metrics.firstAudiblePlaybackMs = Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - turnT0) * 100) / 100;
          }
          setState('speaking');
          setIsPaused(false);
        },
        onIdle: () => {
          if (streamFinished && serverTtsSucceeded && !ac.signal.aborted && activeTurnIdRef.current === turnId) {
            metrics.totalCompletionMs = Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - turnT0) * 100) / 100;
            if (typeof window !== 'undefined') {
              (window as any).__AYATRISYA_VOICE_METRICS__ = metrics;
            }
            finishSpeakingTurn();
          }
        },
      });

      const enqueueSentenceTts = (rawSentence: string) => {
        const cleaned = cleanTextForSpeech(rawSentence);
        if (!cleaned || serverTtsFailed || ac.signal.aborted || activeTurnIdRef.current !== turnId) return;
        if (pendingCount >= MAX_PENDING_SENTENCES) return;

        const seq = nextSeq++;
        pendingCount += 1;
        if (seq === 0 && metrics.firstSentenceMs === null) {
          metrics.firstSentenceMs = Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - turnT0) * 100) / 100;
          setState((prev) => (prev === 'thinking' ? 'generating_speech' : prev));
        }

        ttsChain = ttsChain.then(async () => {
          if (ac.signal.aborted || !isMountedRef.current || serverTtsFailed || activeTurnIdRef.current !== turnId) {
            pendingCount = Math.max(0, pendingCount - 1);
            return;
          }
          try {
            const blob = await transport.synthesizeChunk({
              turnId,
              seq,
              text: cleaned,
              voice: selectedVoice,
              signal: ac.signal,
            });
            if (ac.signal.aborted || !isMountedRef.current || activeTurnIdRef.current !== turnId) return;
            if (metrics.firstTtsChunkMs === null) {
              metrics.firstTtsChunkMs = Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - turnT0) * 100) / 100;
            }
            serverTtsSucceeded = true;
            setState('speaking');
            player.enqueueBlob(blob);
          } catch {
            serverTtsFailed = true;
          } finally {
            pendingCount = Math.max(0, pendingCount - 1);
          }
        });
      };

      try {
        let personalizedMessages = localHistoryRef.current;
        if (prefs.personalization.enabled && prefs.personalization.useMemory) {
          try {
            const memoryMgr = new IntelligentMemoryContextManager(repository);
            const ctxPkg = await memoryMgr.buildContextPackage(cleanPrompt, {
              currentConversationId: conversationId,
            });
            personalizedMessages = applyPersonalization(localHistoryRef.current, prefs.personalization, {
              memories: ctxPkg.rankedMemories,
              memorySummary: ctxPkg.summaryContext,
              knowledgePassages: ctxPkg.knowledgePassages,
              pastConversationExcerpts: ctxPkg.pastConversationExcerpts,
            });
          } catch {
            // Continue safely without blocking voice turn
          }
        }

        const job = modelClient.submitJob({
          kind: 'chat',
          messages: personalizedMessages,
          options: {
            model: prefs.model,
            mode: prefs.mode,
            signal: ac.signal,
            onToken: (tok) => {
              if (!isMountedRef.current || ac.signal.aborted || activeTurnIdRef.current !== turnId) return;
              if (metrics.firstAiTokenMs === null) {
                metrics.firstAiTokenMs = Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - turnT0) * 100) / 100;
              }
              setStreamingAssistantText((prev) => prev + tok);
              sentenceBuf += tok;
              const match = sentenceBuf.match(/^([\s\S]*?[.!?।])\s+([\s\S]*)$/);
              if (match && match[1].trim().length >= 16) {
                const readySentence = match[1];
                sentenceBuf = match[2];
                enqueueSentenceTts(readySentence);
              } else if (sentenceBuf.length >= 160) {
                // Intelligent clause boundary split for long run-on sentences without splitting words
                const clause = sentenceBuf.match(/^([\s\S]{60,}?[,;:])\s+([\s\S]+)$/);
                if (clause) {
                  sentenceBuf = clause[2];
                  enqueueSentenceTts(clause[1]);
                }
              }
            },
          },
        });

        const response = await job.result;
        if (ac.signal.aborted || !isMountedRef.current) return;

        if (sentenceBuf.trim()) {
          enqueueSentenceTts(sentenceBuf);
          sentenceBuf = '';
        }
        streamFinished = true;

        if (
          prefs.personalization.enabled &&
          prefs.personalization.useMemory &&
          prefs.personalization.autoMemoryCollection !== false
        ) {
          void (async () => {
            try {
              const memoryMgr = new IntelligentMemoryContextManager(repository);
              await memoryMgr.processTurnAndExtractMemories(cleanPrompt, response, { conversationId });
            } catch { }
          })();
        }

        const spokenClean = cleanTextForSpeech(response);
        setStreamingAssistantText('');
        setTranscriptTurns((prev) => [
          ...prev,
          { id: `a_${Date.now()}`, role: 'assistant', text: spokenClean || response },
        ]);
        localHistoryRef.current = [...localHistoryRef.current, { role: 'assistant', content: response }];
        void onNewMessage('assistant', response);

        await ttsChain;
        if (ac.signal.aborted || !isMountedRef.current) return;

        if (serverTtsSucceeded) {
          if (!player.hasPending()) {
            finishSpeakingTurn();
          }
        } else {
          setIsPaused(false);
          setErrorMessage('Cloud custom voice is waking up or temporarily unreachable. Tap Retry to speak with Ayatrisya.');
          setState(typeof navigator !== 'undefined' && navigator.onLine === false ? 'reconnecting' : 'error');
        }
      } catch (err: any) {
        if (!ac.signal.aborted && isMountedRef.current) {
          setStreamingAssistantText('');
          setErrorMessage(err?.message || 'Unable to reach Ayatrisya right now. Please try again.');
          setState(typeof navigator !== 'undefined' && navigator.onLine === false ? 'reconnecting' : 'error');
        }
      }
    },
    [conversationId, finishSpeakingTurn, onNewMessage, prefs, selectedVoice],
  );

  const startListening = useCallback(async () => {
    if (audioPlayerRef.current) {
      audioPlayerRef.current.stop();
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setErrorMessage(null);
    setPartialUserText('');
    setIsPaused(false);

    try {
      if (!streamRef.current) {
        streamRef.current = await requestMicrophoneAccess();
      }
      if (!micAnalyserRef.current && streamRef.current) {
        micAnalyserRef.current = createMicAnalyser(streamRef.current);
      }

      const recognizer = createSpeechRecognizer({
        continuous: false,
        onStart: () => {
          if (!isMountedRef.current) return;
          setState('listening');
          playVoiceCue('listen', soundFxRef.current);
        },
        onResult: (text, isFinal) => {
          if (!isMountedRef.current) return;
          setPartialUserText(text);
          if (isFinal && text.trim()) {
            void handleUserUtterance(text.trim());
          }
        },
        onError: (err) => {
          if (!isMountedRef.current) return;
          setErrorMessage(err);
          setState('error');
        },
        onEnd: () => {
          if (!isMountedRef.current) return;
          setState((curr) => (curr === 'listening' ? 'idle' : curr));
        },
      });

      recognizerRef.current = recognizer;
      recognizer.start();
    } catch (err: any) {
      if (!isMountedRef.current) return;
      setErrorMessage(err?.message || 'Microphone access was denied or unavailable.');
      setState('error');
    }
  }, [handleUserUtterance]);

  const stopListening = useCallback(() => {
    if (recognizerRef.current) {
      recognizerRef.current.stop();
      recognizerRef.current = null;
    }
    const pending = partialTextRef.current.trim();
    if (pending && stateRef.current === 'listening') {
      void handleUserUtterance(pending);
    } else {
      setState('idle');
    }
  }, [handleUserUtterance]);

  const handleInterrupt = useCallback(() => {
    if (audioPlayerRef.current) {
      audioPlayerRef.current.stop();
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsPaused(false);
    void startListening();
  }, [startListening]);

  const togglePauseResume = useCallback(() => {
    const player = audioPlayerRef.current;
    if (!player) return;
    if (isPaused) {
      player.resume();
      setIsPaused(false);
    } else {
      player.pause();
      setIsPaused(true);
    }
  }, [isPaused]);

  // Keyboard shortcuts (Escape to close, Space to start/stop/interrupt)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        cleanupMediaAndAudio();
        onClose();
      } else if (e.code === 'Space' && e.target === document.body) {
        e.preventDefault();
        if (stateRef.current === 'idle') void startListening();
        else if (stateRef.current === 'listening') stopListening();
        else if (stateRef.current === 'speaking') handleInterrupt();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cleanupMediaAndAudio, handleInterrupt, onClose, startListening, stopListening]);

  const labelInfo = STATE_LABELS[state];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#06070b]/90 p-3 sm:p-6 backdrop-blur-lg"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sts-modal-title"
      data-testid="modal-sts"
    >
      <div className="relative flex max-h-[95dvh] sm:max-h-[680px] w-full max-w-2xl flex-col justify-between overflow-y-auto rounded-3xl border border-white/10 bg-gradient-to-b from-[#11131c] via-[#0c0d14] to-[#08090e] p-4 sm:p-6 shadow-2xl">
        {/* TOP HEADER */}
        <header className="flex items-center justify-between border-b border-white/[.08] pb-3">
          <div className="flex items-center gap-2.5">
            <span
              className={`inline-flex size-2.5 rounded-full ${!isOnline || state === 'error' || state === 'reconnecting'
                ? 'bg-amber-400'
                : state === 'listening'
                  ? 'bg-cyan-400 animate-pulse'
                  : 'bg-violet-400'
                }`}
              aria-hidden="true"
            />
            <h2 id="sts-modal-title" className="text-sm font-semibold text-white">
              Ayatrisya Live Voice
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full bg-white/[.05] px-2 py-0.5 text-[10px] text-slate-300">
              {isOnline ? <Wifi size={10} className="text-cyan-400" /> : <WifiOff size={10} className="text-amber-400" />}
              {isOnline ? 'Connected' : 'Offline'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSoundEffectsEnabled((v) => !v)}
              aria-label={soundEffectsEnabled ? 'Mute sound cues' : 'Enable sound cues'}
              title={soundEffectsEnabled ? 'Sound cues on' : 'Sound cues muted'}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[.08] hover:text-white cursor-pointer"
            >
              {soundEffectsEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
            </button>
            <button
              type="button"
              onClick={() => setReducedMotion((v) => !v)}
              aria-label={reducedMotion ? 'Enable full animations' : 'Enable reduced motion'}
              title={reducedMotion ? 'Reduced motion active' : 'Full 60fps animation'}
              className={`rounded-lg px-2 py-1 text-[10px] font-medium cursor-pointer ${reducedMotion
                ? 'bg-violet-500/20 text-violet-200 border border-violet-400/30'
                : 'text-slate-400 hover:bg-white/[.08] hover:text-white'
                }`}
            >
              {reducedMotion ? 'Reduced' : 'Motion'}
            </button>
            <button
              type="button"
              onClick={() => {
                cleanupMediaAndAudio();
                onClose();
              }}
              className="rounded-full p-1.5 text-slate-400 hover:bg-white/[.08] hover:text-white cursor-pointer"
              aria-label="Close voice conversation"
            >
              <X size={18} />
            </button>
          </div>
        </header>

        {/* CENTER ORB & STATE DISPLAY */}
        <div className="relative my-3 flex flex-col items-center justify-center">
          {/* Ambient state-reactive aura glow */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 size-64 rounded-full blur-3xl transition-all duration-700 ${
              reducedMotion ? 'opacity-20' : 'animate-pulse'
            } ${
              state === 'listening'
                ? 'bg-cyan-500/25 scale-110'
                : state === 'speaking'
                  ? 'bg-violet-500/30 scale-115'
                  : state === 'thinking' || state === 'generating_speech'
                    ? 'bg-fuchsia-500/25 scale-105'
                    : state === 'error' || state === 'reconnecting'
                      ? 'bg-amber-500/20 scale-95'
                      : 'bg-indigo-500/15 scale-90'
            }`}
          />
          <div
            className="relative z-10"
            data-testid={
              state === 'idle'
                ? 'button-sts-start-speaking'
                : state === 'speaking'
                  ? 'button-sts-interrupt'
                  : undefined
            }
          >
            <VoiceOrbCanvas
              state={state}
              size={220}
              getAmplitude={getOrbAmplitude}
              reducedMotion={reducedMotion}
              onClick={() => {
                if (state === 'idle') void startListening();
                else if (state === 'listening') stopListening();
                else if (state === 'speaking') handleInterrupt();
                else if (state === 'error' || state === 'reconnecting') void startListening();
              }}
            />
          </div>

          <div className="relative z-10 mt-2 text-center space-y-1.5">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[.04] px-3 py-1 text-sm font-semibold text-white backdrop-blur-sm">
              {state === 'thinking' && <Sparkles size={14} className="text-violet-400 animate-spin" />}
              {(state === 'error' || state === 'reconnecting') && <AlertCircle size={14} className="text-amber-400" />}
              {(state === 'listening' || state === 'speaking' || state === 'generating_speech') && !reducedMotion && (
                <span className="inline-flex items-end gap-0.5 h-3.5" aria-hidden="true">
                  {[0, 1, 2, 3, 4].map((bar) => (
                    <span
                      key={bar}
                      className={`w-0.5 rounded-full ${
                        state === 'listening' ? 'bg-cyan-400' : 'bg-violet-400'
                      } animate-pulse`}
                      style={{
                        height: `${45 + ((bar * 37) % 55)}%`,
                        animationDelay: `${bar * 120}ms`,
                        animationDuration: '680ms',
                      }}
                    />
                  ))}
                </span>
              )}
              <span>{labelInfo.title}</span>
            </div>
            <p className="text-xs text-slate-400">
              {errorMessage && (state === 'error' || state === 'reconnecting') ? errorMessage : labelInfo.subtitle}
            </p>

            {/* Quick 4-Custom-Voice Selector Pills */}
            <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1" role="group" aria-label="Ayatrisya custom voice selector">
              {STS_CUSTOM_VOICES.map((v) => {
                const active = selectedVoice === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => {
                      setSelectedVoice(v.id);
                      setSelectedVoiceProfileId(v.id);
                    }}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-all cursor-pointer border ${
                      active
                        ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-100 shadow-[0_0_12px_rgba(34,211,238,0.25)]'
                        : 'border-white/10 bg-white/[.03] text-slate-400 hover:bg-white/[.08] hover:text-slate-200'
                    }`}
                    title={`Switch to ${v.label} (${v.tag})`}
                  >
                    {v.label} <span className="opacity-65">· {v.tag}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {(state === 'error' || state === 'reconnecting') && (
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void startListening()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/20 border border-amber-400/30 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/30 cursor-pointer"
              >
                <RotateCcw size={13} /> Retry
              </button>
              <button
                type="button"
                onClick={() => {
                  cleanupMediaAndAudio();
                  setErrorMessage(null);
                  setState('idle');
                }}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/[.06] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        {/* LOWER TRANSCRIPT & CONTROLS */}
        <div className="space-y-3">
          <div
            className="h-36 w-full overflow-y-auto rounded-2xl border border-white/[.08] bg-black/40 p-3.5 text-xs leading-relaxed space-y-2.5"
            aria-live="polite"
            data-testid="sts-live-transcript"
          >
            {transcriptTurns.length === 0 && !partialUserText && !streamingAssistantText && (
              <p className="py-8 text-center italic text-slate-500">
                Spoken conversation transcripts appear here in real time.
              </p>
            )}
            {transcriptTurns.map((turn) => (
              <div
                key={turn.id}
                className={`flex ${turn.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-xl px-3 py-2 ${turn.role === 'user'
                    ? 'bg-cyan-500/15 border border-cyan-400/25 text-cyan-100'
                    : 'bg-white/[.04] border border-white/[.08] text-slate-200'
                    }`}
                >
                  <span className="block text-[10px] font-semibold uppercase tracking-wider opacity-70 mb-0.5">
                    {turn.role === 'user' ? 'You' : 'Ayatrisya'}
                  </span>
                  {turn.text}
                </div>
              </div>
            ))}
            {partialUserText && (
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-xl border border-cyan-400/30 bg-cyan-500/10 px-3 py-2 text-cyan-200 italic">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider opacity-70 mb-0.5 not-italic">
                    You (listening)
                  </span>
                  {partialUserText}
                </div>
              </div>
            )}
            {streamingAssistantText && (
              <div className="flex justify-start">
                <div className="max-w-[85%] rounded-xl border border-violet-400/25 bg-violet-500/10 px-3 py-2 text-slate-200">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-violet-300 mb-0.5">
                    Ayatrisya
                  </span>
                  {cleanTextForSpeech(streamingAssistantText)}
                </div>
              </div>
            )}
            <div ref={transcriptEndRef} />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <div className="flex flex-wrap items-center gap-2">
              {state === 'listening' ? (
                <button
                  type="button"
                  onClick={stopListening}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500/20 border border-rose-400/30 px-3.5 py-2 font-medium text-rose-200 hover:bg-rose-500/30 cursor-pointer"
                >
                  <Square size={13} /> Stop Listening
                </button>
              ) : state === 'speaking' ? (
                <>
                  <button
                    type="button"
                    onClick={togglePauseResume}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/[.05] px-3 py-2 text-slate-200 hover:bg-white/[.1] cursor-pointer"
                  >
                    {isPaused ? <Play size={13} /> : <Pause size={13} />}
                    {isPaused ? 'Resume' : 'Pause'}
                  </button>
                  <button
                    type="button"
                    onClick={handleInterrupt}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500/20 border border-cyan-400/30 px-3.5 py-2 font-medium text-cyan-200 hover:bg-cyan-500/30 cursor-pointer"
                  >
                    <Mic size={13} /> Interrupt
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void startListening()}
                  disabled={state === 'thinking' || state === 'generating_speech' || state === 'transcribing'}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 font-medium text-white hover:bg-violet-500 disabled:opacity-40 cursor-pointer"
                >
                  <Mic size={14} /> Speak
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  const next = !isMuted;
                  setIsMuted(next);
                  streamRef.current?.getAudioTracks().forEach((t) => {
                    t.enabled = !next;
                  });
                }}
                aria-label={isMuted ? 'Unmute microphone' : 'Mute microphone'}
                className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-2 text-xs transition-colors cursor-pointer ${isMuted
                  ? 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                  : 'border-white/10 bg-white/[.03] text-slate-300 hover:bg-white/[.08]'
                  }`}
                data-testid="button-sts-mute"
              >
                {isMuted ? <MicOff size={13} /> : <Mic size={13} />}
                <span className="hidden sm:inline">{isMuted ? 'Muted' : 'Mute'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowStudio(true)}
                className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/[.03] px-2.5 py-2 text-xs text-slate-300 hover:bg-white/[.08] cursor-pointer"
                data-testid="button-open-voice-studio"
              >
                <Sliders size={13} />
                <span className="hidden sm:inline">Voice Studio</span>
              </button>
            </div>

            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoListenAfterSpeech}
                onChange={(e) => setAutoListenAfterSpeech(e.target.checked)}
                className="rounded border-white/20 bg-white/10 text-cyan-400 focus:ring-cyan-400"
              />
              <span>Continuous turns</span>
            </label>

            <button
              type="button"
              onClick={() => {
                cleanupMediaAndAudio();
                onClose();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-slate-300 hover:bg-white/[.06] hover:text-white cursor-pointer"
            >
              <MessageSquare size={13} />
              <span>Switch to Text</span>
            </button>
          </div>
        </div>
      </div>
      {showStudio && (
        <VoiceStudioModal
          onSelectVoice={(v) => {
            setSelectedVoice(v);
            setSelectedVoiceProfileId(v);
          }}
          onClose={() => setShowStudio(false)}
        />
      )}
    </div>
  );
}
