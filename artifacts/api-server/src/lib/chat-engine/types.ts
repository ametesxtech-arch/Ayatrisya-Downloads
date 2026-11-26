// Chat Provider Architecture Types & Telemetry Models for Ayatrisya AI
// Priority Sequence:
// 1. AYATRISYA OWN AI MODEL — PRIMARY
// 2. HUGGING FACE — FALLBACK 1
// 3. GOOGLE GEMINI — FALLBACK 2
// 4. CLOUDFLARE WORKERS AI — FINAL FALLBACK
//
// Copyright (c) AMETESX. All rights reserved.

export type ChatProviderName =
  | "ayatrisya-own-model"
  | "huggingface"
  | "gemini"
  | "cloudflare";

export type DiagnosticPreference =
  | "ayatrisya-only"
  | "huggingface-only"
  | "gemini-only"
  | "cloudflare-only";

export interface ChatAttachmentFrame {
  timestampSec: number;
  timestampLabel: string;
  mimeType: string;
  dataBase64: string;
}

export interface ChatAttachment {
  name: string;
  mimeType: string;
  dataBase64?: string;
  textContent?: string;
  size?: number;
  width?: number;
  height?: number;
  durationSec?: number;
  samplingNote?: string;
  frames?: ChatAttachmentFrame[];
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  attachments?: ChatAttachment[];
}

export interface ChatGenerationRequest {
  messages: ChatMessage[];
  model: "v1-fast" | "v2-best";
  mode: "Normal" | "Savage" | "Joke";
  stream: boolean;
  conversationId?: string;
  personalization?: Record<string, unknown>;
  attachments?: ChatAttachment[];
  diagnosticProvider?: DiagnosticPreference;
  allowFallback?: boolean;
}

export interface ProviderAttemptRecord {
  stage: 1 | 2 | 3 | 4;
  provider: ChatProviderName;
  model: string;
  status: "success" | "failed" | "skipped";
  statusCode?: number;
  failureReason?: string;
  latencyMs: number;
}

export interface ChatRequestTelemetry {
  requestId: string;
  requestedModel: "v1-fast" | "v2-best";
  primaryProvider: "ayatrisya-own-model";
  actualProvider: ChatProviderName | "none";
  actualModel: string;
  attemptOrder: ChatProviderName[];
  attempts: ProviderAttemptRecord[];
  fallbackUsed: boolean;
  fallbackTrigger?: string;
  latencyMs: number;
  ttftMs?: number;
  retryCount?: number;
  outcome: "success" | "all_failed" | "refused";
  diagnosticMode?: DiagnosticPreference;
}

export interface ChatGenerationResult {
  text: string;
  provider: ChatProviderName;
  model: string;
  publicModelLabel?: string;
  stage: 1 | 2 | 3 | 4;
  fallbackUsed: boolean;
  fallbackTrigger?: string;
  latencyMs: number;
  telemetry: ChatRequestTelemetry;
}

export interface StreamChunkHandler {
  onToken: (token: string) => void;
  signal?: AbortSignal;
}
