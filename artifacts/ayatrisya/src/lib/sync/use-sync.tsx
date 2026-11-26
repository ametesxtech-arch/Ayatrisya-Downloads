import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/integrations/firebase/AuthProvider';
import { DEFAULT_API_BASE_URL } from '@/lib/api-config';
import { repository } from '@/storage/repository';
import {
  AyatrisyaSyncClient,
  defaultSyncConfig,
  getStoredDeviceCredentials,
  loadSyncConfig,
  loadSyncHistory,
  saveSyncConfig,
} from './sync-engine';
import {
  getOrCreateDeviceKeyPair,
  getSyncKeyFingerprint,
  hasLocalSyncKey,
} from './sync-crypto';
import type {
  InitialSyncState,
  SyncCategory,
  SyncConfig,
  SyncConflict,
  SyncDevice,
  SyncHistoryEntry,
  SyncMode,
  SyncOperationCounts,
  SyncStatusState,
  TransferProgress,
} from './sync-types';

interface SyncContextValue {
  status: SyncStatusState;
  devices: SyncDevice[];
  currentDeviceId: string | null;
  onlineDeviceCount: number;
  pendingCount: number;
  lastSyncAt: number | null;
  lastError: string | null;
  lastCounts: SyncOperationCounts | null;
  syncState: InitialSyncState | null;
  syncMode: SyncMode | null;
  config: SyncConfig;
  progress: TransferProgress;
  conflicts: SyncConflict[];
  history: SyncHistoryEntry[];
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  triggerManualSync: (targetDeviceId?: string, forceFullBackfill?: boolean) => Promise<void>;
  setAutoSyncEnabled: (enabled: boolean) => void;
  toggleCategory: (cat: SyncCategory) => void;
  setE2eeEnabled: (enabled: boolean) => void;
  renameDevice: (deviceId: string, name: string) => Promise<void>;
  revokeDevice: (deviceId: string, remove?: boolean) => Promise<void>;
  resolveConflict: (conflictId: string, resolution: 'keep_local' | 'keep_remote' | 'keep_both') => Promise<void>;
  shareKeyWithDevice: (device: SyncDevice) => Promise<boolean>;
  keyFingerprint: string | null;
  deviceKeyFingerprint: string | null;
  refreshDevices: () => Promise<void>;
  markPendingChange: () => void;
}

const SyncContext = createContext<SyncContextValue | null>(null);

