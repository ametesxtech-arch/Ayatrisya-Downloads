import crypto from "node:crypto";
import type http from "node:http";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { logger } from "../logger";
import { synthesizeWithGateway } from "./voice-gateway";

export const MAX_LIVE_SESSIONS = 100;
export const SESSION_TTL_MS = 10 * 60 * 1000;
export const MAX_PENDING_JOBS_PER_SESSION = 8;

interface LiveSession {
  id: string;
  uid: string;
  ws: WebSocket;
  createdAt: number;
  lastActivityAt: number;
  activeTurnId: number;
  turnControllers: Map<number, AbortController>;
  pendingJobs: number;
  nextExpectedSeq: Map<number, number>;
  completedChunks: Map<number, Map<number, { buffer: Buffer; mimeType: string; engine: string; ttfaMs: number }>>;
}

function hashTurnId(turnId: number): number {
  return turnId >>> 0;
}

/**
 * Encodes an audio chunk into a compact binary WebSocket frame:
 * [4B turnId uint32BE][4B seq uint32BE][1B flags (bit0: 1=mpeg, 0=wav)][audio bytes]
 * Avoids Base64 inflation on the Render gateway.
 */
export function encodeBinaryAudioFrame(
  turnId: number,
  seq: number,
  mimeType: string,
  audioBuffer: Buffer,
): Buffer {
  const header = Buffer.allocUnsafe(9);
  header.writeUInt32BE(hashTurnId(turnId), 0);
  header.writeUInt32BE(seq >>> 0, 4);
  header.writeUInt8(mimeType.includes("mpeg") ? 1 : 0, 8);
  return Buffer.concat([header, audioBuffer]);
}

export class LiveVoiceSessionManager {
  private wss: WebSocketServer;
  private sessions = new Map<string, LiveSession>();
  private cleanupTimer: ReturnType<typeof setInterval>;

  constructor() {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
    this.wss.on("connection", (ws, req) => this.handleConnection(ws, req));
    this.cleanupTimer = setInterval(() => this.pruneExpiredSessions(), 60_000);
    if (typeof this.cleanupTimer.unref === "function") {
      this.cleanupTimer.unref();
    }
  }

