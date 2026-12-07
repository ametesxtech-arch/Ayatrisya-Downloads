export type SyncCategory =
  | 'conversations'
  | 'memory'
  | 'artifacts'
  | 'projects'
  | 'preferences';

export const SYNC_CATEGORIES: Array<{ id: SyncCategory; label: string; description: string }> = [
  { id: 'conversations', label: 'Conversations', description: 'Chat messages, titles, summaries & metadata' },
  { id: 'memory', label: 'AI Memory', description: 'Long-term memory records & summaries' },
  { id: 'artifacts', label: 'Generated Artifacts', description: 'DOCX, PDF, XLSX, PPTX, ZIP, images & media' },
  { id: 'projects', label: 'Projects', description: 'Project metadata, source files & Canvas data' },
  { id: 'preferences', label: 'User Preferences', description: 'Appearance, model selection & workspace settings' },
];

export type SyncStatusState =
  | 'local_only'
  | 'synced'
  | 'pending'
  | 'waiting'
  | 'syncing'
  | 'paused'
  | 'failed'
  | 'offline';

export type DeviceType = 'desktop' | 'laptop' | 'mobile' | 'tablet' | 'web';

export interface SyncDevice {
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
  os: string;
  enrolledAt: number;
  enrollmentStatus: 'active' | 'revoked';
  syncPermissions: Record<SyncCategory, boolean>;
  lastHeartbeatAt: number;
  lastSyncAt?: number;
  online: boolean;
  syncAvailable: boolean;
  syncInProgress: boolean;
  publicKeyJwk?: JsonWebKey;
  publicKeyFingerprint?: string;
}

export interface SyncConflict {
  conflictId: string;
  category: SyncCategory;
  objectId: string;
  detectedAt: number;
  localVersion: number;
  remoteVersion: number;
  localDeviceId: string;
  localPayload: unknown;
  remotePayload: unknown;
  localHash: string;
  remoteHash: string;
  resolved: boolean;
}

export type InitialSyncState =
  | 'DEVICE_DISCOVERY'
  | 'LOCAL_DATA_INVENTORY'
  | 'HISTORICAL_RECONCILIATION'
  | 'ENCRYPTION'
  | 'UPLOAD'
  | 'DOWNLOAD'
  | 'DECRYPTION'
  | 'LEGACY_MIGRATION'
  | 'LOCAL_PERSISTENCE'
  | 'INTEGRITY_VERIFICATION'
  | 'COMPLETED'
  | 'PARTIALLY_COMPLETED'
  | 'FAILED';

export type SyncMode = 'initial_backfill' | 'incremental';

export interface SyncOperationCounts {
  historicalDiscovered: number;
  alreadyPresent: number;
  recordsUploaded: number;
  recordsDownloaded: number;
  recordsMerged: number;
  recordsMigrated: number;
  filesVerified: number;
  conflictsDetected: number;
  excludedBySettings: number;
  failedRecords: number;
  conversationsUploaded: number;
  conversationsDownloaded: number;
  messagesVerified: number;
  memoriesUpdated: number;
  projectsUpdated: number;
  artifactsTransferred: number;
}

export interface SyncCheckpoint {
  uid: string;
  backfillCompleted: boolean;
  lastBackfillAt?: number;
  lastIncrementalSyncAt?: number;
  lastServerSeq?: number;
  objectVersions?: Record<string, number>;
  objectHashes?: Record<string, string>;
  pushedObjectKeys: string[];
  pulledObjectKeys: string[];
  uploadedBlobHashes: Record<string, { uploadId?: string; contentHash?: string; completed: boolean }>;
  verifiedBlobHashes: string[];
  legacyMigrationFailures: Array<{ store: string; id: string; reason: string }>;
}

export interface SyncOutboxOperation {
  opId: string;
  key: string; // `${category}:${objectId}` or `local:pending`
  category?: SyncCategory;
  objectId?: string;
  createdAt: number;
  attempts: number;
  nextRetryAt: number;
  lastError?: string;
}

export interface SyncHistoryEntry {
  id: string;
  syncOpId?: string;
  syncMode?: SyncMode;
  state?: InitialSyncState;
  timestamp: number;
  mode: 'manual' | 'auto';
  status: 'success' | 'partial' | 'failed';
  pushedCount: number;
  pulledCount: number;
  bytesTransferred: number;
  counts?: SyncOperationCounts;
  summary: string;
  error?: string;
}

export interface TransferProgress {
  active: boolean;
  syncOpId?: string;
  syncMode?: SyncMode;
  state?: InitialSyncState;
  phase:
  | 'idle'
  | 'discovering'
  | 'authenticating'
  | 'preparing'
  | 'comparing'
  | 'encrypting'
  | 'uploading'
  | 'downloading'
  | 'decrypting'
  | 'migrating'
  | 'applying'
  | 'verifying'
  | 'completed'
  | 'partial'
  | 'failed';
  bytesTransferred: number;
  totalBytes: number;
  currentItem?: string;
}

export interface SyncConfig {
  autoSyncEnabled: boolean;
  autoSyncConsentGiven: boolean;
  e2eeEnabled: boolean;
  categories: Record<SyncCategory, boolean>;
  requireTargetOnlineForManualSync: boolean;
}
