import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { getSelectedVoiceProfileId, streamServerTts } from './voice-client';
import { AudioChunkPlayer, cleanTextForSpeech, speakText, type SpeechPlayHandle } from './voice-utils';

interface MessageTtsButtonProps {
  content: string;
  messageId: string;
}

export function MessageTtsButton({ content, messageId }: MessageTtsButtonProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [rate, setRate] = useState(1.0);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);

  const handleRef = useRef<SpeechPlayHandle | null>(null);
  const playerRef = useRef<AudioChunkPlayer | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      handleRef.current?.stop();
      playerRef.current?.dispose();
    };
  }, []);

  const stopAll = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    handleRef.current?.stop();
    handleRef.current = null;
    playerRef.current?.stop();
    setIsPlaying(false);
    setIsPaused(false);
  };

  const startPlayback = async (targetRate: number) => {
    stopAll();
    const cleaned = cleanTextForSpeech(content);
    if (!cleaned.trim()) return;

    const ac = new AbortController();
    abortRef.current = ac;

    if (!playerRef.current) {
      playerRef.current = new AudioChunkPlayer();
    }
    const player = playerRef.current;
    player.setRate(targetRate);
    player.setCallbacks({
      onStart: () => {
        setIsPlaying(true);
        setIsPaused(false);
      },
      onIdle: () => {
        setIsPlaying(false);
        setIsPaused(false);
      },
      onError: () => {
        setIsPlaying(false);
        setIsPaused(false);
      },
    });

    try {
      setIsPlaying(true);
      setIsPaused(false);
      await streamServerTts(
        {
          text: cleaned,
          voice: getSelectedVoiceProfileId(),
          speed: targetRate,
          signal: ac.signal,
        },
        (chunk) => {
          if (!ac.signal.aborted) {
            player.enqueueBase64(chunk.audioBase64, chunk.mimeType);
          }
        },
      );
      if (!player.hasPending() && !ac.signal.aborted) {
        setIsPlaying(false);
      }
    } catch {
      if (ac.signal.aborted) return;
      // Fallback to browser SpeechSynthesis if offline or server unavailable
      const handle = speakText(cleaned, {
        rate: targetRate,
        onStart: () => {
          setIsPlaying(true);
          setIsPaused(false);
        },
        onEnd: () => {
          setIsPlaying(false);
          setIsPaused(false);
        },
        onError: () => {
          setIsPlaying(false);
          setIsPaused(false);
        },
      });
      handleRef.current = handle;
    }
  };

  const handleToggle = () => {
    if (isPlaying) {
      if (isPaused) {
        playerRef.current?.resume();
        handleRef.current?.resume();
        setIsPaused(false);
      } else {
        playerRef.current?.pause();
        handleRef.current?.pause();
        setIsPaused(true);
      }
      return;
    }
    void startPlayback(rate);
  };

  const changeRate = (newRate: number) => {
    setRate(newRate);
    setShowSpeedMenu(false);
    playerRef.current?.setRate(newRate);
    if (isPlaying && handleRef.current) {
      void startPlayback(newRate);
    }
  };

  return (
    <div className="relative inline-flex items-center gap-0.5">
      <button
        type="button"
        onClick={handleToggle}
        className={`chat-action grid size-9 place-items-center rounded-lg transition-colors ${
          isPlaying
            ? 'bg-teal-500/20 text-teal-300 hover:bg-teal-500/30'
            : 'text-slate-400 hover:bg-white/[.07] hover:text-slate-100'
        }`}
        aria-label={
          isPlaying
            ? isPaused
              ? 'Resume reading message aloud'
              : 'Pause reading message aloud'
            : 'Read message aloud with Text-to-Speech'
        }
        title={isPlaying ? (isPaused ? 'Resume' : 'Pause') : 'Read aloud (TTS)'}
        data-testid={`button-tts-${messageId}`}
      >
        {isPlaying ? (
          isPaused ? (
            <Play size={13} className="fill-current text-teal-300" />
          ) : (
            <Pause size={13} className="text-teal-300" />
          )
        ) : (
          <Volume2 size={13} />
        )}
      </button>

      {isPlaying && (
        <button
          type="button"
          onClick={stopAll}
          className="chat-action grid size-7 place-items-center rounded-md text-slate-400 hover:bg-white/[.07] hover:text-rose-300"
          aria-label="Stop reading message aloud"
          title="Stop reading"
          data-testid={`button-tts-stop-${messageId}`}
        >
          <VolumeX size={12} />
        </button>
      )}

      <button
        type="button"
        onClick={() => setShowSpeedMenu(!showSpeedMenu)}
        className="px-1 text-[10px] font-mono font-medium text-slate-400 hover:text-slate-200"
        title="Change reading speed"
        aria-label={`TTS reading speed currently ${rate}x`}
        data-testid={`button-tts-speed-${messageId}`}
      >
        {rate}x
      </button>

      {showSpeedMenu && (
        <div
          className="absolute bottom-full right-0 z-30 mb-1 flex flex-col rounded-lg border border-white/10 bg-[#161720] p-1 shadow-xl backdrop-blur-md"
          role="menu"
        >
          {[0.75, 1.0, 1.25, 1.5].map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => changeRate(s)}
              className={`rounded px-2.5 py-1 text-left font-mono text-xs transition-colors ${
                rate === s
                  ? 'bg-teal-500/20 font-semibold text-teal-300'
                  : 'text-slate-300 hover:bg-white/[.08]'
              }`}
            >
              {s}x
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