  attachToServer(server: http.Server): void {
    server.on("upgrade", (req, socket, head) => {
      const urlPath = (req.url || "").split("?")[0];
      if (urlPath !== "/api/voice/ws") {
        return;
      }
      if (this.sessions.size >= MAX_LIVE_SESSIONS) {
        socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit("connection", ws, req);
      });
    });
  }

  private sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private handleConnection(ws: WebSocket, req: http.IncomingMessage): void {
    const sessionId = `vs_${crypto.randomBytes(8).toString("hex")}`;
    const url = new URL(req.url || "/api/voice/ws", "http://127.0.0.1");
    const uid = url.searchParams.get("uid") || "guest";

    const session: LiveSession = {
      id: sessionId,
      uid,
      ws,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      activeTurnId: 0,
      turnControllers: new Map(),
      pendingJobs: 0,
      nextExpectedSeq: new Map(),
      completedChunks: new Map(),
    };
    this.sessions.set(sessionId, session);

    this.sendJson(ws, {
      type: "session_ready",
      sessionId,
      binaryAudio: true,
      maxPendingJobs: MAX_PENDING_JOBS_PER_SESSION,
    });

    ws.on("message", (raw) => {
      void this.handleMessage(session, raw);
    });

    ws.on("close", () => {
      this.destroySession(sessionId);
    });

    ws.on("error", () => {
      this.destroySession(sessionId);
    });
  }

  private async handleMessage(session: LiveSession, raw: RawData): Promise<void> {
    session.lastActivityAt = Date.now();
    let msg: any;
    try {
      const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf-8") : Buffer.concat(raw as Buffer[]).toString("utf-8");
      msg = JSON.parse(text);
    } catch {
      this.sendJson(session.ws, { type: "error", code: "invalid_json", message: "Invalid JSON control frame" });
      return;
    }

    if (msg.type === "ping") {
      this.sendJson(session.ws, { type: "pong", ts: Date.now() });
      return;
    }

    if (msg.type === "cancel") {
      const turnId = Number(msg.turnId ?? session.activeTurnId);
      this.cancelTurn(session, turnId);
      this.sendJson(session.ws, { type: "cancelled", turnId });
      return;
    }

    if (msg.type === "tts_chunk") {
      const turnId = Number(msg.turnId ?? 1);
      const seq = Number(msg.seq ?? 0);
      const text = typeof msg.text === "string" ? msg.text.trim() : "";
      if (!text) return;

      if (turnId < session.activeTurnId) {
        return; // Stale turn already cancelled
      }
      if (turnId > session.activeTurnId) {
        // New turn supersedes older turns
        this.cancelTurn(session, session.activeTurnId);
        session.activeTurnId = turnId;
      }

      if (session.pendingJobs >= MAX_PENDING_JOBS_PER_SESSION) {
        this.sendJson(session.ws, {
          type: "backpressure",
          turnId,
          seq,
          message: "TTS queue full; slowing producer",
        });
        return;
      }

      let ac = session.turnControllers.get(turnId);
      if (!ac) {
        ac = new AbortController();
        session.turnControllers.set(turnId, ac);
      }
      if (!session.nextExpectedSeq.has(turnId)) {
        session.nextExpectedSeq.set(turnId, 0);
      }

      session.pendingJobs += 1;
      try {
        const result = await synthesizeWithGateway({
          text,
          voice: typeof msg.voice === "string" ? msg.voice : "ayatrisya-neural",
          language: typeof msg.language === "string" ? msg.language : "en",
          style: typeof msg.style === "string" ? msg.style : "balanced",
          speed: typeof msg.speed === "number" ? msg.speed : 1.0,
          uid: session.uid,
        });

        if (ac.signal.aborted || session.activeTurnId !== turnId || session.ws.readyState !== WebSocket.OPEN) {
          return;
        }

        // Store and flush in strict seq order
        let turnMap = session.completedChunks.get(turnId);
        if (!turnMap) {
          turnMap = new Map();
          session.completedChunks.set(turnId, turnMap);
        }
        turnMap.set(seq, result);
        this.flushOrderedChunks(session, turnId);
      } catch (err: any) {
        if (!ac.signal.aborted) {
          this.sendJson(session.ws, {
            type: "tts_error",
            turnId,
            seq,
            message: err?.message || "TTS chunk synthesis failed",
          });
        }
      } finally {
        session.pendingJobs = Math.max(0, session.pendingJobs - 1);
      }
    }
  }

  private flushOrderedChunks(session: LiveSession, turnId: number): void {
    const turnMap = session.completedChunks.get(turnId);
    if (!turnMap) return;
    let expected = session.nextExpectedSeq.get(turnId) ?? 0;

    while (turnMap.has(expected)) {
      const chunk = turnMap.get(expected)!;
      turnMap.delete(expected);

      if (session.ws.readyState !== WebSocket.OPEN || session.activeTurnId !== turnId) {
        break;
      }

      this.sendJson(session.ws, {
        type: "tts_chunk_meta",
        turnId,
        seq: expected,
        mimeType: chunk.mimeType,
        engine: chunk.engine,
        ttfaMs: chunk.ttfaMs,
      });
      const frame = encodeBinaryAudioFrame(turnId, expected, chunk.mimeType, chunk.buffer);
      session.ws.send(frame);
      expected += 1;
    }
    session.nextExpectedSeq.set(turnId, expected);
  }

  private cancelTurn(session: LiveSession, turnId: number): void {
    const ac = session.turnControllers.get(turnId);
    if (ac) {
      ac.abort();
      session.turnControllers.delete(turnId);
    }
    session.completedChunks.delete(turnId);
    session.nextExpectedSeq.delete(turnId);
  }

  private destroySession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    for (const ac of session.turnControllers.values()) {
      ac.abort();
    }
    session.turnControllers.clear();
    session.completedChunks.clear();
    this.sessions.delete(sessionId);
    logger.debug({ sessionId }, "Closed live voice WebSocket session");
  }

  private pruneExpiredSessions(): void {
    const now = Date.now();
    for (const [id, s] of this.sessions.entries()) {
      if (now - s.lastActivityAt > SESSION_TTL_MS || s.ws.readyState !== WebSocket.OPEN) {
        try {
          s.ws.close(1000, "Session expired");
        } catch {}
        this.destroySession(id);
      }
    }
  }

  getActiveSessionCount(): number {
    return this.sessions.size;
  }

  close(): void {
    clearInterval(this.cleanupTimer);
    for (const id of Array.from(this.sessions.keys())) {
      this.destroySession(id);
    }
    this.wss.close();
  }
}

export const defaultLiveVoiceManager = new LiveVoiceSessionManager();
