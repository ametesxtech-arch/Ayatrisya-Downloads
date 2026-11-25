import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AudioLines,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  Layers,
  Loader2,
  Orbit,
  Slash,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import type { ActivityEvent, ActivityState } from '@/ai/types';

export const ACTIVITY_STATE_LABELS: Record<ActivityState, string> = {
  idle: 'Ready',
  queued: 'Queued',
  thinking: 'Thinking',
  searching: 'Searching the web',
  reading_sources: 'Reading sources',
  synthesizing: 'Synthesizing response',
  generating: 'Writing response',
  building: 'Building your project',
  receiving_attachment: 'Receiving media',
  validating_attachment: 'Validating media',
  inspecting_image: 'Inspecting image',
  preparing_image: 'Preparing image preview',
  analyzing_image: 'Analyzing image',
  inspecting_video: 'Inspecting video',
  extracting_video_frames: 'Extracting frames',
  analyzing_video: 'Analyzing video',
  processing_audio: 'Processing audio',
  reading_document: 'Reading document',
  synthesizing_multimodal_response: 'Combining information',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const TERMINAL_STATES = new Set<ActivityState>(['idle', 'completed', 'failed', 'cancelled']);
const IMMEDIATE_STATES = new Set<ActivityState>(['idle', 'queued', 'generating', 'completed', 'failed', 'cancelled']);

export interface ActivityMachineSnapshot {
  state: ActivityState;
  detail: string;
  sourceCount?: number;
  fileCount?: number;
  history: ActivityEvent[];
}

export function useActivityStateMachine() {
  const [snapshot, setSnapshot] = useState<ActivityMachineSnapshot>({
    state: 'idle',
    detail: '',
    history: [],
  });

  const lastVisualUpdateRef = useRef<number>(0);
  const pendingTimerRef = useRef<number | null>(null);
  const latestEventRef = useRef<ActivityEvent | null>(null);

  const clearPendingTimer = useCallback(() => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
  }, []);

  const reset = useCallback(() => {
    clearPendingTimer();
    latestEventRef.current = null;
    lastVisualUpdateRef.current = 0;
    setSnapshot({ state: 'idle', detail: '', history: [] });
  }, [clearPendingTimer]);

  const dispatchActivity = useCallback(
    (event: ActivityEvent) => {
      const normalized: ActivityEvent = {
        ...event,
        id: event.id ?? `${event.state}-${event.timestamp}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: event.timestamp || Date.now(),
      };
      latestEventRef.current = normalized;

      // Record in history immediately (never fabricate, dedupe rapid identical repeats)
      setSnapshot((prev) => {
        const last = prev.history[prev.history.length - 1];
        const isDuplicate =
          last &&
          last.state === normalized.state &&
          last.detail === normalized.detail &&
          Math.abs(normalized.timestamp - last.timestamp) < 150;
        const nextHistory = isDuplicate ? prev.history : [...prev.history, normalized];

        const now = Date.now();
        const elapsed = now - lastVisualUpdateRef.current;
        const shouldApplyImmediately =
          IMMEDIATE_STATES.has(normalized.state) || prev.state === 'idle' || elapsed >= 180;

        if (shouldApplyImmediately) {
          clearPendingTimer();
          lastVisualUpdateRef.current = now;
          return {
            state: normalized.state,
            detail: normalized.detail,
            sourceCount: normalized.sourceCount ?? prev.sourceCount,
            fileCount: normalized.fileCount ?? prev.fileCount,
            history: nextHistory,
          };
        }

        // Smooth anti-flicker debounce for rapid intermediate transitions
        clearPendingTimer();
        pendingTimerRef.current = window.setTimeout(() => {
          pendingTimerRef.current = null;
          const pending = latestEventRef.current;
          if (!pending) return;
          lastVisualUpdateRef.current = Date.now();
          setSnapshot((cur) => ({
            state: pending.state,
            detail: pending.detail,
            sourceCount: pending.sourceCount ?? cur.sourceCount,
            fileCount: pending.fileCount ?? cur.fileCount,
            history: cur.history,
          }));
        }, Math.max(40, 180 - elapsed));

        return {
          ...prev,
          sourceCount: normalized.sourceCount ?? prev.sourceCount,
          fileCount: normalized.fileCount ?? prev.fileCount,
          history: nextHistory,
        };
      });
    },
    [clearPendingTimer],
  );

  useEffect(() => () => clearPendingTimer(), [clearPendingTimer]);

  return {
    snapshot,
    dispatchActivity,
    reset,
  };
}

function useReducedMotionEffective(userReducedMotion: boolean, animationIntensity: 'full' | 'subtle' | 'none') {
  const [osReduced, setOsReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  const [pageHidden, setPageHidden] = useState(() =>
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setOsReduced(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => setPageHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  return {
    reducedMotion: osReduced || userReducedMotion || animationIntensity === 'none',
    subtleMotion: animationIntensity === 'subtle',
    paused: pageHidden,
  };
}

function ActivityGlyph({
  state,
  reducedMotion,
  paused,
}: {
  state: ActivityState;
  reducedMotion: boolean;
  paused: boolean;
}) {
  const animClass = reducedMotion || paused ? 'activity-anim-static' : '';

  switch (state) {
    case 'queued':
      return (
        <span className={`activity-glyph activity-glyph-queued ${animClass}`} aria-hidden="true">
          <Loader2 size={14} className={reducedMotion || paused ? '' : 'animate-spin'} />
        </span>
      );

    case 'thinking':
      return (
        <span className={`activity-glyph activity-glyph-thinking ${animClass}`} aria-hidden="true">
          <svg viewBox="0 0 24 24" className="size-4" fill="none">
            <path
              d="M6 12L12 6L18 12L12 18Z"
              className="activity-neural-link"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <circle cx="6" cy="12" r="2" fill="currentColor" className="activity-neural-node activity-node-1" />
            <circle cx="12" cy="6" r="2" fill="currentColor" className="activity-neural-node activity-node-2" />
            <circle cx="18" cy="12" r="2" fill="currentColor" className="activity-neural-node activity-node-3" />
            <circle cx="12" cy="18" r="2" fill="currentColor" className="activity-neural-node activity-node-4" />
          </svg>
        </span>
      );

    case 'searching':
      return (
        <span className={`activity-glyph activity-glyph-searching ${animClass}`} aria-hidden="true">
          <Globe size={14} className="relative z-10" />
          {!reducedMotion && !paused && <span className="activity-search-beam" />}
        </span>
      );

    case 'reading_sources':
    case 'reading_document':
      return (
        <span className={`activity-glyph activity-glyph-reading ${animClass}`} aria-hidden="true">
          <FileText size={14} className="relative z-10" />
          {!reducedMotion && !paused && <span className="activity-doc-scan" />}
        </span>
      );

    case 'receiving_attachment':
    case 'validating_attachment':
      return (
        <span className={`activity-glyph activity-glyph-thinking ${animClass}`} aria-hidden="true">
          <UploadCloud size={14} className="relative z-10" />
        </span>
      );

    case 'inspecting_image':
    case 'preparing_image':
    case 'analyzing_image':
      return (
        <span className={`activity-glyph activity-glyph-image ${animClass}`} aria-hidden="true">
          <ImageIcon size={14} className="relative z-10" />
          {!reducedMotion && !paused && <span className="activity-image-scan" />}
        </span>
      );

    case 'inspecting_video':
    case 'extracting_video_frames':
    case 'analyzing_video':
      return (
        <span className={`activity-glyph activity-glyph-video ${animClass}`} aria-hidden="true">
          <Film size={14} className="relative z-10" />
          {!reducedMotion && !paused && <span className="activity-video-strip" />}
        </span>
      );

    case 'processing_audio':
      return (
        <span className={`activity-glyph activity-glyph-audio ${animClass}`} aria-hidden="true">
          {!reducedMotion && !paused ? (
            <span className="activity-waveform" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          ) : (
            <AudioLines size={14} />
          )}
        </span>
      );

    case 'synthesizing_multimodal_response':
      return (
        <span className={`activity-glyph activity-glyph-multimodal ${animClass}`} aria-hidden="true">
          <Orbit size={14} className="relative z-10" />
        </span>
      );

    case 'synthesizing':
      return (
        <span className={`activity-glyph activity-glyph-synthesizing ${animClass}`} aria-hidden="true">
          <Layers size={14} className="relative z-10" />
        </span>
      );

    case 'building':
      return (
        <span className={`activity-glyph activity-glyph-building ${animClass}`} aria-hidden="true">
          <Code2 size={14} className="relative z-10" />
        </span>
      );

    case 'generating':
      return (
        <span className={`activity-glyph activity-glyph-generating ${animClass}`} aria-hidden="true">
          <Sparkles size={14} />
        </span>
      );

    case 'completed':
      return (
        <span className="activity-glyph activity-glyph-completed" aria-hidden="true">
          <CheckCircle2 size={14} />
        </span>
      );

    case 'failed':
      return (
        <span className="activity-glyph activity-glyph-failed" aria-hidden="true">
          <AlertCircle size={14} />
        </span>
      );

    case 'cancelled':
      return (
        <span className="activity-glyph activity-glyph-cancelled" aria-hidden="true">
          <Slash size={14} />
        </span>
      );

    default:
      return null;
  }
}

export interface ActivityIndicatorProps {
  snapshot: ActivityMachineSnapshot;
  reducedMotion?: boolean;
  animationIntensity?: 'full' | 'subtle' | 'none';
  onRetry?: () => void;
  className?: string;
}

export function ActivityIndicator({
  snapshot,
  reducedMotion: userReducedMotion = false,
  animationIntensity = 'full',
  onRetry,
  className = '',
}: ActivityIndicatorProps) {
  const [expanded, setExpanded] = useState(false);
  const { reducedMotion, subtleMotion, paused } = useReducedMotionEffective(userReducedMotion, animationIntensity);

  const { state, detail, sourceCount, fileCount, history } = snapshot;

  const isTerminal = TERMINAL_STATES.has(state);
  const label = ACTIVITY_STATE_LABELS[state] ?? 'Working';

  const countSuffix = useMemo(() => {
    if (state === 'reading_sources' && typeof sourceCount === 'number' && sourceCount > 0) {
      return ` · ${sourceCount} ${sourceCount === 1 ? 'source' : 'sources'}`;
    }
    if (state === 'building' && typeof fileCount === 'number' && fileCount > 0) {
      return ` · ${fileCount} ${fileCount === 1 ? 'file' : 'files'}`;
    }
    return '';
  }, [state, sourceCount, fileCount]);

  if (state === 'idle') return null;

  const hasHistory = history.length > 0;

  return (
    <div
      className={`chat-activity-card chat-activity-${state} ${reducedMotion ? 'is-reduced-motion' : ''} ${
        subtleMotion ? 'is-subtle-motion' : ''
      } ${paused ? 'is-paused' : ''} ${className}`}
      data-testid="chat-activity-indicator"
      data-activity-state={state}
      role="status"
      aria-live="polite"
    >
      <div className="chat-activity-row">
        <ActivityGlyph state={state} reducedMotion={reducedMotion} paused={paused} />

        <div className="chat-activity-copy">
          <span className="chat-activity-label">
            {label}
            {countSuffix}
          </span>
          {!isTerminal && state === 'generating' && !reducedMotion && !paused && (
            <span className="chat-activity-cursor" aria-hidden="true" />
          )}
          {detail && detail.toLowerCase() !== label.toLowerCase() && (
            <span className="chat-activity-detail truncate">{detail}</span>
          )}
        </div>

        <div className="chat-activity-controls">
          {state === 'failed' && onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="chat-activity-retry"
              data-testid="button-activity-retry"
            >
              Retry
            </button>
          )}
          {hasHistory && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              aria-label={expanded ? 'Hide activity details' : 'Show activity details'}
              className="chat-activity-toggle"
              data-testid="button-activity-history-toggle"
            >
              <span>{history.length}</span>
              {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          )}
        </div>
      </div>

      {expanded && hasHistory && (
        <ol className="chat-activity-history" data-testid="chat-activity-history">
          {history.map((item, idx) => (
            <li key={item.id ?? `${item.state}-${idx}`} className="chat-activity-history-item">
              <span className={`chat-activity-history-dot chat-activity-dot-${item.state}`} aria-hidden="true" />
              <span className="chat-activity-history-text">
                <strong>{ACTIVITY_STATE_LABELS[item.state]}</strong>
                {item.detail ? ` — ${item.detail}` : ''}
              </span>
              <time className="chat-activity-history-time">
                {new Date(item.timestamp).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </time>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
