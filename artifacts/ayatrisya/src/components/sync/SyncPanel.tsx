import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Edit3,
  KeyRound,
  Laptop,
  Monitor,
  RefreshCw,
  Send,
  Shield,
  Smartphone,
  Tablet,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '@/integrations/firebase/AuthProvider';
import {
  RecoveryBundleError,
  exportWrappedSyncKey,
  importWrappedSyncKey,
} from '@/lib/sync/sync-crypto';
import { SYNC_CATEGORIES } from '@/lib/sync/sync-types';
import { useSync } from '@/lib/sync/use-sync';
import { SyncManual } from './SyncManual';

type DashboardTab = 'overview' | 'devices' | 'preferences' | 'security' | 'history';

function DeviceIcon({ type }: { type: string }) {
  if (type === 'mobile') return <Smartphone size={15} className="text-violet-300" />;
  if (type === 'tablet') return <Tablet size={15} className="text-violet-300" />;
  if (type === 'laptop') return <Laptop size={15} className="text-violet-300" />;
  return <Monitor size={15} className="text-violet-300" />;
}

export function SyncPanel() {
  const { user, guest } = useAuth();
  const {
    panelOpen,
    setPanelOpen,
    status,
    devices,
    currentDeviceId,
    onlineDeviceCount,
    pendingCount,
    lastSyncAt,
    lastError,
    lastCounts,
    syncState,
    syncMode,
    config,
    progress,
    conflicts,
    history,
    keyFingerprint,
    deviceKeyFingerprint,
    triggerManualSync,
    setAutoSyncEnabled,
    toggleCategory,
    setE2eeEnabled,
    renameDevice,
    revokeDevice,
    resolveConflict,
    shareKeyWithDevice,
  } = useSync();

  const [tab, setTab] = useState<DashboardTab>('overview');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [confirmAutoDisable, setConfirmAutoDisable] = useState(false);
  const [expandedConflictId, setExpandedConflictId] = useState<string | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [keyBundle, setKeyBundle] = useState('');
  const [keyNotice, setKeyNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [deviceNotice, setDeviceNotice] = useState<string | null>(null);

  if (!panelOpen) return null;

  const handleAutoToggle = () => {
    if (config.autoSyncEnabled) {
      setConfirmAutoDisable(true);
    } else {
      setAutoSyncEnabled(true);
    }
  };

  const handleExportKey = async () => {
    if (!user?.uid) return;
    try {
      const wrapped = await exportWrappedSyncKey(user.uid, passphrase);
      setKeyBundle(wrapped);
      setKeyNotice({
        ok: true,
        text: 'Recovery bundle generated (PBKDF2-SHA256 310k + AES-256-GCM). Store it offline safely.',
      });
    } catch (err) {
      setKeyNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to export recovery key.',
      });
    }
  };

  const handleImportKey = async () => {
    if (!user?.uid) return;
    try {
      const res = await importWrappedSyncKey(user.uid, keyBundle, passphrase);
      setKeyNotice({
        ok: true,
        text: `Key bundle restored successfully (fingerprint ${res.fingerprint}).`,
      });
    } catch (err) {
      const label = err instanceof RecoveryBundleError ? `[${err.code}] ` : '';
      setKeyNotice({
        ok: false,
        text: `${label}${err instanceof Error ? err.message : 'Recovery failed.'}`,
      });
    }
  };

  const handleShareKey = async (device: (typeof devices)[number]) => {
    try {
      const ok = await shareKeyWithDevice(device);
      setDeviceNotice(
        ok
          ? `Sent ECDH-encrypted encryption key to "${device.deviceName}".`
          : `Could not send key to "${device.deviceName}" (device public key unavailable).`,
      );
    } catch (err) {
      setDeviceNotice(err instanceof Error ? err.message : 'Key transfer failed.');
    }
  };

  const pct =
    progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.bytesTransferred / progress.totalBytes) * 100))
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Ayatrisya Sync"
      data-testid="sync-panel"
    >
      <div className="flex h-full w-full max-w-xl flex-col border-l border-white/10 bg-[#12141b] text-slate-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[.08] px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-white">Ayatrisya Sync</h2>
            <p className="text-xs text-slate-400">
              Local-first, AES-256-GCM encrypted multi-device synchronization
            </p>
          </div>
          <button
            type="button"
            onClick={() => setPanelOpen(false)}
            aria-label="Close Sync panel"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[.08] hover:text-white"
          >
            <X size={18} />
          </button>
        </div>

        {/* Dashboard Tabs */}
        <nav
          aria-label="Sync dashboard sections"
          className="flex gap-1 border-b border-white/[.08] px-4 py-2 overflow-x-auto text-xs"
        >
          {(
            [
              ['overview', 'Overview'],
              ['devices', `Devices (${devices.length})`],
              ['preferences', 'Preferences'],
              ['security', 'Security'],
              ['history', 'History'],
            ] as Array<[DashboardTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded-md px-2.5 py-1.5 font-medium whitespace-nowrap transition-colors cursor-pointer ${
                tab === id
                  ? 'bg-violet-600/25 text-violet-200 border border-violet-400/30'
                  : 'text-slate-400 hover:text-white hover:bg-white/[.05]'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {(!user || guest) && (
            <div className="rounded-xl border border-amber-400/25 bg-amber-400/[.07] p-3 text-amber-200">
              Sign in with an Ayatrisya account to enroll devices and synchronize data across them. Local storage remains active offline.
            </div>
          )}

          {/* A. OVERVIEW */}
          {tab === 'overview' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-white/[.08] bg-white/[.02] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-slate-400">Status</div>
                    <div className="mt-0.5 text-sm font-semibold text-white capitalize">
                      {status === 'waiting' ? 'Waiting for devices' : status}
                      {pendingCount > 0 ? ` · ${pendingCount} pending` : ''}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {onlineDeviceCount} online ·{' '}
                      {lastSyncAt
                        ? `Last synced ${new Date(lastSyncAt).toLocaleString()}`
                        : 'Never synced on this session'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!user || guest || status === 'syncing'}
                      onClick={() => void triggerManualSync(undefined, true)}
                      data-testid="button-full-backfill"
                      title="Re-scan all historical local records & reconcile account-wide"
                      className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[.04] px-2.5 py-2 text-[11px] font-medium text-slate-200 hover:bg-white/[.08] disabled:opacity-40 cursor-pointer"
                    >
                      Full Backfill
                    </button>
                    <button
                      type="button"
                      disabled={!user || guest || status === 'syncing'}
                      onClick={() => void triggerManualSync()}
                      data-testid="button-sync-now"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-40 cursor-pointer"
                    >
                      <RefreshCw size={13} className={status === 'syncing' ? 'animate-spin' : ''} />
                      {status === 'syncing' ? 'Syncing...' : 'Sync now'}
                    </button>
                  </div>
                </div>

                {progress.active && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-slate-300">
                      <span className="capitalize">
                        {progress.state ? `${progress.state} · ` : ''}
                        {progress.phase}...
                        {progress.currentItem ? ` (${progress.currentItem})` : ''}
                      </span>
                      <span>
                        {progress.totalBytes > 0
                          ? `${progress.bytesTransferred} / ${progress.totalBytes} B (${pct}%)`
                          : 'Preparing...'}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full bg-violet-500 transition-all"
                        style={{ width: `${progress.totalBytes > 0 ? pct : 35}%` }}
                      />
                    </div>
                  </div>
                )}

                {lastCounts && (
                  <div
                    data-testid="sync-reconciliation-metrics"
                    className="rounded-lg border border-white/[.06] bg-black/25 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
                      <span>
                        Reconciliation Report · {syncMode === 'initial_backfill' ? 'Initial Full Backfill' : 'Incremental Sync'}
                      </span>
                      <span className="text-violet-300">{syncState || 'COMPLETED'}</span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div className="rounded bg-white/[.03] px-2 py-1">
                        <div className="text-slate-400 text-[10px]">Discovered</div>
                        <div className="font-semibold text-white">{lastCounts.historicalDiscovered}</div>
                      </div>
                      <div className="rounded bg-white/[.03] px-2 py-1">
                        <div className="text-slate-400 text-[10px]">Already Present</div>
                        <div className="font-semibold text-slate-200">{lastCounts.alreadyPresent}</div>
                      </div>
                      <div className="rounded bg-white/[.03] px-2 py-1">
                        <div className="text-slate-400 text-[10px]">Uploaded</div>
                        <div className="font-semibold text-emerald-300">{lastCounts.recordsUploaded}</div>
                      </div>
                      <div className="rounded bg-white/[.03] px-2 py-1">
                        <div className="text-slate-400 text-[10px]">Downloaded</div>
                        <div className="font-semibold text-sky-300">{lastCounts.recordsDownloaded}</div>
                      </div>
                      <div className="rounded bg-white/[.03] px-2 py-1">
                        <div className="text-slate-400 text-[10px]">Migrated</div>
                        <div className="font-semibold text-violet-300">{lastCounts.recordsMigrated}</div>
                      </div>
                      <div className="rounded bg-white/[.03] px-2 py-1">
                        <div className="text-slate-400 text-[10px]">Files Verified</div>
                        <div className="font-semibold text-emerald-300">{lastCounts.filesVerified}</div>
                      </div>
                      <div className="rounded bg-white/[.03] px-2 py-1">
                        <div className="text-slate-400 text-[10px]">Conflicts</div>
                        <div className="font-semibold text-amber-300">{lastCounts.conflictsDetected}</div>
                      </div>
                      <div className="rounded bg-white/[.03] px-2 py-1">
                        <div className="text-slate-400 text-[10px]">Excluded</div>
                        <div className="font-semibold text-slate-300">{lastCounts.excludedBySettings}</div>
                      </div>
                      <div className="rounded bg-white/[.03] px-2 py-1">
                        <div className="text-slate-400 text-[10px]">Failed</div>
                        <div className={`font-semibold ${lastCounts.failedRecords > 0 ? 'text-rose-400' : 'text-slate-300'}`}>
                          {lastCounts.failedRecords}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {lastError && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-400/25 bg-rose-500/10 p-2.5 text-rose-200">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                    <span>{lastError}</span>
                  </div>
                )}
              </div>

              {/* Conflicts */}
              {conflicts.length > 0 && (
                <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-4 space-y-2.5">
                  <div className="font-semibold text-amber-200">
                    {conflicts.length} Sync Conflict(s) Need Resolution
                  </div>
                  {conflicts.map((c) => (
                    <div key={c.conflictId} className="rounded-lg border border-white/10 bg-[#101218] p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-200 font-medium">
                          {c.category} · {c.objectId}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedConflictId((id) => (id === c.conflictId ? null : c.conflictId))
                          }
                          className="text-[11px] text-violet-300 hover:underline"
                        >
                          {expandedConflictId === c.conflictId ? 'Hide Diff' : 'Compare Versions'}
                        </button>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Local v{c.localVersion} vs Remote v{c.remoteVersion}
                      </div>
                      {expandedConflictId === c.conflictId && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10px] font-mono">
                          <pre className="max-h-32 overflow-auto rounded bg-black/40 p-2 text-emerald-200">
                            {JSON.stringify(c.localPayload, null, 2)}
                          </pre>
                          <pre className="max-h-32 overflow-auto rounded bg-black/40 p-2 text-sky-200">
                            {JSON.stringify(c.remotePayload, null, 2)}
                          </pre>
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void resolveConflict(c.conflictId, 'keep_local')}
                          className="rounded bg-violet-600/80 px-2.5 py-1 text-white hover:bg-violet-500"
                        >
                          Keep Local
                        </button>
                        <button
                          type="button"
                          onClick={() => void resolveConflict(c.conflictId, 'keep_remote')}
                          className="rounded bg-white/10 px-2.5 py-1 text-slate-200 hover:bg-white/20"
                        >
                          Keep Remote
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* B. DEVICES */}
          {tab === 'devices' && (
            <div className="space-y-3">
              {deviceNotice && (
                <div className="rounded-lg border border-emerald-400/25 bg-emerald-500/10 p-2.5 text-emerald-200">
                  {deviceNotice}
                </div>
              )}
              <div className="rounded-lg border border-white/[.06] bg-white/[.02] p-2.5 text-[11px] text-slate-400">
                Revoking a device immediately blocks future synchronization, but cannot erase data already decrypted on an offline device.
              </div>
              {devices.map((d) => (
                <div
                  key={d.deviceId}
                  data-testid={`sync-device-${d.deviceId}`}
                  className="rounded-xl border border-white/[.08] bg-white/[.02] p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <DeviceIcon type={d.deviceType} />
                      <div className="min-w-0">
                        {editingId === d.deviceId ? (
                          <div className="flex items-center gap-1">
                            <input
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              className="rounded border border-white/15 bg-black/40 px-2 py-0.5 text-xs text-white"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                void renameDevice(d.deviceId, editName);
                                setEditingId(null);
                              }}
                              className="rounded bg-emerald-600 p-1 text-white"
                            >
                              <Check size={12} />
                            </button>
                          </div>
                        ) : (
                          <div className="truncate font-medium text-white">
                            {d.deviceName}
                            {d.deviceId === currentDeviceId && (
                              <span className="ml-1.5 rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-300">
                                This device
                              </span>
                            )}
                          </div>
                        )}
                        <div className="text-[11px] text-slate-400">
                          {d.os} · Last seen{' '}
                          {d.lastHeartbeatAt ? new Date(d.lastHeartbeatAt).toLocaleTimeString() : 'Offline'}
                          {d.publicKeyFingerprint ? ` · Key ${d.publicKeyFingerprint}` : ''}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          d.enrollmentStatus === 'revoked'
                            ? 'bg-rose-500/15 text-rose-300'
                            : d.online
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-slate-500/15 text-slate-400'
                        }`}
                      >
                        <span
                          className={`size-1.5 rounded-full ${
                            d.enrollmentStatus === 'revoked'
                              ? 'bg-rose-400'
                              : d.online
                                ? 'bg-emerald-400'
                                : 'bg-slate-500'
                          }`}
                        />
                        {d.enrollmentStatus === 'revoked' ? 'Revoked' : d.online ? 'Online' : 'Offline'}
                      </span>
                      {d.deviceId !== currentDeviceId && d.enrollmentStatus === 'active' && d.publicKeyJwk && (
                        <button
                          type="button"
                          title="Send encrypted DEK to this device"
                          onClick={() => void handleShareKey(d)}
                          className="rounded p-1 text-violet-300 hover:bg-violet-500/20"
                        >
                          <Send size={12} />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Rename ${d.deviceName}`}
                        onClick={() => {
                          setEditingId(d.deviceId);
                          setEditName(d.deviceName);
                        }}
                        className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white"
                      >
                        <Edit3 size={12} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Revoke ${d.deviceName}`}
                        onClick={() => setConfirmRevokeId(d.deviceId)}
                        className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  {confirmRevokeId === d.deviceId && (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-400/25 bg-rose-500/10 p-2 text-[11px]">
                      <span className="text-rose-200">Revoke or remove "{d.deviceName}"?</span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            void revokeDevice(d.deviceId, false);
                            setConfirmRevokeId(null);
                          }}
                          className="rounded bg-rose-600/80 px-2 py-0.5 text-white"
                        >
                          Revoke
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void revokeDevice(d.deviceId, true);
                            setConfirmRevokeId(null);
                          }}
                          className="rounded bg-rose-800/80 px-2 py-0.5 text-white"
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRevokeId(null)}
                          className="rounded bg-white/10 px-2 py-0.5 text-slate-200"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* C. PREFERENCES */}
          {tab === 'preferences' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-white/[.08] bg-white/[.02] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-medium text-slate-200">Automatic Sync</div>
                    <div className="text-[11px] text-slate-400">
                      Off by default. Syncs deltas when enrolled devices are online.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.autoSyncEnabled}
                    onClick={handleAutoToggle}
                    data-testid="toggle-auto-sync"
                    className={`rounded-full px-3 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                      config.autoSyncEnabled
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                        : 'bg-white/[.06] text-slate-300 border border-white/10'
                    }`}
                  >
                    {config.autoSyncEnabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>

                {confirmAutoDisable && (
                  <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 p-2.5 flex items-center justify-between gap-2">
                    <span className="text-amber-200">Pause automatic synchronization?</span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setAutoSyncEnabled(false);
                          setConfirmAutoDisable(false);
                        }}
                        className="rounded bg-amber-500/25 px-2 py-1 text-amber-100 hover:bg-amber-500/35"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAutoDisable(false)}
                        className="rounded bg-white/10 px-2 py-1 text-slate-200"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-white/[.08] bg-white/[.02] divide-y divide-white/[.06]">
                {SYNC_CATEGORIES.map((cat) => (
                  <label
                    key={cat.id}
                    className="flex items-center justify-between gap-3 p-3 cursor-pointer hover:bg-white/[.02]"
                  >
                    <div>
                      <div className="font-medium text-slate-200">{cat.label}</div>
                      <div className="text-[11px] text-slate-400">{cat.description}</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={config.categories[cat.id]}
                      onChange={() => toggleCategory(cat.id)}
                      className="size-4 accent-violet-500"
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* D. SECURITY */}
          {tab === 'security' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-white/[.08] bg-white/[.02] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-medium text-slate-200">
                    <Shield size={14} className="text-emerald-400" />
                    Client-Side Encryption (AES-256-GCM + AAD)
                  </div>
                  <input
                    type="checkbox"
                    checked={config.e2eeEnabled}
                    onChange={(e) => setE2eeEnabled(e.target.checked)}
                    className="size-4 accent-emerald-500"
                  />
                </div>
                <div className="text-[11px] text-slate-400 space-y-1">
                  <div>Account DEK Fingerprint: {keyFingerprint || 'Not initialized'}</div>
                  <div>Device ECDH P-256 Fingerprint: {deviceKeyFingerprint || 'Pending enrollment'}</div>
                </div>
                <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                  Warning: Losing all authorized devices and your recovery bundle/passphrase will make encrypted data permanently unrecoverable.
                </div>
              </div>

              <div className="rounded-xl border border-white/[.08] bg-white/[.02] p-4 space-y-2.5">
                <div className="flex items-center gap-1.5 font-medium text-slate-200">
                  <KeyRound size={13} className="text-violet-300" /> Recovery Bundle (PBKDF2-SHA256 310k)
                </div>
                <input
                  type="password"
                  placeholder="Recovery passphrase (min 8 chars)"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  className="w-full rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5 text-xs text-white"
                />
                <textarea
                  rows={3}
                  placeholder="Paste wrapped recovery bundle JSON to restore on a new device..."
                  value={keyBundle}
                  onChange={(e) => setKeyBundle(e.target.value)}
                  className="w-full rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5 font-mono text-[10px] text-slate-200"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExportKey()}
                    className="rounded bg-white/10 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-white/20"
                  >
                    Export Recovery Bundle
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleImportKey()}
                    className="rounded bg-violet-600/80 px-2.5 py-1.5 text-[11px] text-white hover:bg-violet-500"
                  >
                    Import Key Bundle
                  </button>
                </div>
                {keyNotice && (
                  <div className={`text-[11px] ${keyNotice.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                    {keyNotice.text}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* E. HISTORY */}
          {tab === 'history' && (
            <div className="space-y-2">
              {history.length === 0 ? (
                <div className="rounded-xl border border-white/[.08] bg-white/[.02] p-4 text-slate-400">
                  No synchronization runs recorded yet on this device.
                </div>
              ) : (
                history.map((h) => (
                  <div
                    key={h.id}
                    className="rounded-lg border border-white/[.06] bg-white/[.02] px-3 py-2.5 space-y-1 text-[11px]"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-200 capitalize">
                        {h.mode} · {h.status}
                      </span>
                      <span className="text-slate-500">
                        {new Date(h.timestamp).toLocaleString()}
                      </span>
                    </div>
                    <div className="text-slate-300">{h.summary}</div>
                    {h.error && <div className="text-rose-300">{h.error}</div>}
                  </div>
                ))
              )}
            </div>
          )}

          {/* Permanent Expandable Sync Manual at Bottom */}
          <SyncManual />
        </div>
      </div>
    </div>
  );
}
