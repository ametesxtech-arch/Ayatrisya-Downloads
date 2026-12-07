import React from 'react';
import { AlertCircle, CheckCircle2, Clock, CloudOff, PauseCircle, RefreshCw } from 'lucide-react';
import { useSync } from '@/lib/sync/use-sync';
import type { SyncStatusState } from '@/lib/sync/sync-types';

const STATUS_META: Record<SyncStatusState, { label: string; color: string }> = {
  local_only: { label: 'Local only', color: 'border-slate-400/25 bg-white/[.04] text-slate-300' },
  synced: { label: 'Synced', color: 'border-emerald-400/25 bg-emerald-400/[.07] text-emerald-300' },
  pending: { label: 'Pending changes', color: 'border-amber-400/30 bg-amber-400/[.08] text-amber-200' },
  waiting: { label: 'Waiting for devices', color: 'border-sky-400/30 bg-sky-400/[.08] text-sky-200' },
  syncing: { label: 'Syncing', color: 'border-violet-400/35 bg-violet-500/15 text-violet-200' },
  paused: { label: 'Paused', color: 'border-slate-400/25 bg-white/[.04] text-slate-300' },
  failed: { label: 'Sync failed', color: 'border-rose-400/35 bg-rose-500/15 text-rose-200' },
  offline: { label: 'Offline', color: 'border-slate-500/30 bg-slate-500/10 text-slate-400' },
};

export function SyncTopBarButton() {
  const { status, onlineDeviceCount, pendingCount, lastSyncAt, setPanelOpen } = useSync();
  const meta = STATUS_META[status];

  const Icon =
    status === 'syncing'
      ? RefreshCw
      : status === 'synced'
        ? CheckCircle2
        : status === 'offline'
          ? CloudOff
          : status === 'paused'
            ? PauseCircle
            : status === 'failed'
              ? AlertCircle
              : Clock;

  const lastSyncLabel = lastSyncAt
    ? `Last sync: ${new Date(lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : 'Not synced yet';

  return (
    <button
      type="button"
      onClick={() => setPanelOpen(true)}
      data-testid="button-topbar-sync"
      title={`Ayatrisya Sync · ${meta.label} · ${onlineDeviceCount} device(s) online · ${lastSyncLabel}`}
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer hover:brightness-110 ${meta.color}`}
    >
      <Icon size={13} className={status === 'syncing' ? 'animate-spin shrink-0' : 'shrink-0'} />
      <span className="hidden md:inline">{meta.label}</span>
      <span
        className="rounded bg-black/25 px-1.5 py-0.5 text-[10px] font-mono"
        title={`${onlineDeviceCount} device(s) available`}
      >
        {onlineDeviceCount}
      </span>
      {pendingCount > 0 && (
        <span
          className="size-1.5 rounded-full bg-amber-300"
          aria-label={`${pendingCount} pending changes`}
        />
      )}
    </button>
  );
}
