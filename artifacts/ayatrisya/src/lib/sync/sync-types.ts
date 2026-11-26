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

export interface SyncOperationCounts {
  conversationsUploaded: number;
  conversationsDownloaded: number;
  messagesVerified: number;
  memoriesUpdated: number;
  projectsUpdated: number;
  artifactsTransferred: number;
}

export interface SyncHistoryEntry {
  id: string;
  syncOpId?: string;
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
    | 'applying'
    | 'verifying'
    | 'completed';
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