function resolveApiBase(): string {
  const envUrl =
    (import.meta.env?.VITE_API_URL as string | undefined) ||
    (import.meta.env?.VITE_API_SERVER_URL as string | undefined);
  return (envUrl && envUrl.trim()) || DEFAULT_API_BASE_URL;
}

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const { user, guest } = useAuth();
  const uid = user && !guest ? user.uid : null;

  const [panelOpen, setPanelOpen] = useState(false);
  const [devices, setDevices] = useState<SyncDevice[]>([]);
  const [status, setStatus] = useState<SyncStatusState>(() =>
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'synced',
  );
  const [pendingCount, setPendingCount] = useState(0);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [lastCounts, setLastCounts] = useState<SyncOperationCounts | null>(null);
  const [syncState, setSyncState] = useState<InitialSyncState | null>(null);
  const [syncMode, setSyncMode] = useState<SyncMode | null>(null);
  const [config, setConfig] = useState<SyncConfig>(() =>
    uid ? loadSyncConfig(uid) : defaultSyncConfig(),
  );
  const [progress, setProgress] = useState<TransferProgress>({
    active: false,
    phase: 'idle',
    bytesTransferred: 0,
    totalBytes: 0,
  });
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [history, setHistory] = useState<SyncHistoryEntry[]>(() =>
    uid ? loadSyncHistory(uid) : [],
  );
  const [keyFingerprint, setKeyFingerprint] = useState<string | null>(null);
  const [deviceKeyFingerprint, setDeviceKeyFingerprint] = useState<string | null>(null);

  const clientRef = useRef<AyatrisyaSyncClient | null>(null);
  const syncingRef = useRef(false);
  const lastSyncFinishedAtRef = useRef(0);
  const autoDebounceRef = useRef<number | null>(null);
  const autoContinueTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!uid || !user?.getIdToken) {
      clientRef.current = null;
      setDevices([]);
      setStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'paused');
      return;
    }
    setConfig(loadSyncConfig(uid));
    setHistory(loadSyncHistory(uid));
    clientRef.current = new AyatrisyaSyncClient({
      uid,
      getIdToken: () => user.getIdToken!(),
      apiBaseUrl: resolveApiBase(),
    });
  }, [uid, user]);

  const refreshDevices = useCallback(async () => {
    const client = clientRef.current;
    if (!client || !uid) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setStatus('offline');
      return;
    }
    try {
      await client.ensureEnrolled();
      if (!hasLocalSyncKey(uid)) {
        await client.claimPendingKeyTransfer().catch(() => false);
      }
      const [hb, fp, kp] = await Promise.all([
        client.sendHeartbeat(syncingRef.current),
        getSyncKeyFingerprint(uid),
        getOrCreateDeviceKeyPair(uid),
      ]);
      setKeyFingerprint(fp);
      setDeviceKeyFingerprint(kp.fingerprint);
      setDevices(hb.devices);
      if (!syncingRef.current) {
        setStatus((prev) => (prev === 'offline' ? (pendingCount > 0 ? 'pending' : 'synced') : prev));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Presence check failed.';
      if (/revoked/i.test(msg)) {
        setLastError(msg);
        setStatus('failed');
      }
    }
  }, [uid, pendingCount]);

  // Presence heartbeat loop + online/offline/unload handlers
  useEffect(() => {
    if (!uid) return;
    void refreshDevices();
    const interval = window.setInterval(() => {
      void refreshDevices();
    }, 25_000);

    const onOnline = () => {
      setStatus(pendingCount > 0 ? 'pending' : 'synced');
      void refreshDevices();
    };
    const onOffline = () => {
      setStatus('offline');
    };
    const onPageHide = () => {
      void clientRef.current?.markOffline();
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [uid, refreshDevices, pendingCount]);

  const triggerManualSync = useCallback(
    async (targetDeviceId?: string, forceFullBackfill = false) => {
      const client = clientRef.current;
      if (!client || !uid) {
        setLastError('Sign in to synchronize across devices.');
        setStatus('failed');
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setStatus('offline');
        setLastError('Device is offline. Local changes are saved and will sync when reconnected.');
        return;
      }
      if (syncingRef.current) return;

      syncingRef.current = true;
      setStatus('syncing');
      setLastError(null);
      try {
        const res = await client.runSync({
          mode: 'manual',
          config,
          onProgress: setProgress,
          targetDeviceId,
          forceFullBackfill,
        });
        setDevices(res.devices);
        setConflicts(res.conflicts);
        setHistory(loadSyncHistory(uid));
        setLastCounts(res.counts);
        setSyncState(res.state);
        setSyncMode(res.syncMode);

        if (res.status === 'waiting_for_device') {
          setStatus('waiting');
          setLastError(`Target device "${res.unavailableDeviceName}" is offline. Pending changes preserved.`);
        } else if (res.status === 'partial') {
          setPendingCount(res.counts.failedRecords + res.conflicts.length);
          setLastSyncAt(res.historyEntry.timestamp);
          setStatus('pending');
          if (res.counts.failedRecords > 0) {
            setLastError(`${res.counts.failedRecords} record(s) or file(s) failed verification. Retry sync to resume.`);
          }
        } else {
          setPendingCount(0);
          setLastSyncAt(res.historyEntry.timestamp);
          setStatus(res.conflicts.length > 0 ? 'pending' : 'synced');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Synchronization failed.';
        setLastError(msg);
        setSyncState('FAILED');
        setStatus('failed');
      } finally {
        syncingRef.current = false;
        lastSyncFinishedAtRef.current = Date.now();
        setProgress({ active: false, phase: 'idle', bytesTransferred: 0, totalBytes: 0 });
      }
    },
    [uid, config],
  );

  const runBackgroundAutoSync = useCallback(async () => {
    const client = clientRef.current;
    if (!client || !uid) return;
    if (!config.autoSyncEnabled || !config.autoSyncConsentGiven) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setStatus('offline');
      return;
    }
    if (syncingRef.current) return;

    if (autoContinueTimerRef.current) {
      window.clearTimeout(autoContinueTimerRef.current);
      autoContinueTimerRef.current = null;
    }

    syncingRef.current = true;
    setStatus('syncing');
    try {
      const res = await client.runSync({
        mode: 'auto',
        config,
        onProgress: setProgress,
      });
      setDevices(res.devices);
      setConflicts(res.conflicts);
      setHistory(loadSyncHistory(uid));
      setLastCounts(res.counts);
      setSyncState(res.state);
      setSyncMode(res.syncMode);

      if (res.status === 'partial') {
        const remaining = res.counts.failedRecords + res.conflicts.length;
        setPendingCount(remaining);
        setLastSyncAt(res.historyEntry.timestamp);
        setStatus('pending');
        // Do not stop if failed records remain — automatically continue until completed
        if (res.counts.failedRecords > 0) {
          autoContinueTimerRef.current = window.setTimeout(() => {
            void runBackgroundAutoSync();
          }, 3_000);
        }
      } else {
        setPendingCount(0);
        setLastSyncAt(res.historyEntry.timestamp);
        setStatus(res.conflicts.length > 0 ? 'pending' : 'synced');
      }
    } catch (err) {
      // Safe background failure: preserve pending state and keep retrying until completed
      const msg = err instanceof Error ? err.message : 'Background sync deferred.';
      setLastError(msg);
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      setStatus(isOffline ? 'offline' : 'pending');
      if (!isOffline) {
        autoContinueTimerRef.current = window.setTimeout(() => {
          void runBackgroundAutoSync();
        }, 4_000);
      }
    } finally {
      syncingRef.current = false;
      lastSyncFinishedAtRef.current = Date.now();
      setProgress({ active: false, phase: 'idle', bytesTransferred: 0, totalBytes: 0 });
    }
  }, [uid, config]);

  // Subscribe to local repository mutations so pending changes are tracked & auto-synced safely
  useEffect(() => {
    if (!uid) return;
    const unsubscribe = repository.subscribe(() => {
      // Ignore notifications triggered by applyRemoteSyncRecord during an active sync
      if (syncingRef.current || Date.now() - lastSyncFinishedAtRef.current < 300) {
        return;
      }
      setPendingCount((c) => c + 1);
      setStatus((prev) => (prev === 'offline' || prev === 'syncing' ? prev : 'pending'));
      if (config.autoSyncEnabled && config.autoSyncConsentGiven) {
        if (autoDebounceRef.current) window.clearTimeout(autoDebounceRef.current);
        autoDebounceRef.current = window.setTimeout(() => {
          void runBackgroundAutoSync();
        }, 1200);
      }
    });
    return () => {
      unsubscribe();
      if (autoDebounceRef.current) {
        window.clearTimeout(autoDebounceRef.current);
        autoDebounceRef.current = null;
      }
    };
  }, [uid, config.autoSyncEnabled, config.autoSyncConsentGiven, runBackgroundAutoSync]);

  // Continuous background Auto-Sync loop (server-mediated: works even when peer devices are offline/closed)
  useEffect(() => {
    if (!uid || !config.autoSyncEnabled || !config.autoSyncConsentGiven) return;

    // Run an immediate background sync when Auto Sync is enabled or user signs in
    void runBackgroundAutoSync();

    const interval = window.setInterval(() => {
      void runBackgroundAutoSync();
    }, 20_000);

    const onFocusOrVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void runBackgroundAutoSync();
      }
    };
    const onOnlineAgain = () => {
      void runBackgroundAutoSync();
    };

    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    window.addEventListener('online', onOnlineAgain);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.removeEventListener('online', onOnlineAgain);
      if (autoContinueTimerRef.current) {
        window.clearTimeout(autoContinueTimerRef.current);
        autoContinueTimerRef.current = null;
      }
    };
  }, [uid, config.autoSyncEnabled, config.autoSyncConsentGiven, runBackgroundAutoSync]);

  const setAutoSyncEnabled = useCallback(
    (enabled: boolean) => {
      if (!uid) return;
      const next: SyncConfig = {
        ...config,
        autoSyncEnabled: enabled,
        autoSyncConsentGiven: enabled ? true : config.autoSyncConsentGiven,
      };
      setConfig(next);
      saveSyncConfig(uid, next);
      if (!enabled) {
        setStatus(pendingCount > 0 ? 'pending' : 'paused');
      } else {
        setStatus(pendingCount > 0 ? 'pending' : 'synced');
      }
    },
    [uid, config, pendingCount],
  );

  const toggleCategory = useCallback(
    (cat: SyncCategory) => {
      if (!uid) return;
      const next: SyncConfig = {
        ...config,
        categories: { ...config.categories, [cat]: !config.categories[cat] },
      };
      setConfig(next);
      saveSyncConfig(uid, next);
    },
    [uid, config],
  );

  const setE2eeEnabled = useCallback(
    (enabled: boolean) => {
      if (!uid) return;
      const next: SyncConfig = { ...config, e2eeEnabled: enabled };
      setConfig(next);
      saveSyncConfig(uid, next);
    },
    [uid, config],
  );

  const renameDevice = useCallback(
    async (deviceId: string, name: string) => {
      if (!clientRef.current) return;
      await clientRef.current.renameDevice(deviceId, name);
      await refreshDevices();
    },
    [refreshDevices],
  );

  const revokeDevice = useCallback(
    async (deviceId: string, remove = false) => {
      if (!clientRef.current) return;
      const updated = await clientRef.current.revokeDevice(deviceId, remove);
      setDevices(updated);
    },
    [],
  );

  const resolveConflict = useCallback(
    async (conflictId: string, resolution: 'keep_local' | 'keep_remote' | 'keep_both') => {
      if (!clientRef.current) return;
      await clientRef.current.resolveConflict(conflictId, resolution);
      setConflicts((prev) => prev.filter((c) => c.conflictId !== conflictId));
    },
    [],
  );

  const shareKeyWithDevice = useCallback(async (device: SyncDevice) => {
    if (!clientRef.current) return false;
    return clientRef.current.shareKeyWithPeerDevice(device);
  }, []);

  const markPendingChange = useCallback(() => {
    setPendingCount((c) => c + 1);
    setStatus((prev) => (prev === 'offline' || prev === 'syncing' ? prev : 'pending'));
  }, []);

  const currentDeviceId = uid ? getStoredDeviceCredentials(uid)?.deviceId ?? null : null;
  const onlineDeviceCount = useMemo(() => devices.filter((d) => d.online).length, [devices]);

  const value: SyncContextValue = {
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
    panelOpen,
    setPanelOpen,
    triggerManualSync,
    setAutoSyncEnabled,
    toggleCategory,
    setE2eeEnabled,
    renameDevice,
    revokeDevice,
    resolveConflict,
    shareKeyWithDevice,
    keyFingerprint,
    deviceKeyFingerprint,
    refreshDevices,
    markPendingChange,
  };

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    throw new Error('useSync must be used within a SyncProvider');
  }
  return ctx;
}
