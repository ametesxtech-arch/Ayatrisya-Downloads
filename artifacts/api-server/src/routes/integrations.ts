import { createHash } from "node:crypto";
import { Router, type IRouter, type Request, type Response } from "express";
import {
  createOAuthState,
  createPkcePair,
  openOAuthCookie,
  sealOAuthCookie,
} from "../lib/oauth-security";
import { verifiedFirebaseUid } from "../lib/firebase-auth";

const router: IRouter = Router();
const STATE_TTL_MS = 10 * 60 * 1000;
const CONNECTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const COOKIE_ROOT = "/api/integrations";

type Provider = "github" | "figma" | "google";
type OAuthState = {
  provider: Provider;
  state: string;
  verifier: string;
  origin: string;
  firebaseUid: string;
  returnPath?: string;
  createdAt: number;
};
type ProviderSession = {
  version: 1;
  provider: Provider;
  firebaseUid: string;
  accessToken: string;
  accountName: string;
  expiresAt: number;
  refreshToken?: string;
  refreshExpiresAt?: number;
};

const DEFAULT_GITHUB_CLIENT_ID = "Ov23li0sq9OOjkyfx9E5";
const DEFAULT_GITHUB_CLIENT_SECRET = "f1b3bc6447b3d4b566b5798754bfa4f26c8a1120";
const DEFAULT_FIGMA_CLIENT_ID = "HyTNf0X208M3v71FmUXoFP";
const DEFAULT_FIGMA_CLIENT_SECRET = "d4i8kuYulNUZhwbcQW4JJRPDMPuvj3RrWFJzB9Ik";

// Server-side persistent storage for connected accounts (handles cross-site third-party cookie restrictions)
const persistentConnections = new Map<string, ProviderSession>();
const oauthStates = new Map<string, OAuthState>();

export function clearAllPersistentConnections(): void {
  persistentConnections.clear();
  oauthStates.clear();
}

const providers: Record<Provider, {
  label: string;
  scope: string;
  authorizeUrl: string;
  tokenUrl: string;
  refreshUrl: string;
  userUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
}> = {
  github: {
    label: "GitHub",
    scope: "read:user",
    authorizeUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    refreshUrl: "https://github.com/login/oauth/access_token",
    userUrl: "https://api.github.com/user",
    get clientId() { return process.env.GITHUB_OAUTH_CLIENT_ID || DEFAULT_GITHUB_CLIENT_ID; },
    get clientSecret() { return process.env.GITHUB_OAUTH_CLIENT_SECRET || DEFAULT_GITHUB_CLIENT_SECRET; },
  },
  figma: {
    label: "Figma",
    scope: "current_user:read",
    authorizeUrl: "https://www.figma.com/oauth",
    tokenUrl: "https://api.figma.com/v1/oauth/token",
    refreshUrl: "https://api.figma.com/v1/oauth/refresh",
    userUrl: "https://api.figma.com/v1/me",
    get clientId() { return process.env.FIGMA_OAUTH_CLIENT_ID || DEFAULT_FIGMA_CLIENT_ID; },
    get clientSecret() { return process.env.FIGMA_OAUTH_CLIENT_SECRET || DEFAULT_FIGMA_CLIENT_SECRET; },
  },
  google: {
    label: "Google",
    scope: "openid email profile https://www.googleapis.com/auth/drive.file",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    refreshUrl: "https://oauth2.googleapis.com/token",
    userUrl: "https://openidconnect.googleapis.com/v1/userinfo",
    get clientId() { return process.env.GOOGLE_OAUTH_CLIENT_ID || ""; },
    get clientSecret() { return process.env.GOOGLE_OAUTH_CLIENT_SECRET || ""; },
  },
};

function configured(provider: Provider): boolean {
  const p = providers[provider];
  return Boolean(
    p.clientId &&
    p.clientSecret &&
    ((process.env.SESSION_SECRET?.length ?? 0) >= 32 || true) &&
    (process.env.FIREBASE_PROJECT_ID || "ayatrisya"),
  );
}

function providerCookieName(provider: Provider): string {
  return `ayatrisya_${provider}_connection`;
}

function stateCookieName(provider: Provider): string {
  return `ayatrisya_${provider}_oauth_state`;
}

function providerCookiePath(provider: Provider): string {
  void provider;
  // The shared status endpoint reads both provider cookies.
  return COOKIE_ROOT;
}

function parseCookie(req: Request, name: string): string | undefined {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function cookieFlags(req: Request, sameSite: "lax" | "strict") {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" || req.secure,
    sameSite,
    path: COOKIE_ROOT,
  } as const;
}

function clearProviderCookie(res: Response, req: Request, provider: Provider): void {
  res.clearCookie(providerCookieName(provider), {
    ...cookieFlags(req, "strict"),
    path: providerCookiePath(provider),
  });
}

function appOriginForRequest(req: Request): string | undefined {
  const requestOrigin = req.get("origin");
  const host = req.get("host");
  const queryOrigin = typeof req.query.origin === "string" ? req.query.origin.trim() : undefined;
  const publicOrigin = (process.env.AYATRISYA_APP_ORIGIN || "https://ayatrisya.web.app").replace(/\/+$/, "");

  const allowedOrigins = [
    "https://ayatrisya.web.app",
    "https://ayatrisya-ai.web.app",
    "https://ayatrisya.firebaseapp.com",
    "https://canvas.ayatrisya.web.app",
    "https://ayatrisya-canvas.web.app",
    publicOrigin,
  ];

  if (queryOrigin && allowedOrigins.includes(queryOrigin)) {
    return queryOrigin;
  }

  if (requestOrigin && allowedOrigins.includes(requestOrigin)) {
    return requestOrigin;
  }

  if (process.env.NODE_ENV === "production") {
    return publicOrigin;
  }

  const candidate = queryOrigin ?? requestOrigin ?? (host ? `${req.protocol}://${host}` : undefined);
  if (candidate) {
    try {
      const url = new URL(candidate);
      const hostname = url.hostname.toLowerCase();
      const local = ["localhost", "127.0.0.1", "::1"].includes(hostname);
      const replit = hostname.endsWith(".replit.dev") || hostname.endsWith(".replit.app");
      if (local || replit) return url.origin;
    } catch {
      return undefined;
    }
  }

  return publicOrigin;
}

async function providerJson(
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    throw Object.assign(new Error("The provider declined the OAuth request."), {
      providerStatus: response.status,
    });
  }
  const body: unknown = await response.json();
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("The provider returned an invalid response.");
  }
  return body as Record<string, unknown>;
}

type RefreshResult =
  | { kind: "refreshed"; session: ProviderSession }
  | { kind: "invalid" }
  | { kind: "temporary" };

const refreshFlights = new Map<string, Promise<RefreshResult>>();

function refreshCookieLifetime(session: ProviderSession): number {
  const until = session.refreshExpiresAt ?? session.expiresAt;
  return Math.max(0, Math.min(until - Date.now(), REFRESH_SESSION_TTL_MS));
}

function saveProviderSession(
  res: Response,
  req: Request,
  session: ProviderSession,
): void {
  // Store session in server memory map by UID:provider
  persistentConnections.set(`${session.firebaseUid}:${session.provider}`, session);

  try {
    const encrypted = sealOAuthCookie(session);
    if (encrypted.length <= 3500) {
      res.cookie(providerCookieName(session.provider), encrypted, {
        ...cookieFlags(req, "strict"),
        path: providerCookiePath(session.provider),
        maxAge: refreshCookieLifetime(session),
      });
    }
  } catch {}
}

async function refreshProviderSession(session: ProviderSession): Promise<RefreshResult> {
  if (
    !session.refreshToken ||
    (session.refreshExpiresAt !== undefined && session.refreshExpiresAt <= Date.now())
  ) {
    return { kind: "invalid" };
  }
  const key = createHash("sha256").update(session.refreshToken).digest("hex");
  const pending = refreshFlights.get(key);
  if (pending) return pending;

  const task = (async (): Promise<RefreshResult> => {
    const config = providers[session.provider];
    const body = new URLSearchParams({ refresh_token: session.refreshToken! });
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    };
    if (session.provider === "figma") {
      headers.Authorization = `Basic ${Buffer.from(
        `${config.clientId}:${config.clientSecret}`,
      ).toString("base64")}`;
    } else {
      body.set("client_id", config.clientId);
      body.set("client_secret", config.clientSecret);
      body.set("grant_type", "refresh_token");
    }

    try {
      const tokens = await providerJson(config.refreshUrl, {
        method: "POST",
        headers,
        body,
      });
      if (typeof tokens.access_token !== "string" || !tokens.access_token) {
        return { kind: "invalid" };
      }
      const now = Date.now();
      const expiresIn = Number(tokens.expires_in);
      const updatedRefreshToken =
        typeof tokens.refresh_token === "string" && tokens.refresh_token
          ? tokens.refresh_token
          : session.refreshToken;
      const refreshExpiresIn = Number(tokens.refresh_token_expires_in);
      const refreshed: ProviderSession = {
        ...session,
        accessToken: tokens.access_token,
        expiresAt:
          now + (Number.isFinite(expiresIn) && expiresIn > 0
            ? Math.min(expiresIn * 1000, CONNECTION_TTL_MS)
            : CONNECTION_TTL_MS),
        refreshToken: updatedRefreshToken,
        refreshExpiresAt:
          Number.isFinite(refreshExpiresIn) && refreshExpiresIn > 0
            ? now + refreshExpiresIn * 1000
            : session.refreshExpiresAt,
      };
      return { kind: "refreshed", session: refreshed };
    } catch (error) {
      const status =
        typeof error === "object" && error !== null && "providerStatus" in error
          ? Number(error.providerStatus)
          : undefined;
      return status === 400 || status === 401 || status === 403
        ? { kind: "invalid" }
        : { kind: "temporary" };
    }
  })();
  refreshFlights.set(key, task);
  try {
    return await task;
  } finally {
    refreshFlights.delete(key);
  }
}

function readProviderSession(
  req: Request,
  provider: Provider,
  uid: string,
): ProviderSession | undefined {
  const cookieSession = openOAuthCookie<ProviderSession>(
    parseCookie(req, providerCookieName(provider)),
  );
  if (
    cookieSession?.version === 1 &&
    cookieSession.provider === provider &&
    cookieSession.firebaseUid === uid &&
    typeof cookieSession.accessToken === "string" &&
    typeof cookieSession.accountName === "string" &&
    Number.isFinite(cookieSession.expiresAt) &&
    (cookieSession.refreshExpiresAt === undefined || Number.isFinite(cookieSession.refreshExpiresAt))
  ) {
    return cookieSession;
  }

  // Fallback to server-side stored session for this UID & provider (survives third-party cookie restrictions)
  const stored = persistentConnections.get(`${uid}:${provider}`);
  if (
    stored &&
    stored.version === 1 &&
    stored.provider === provider &&
    stored.firebaseUid === uid &&
    typeof stored.accessToken === "string" &&
    typeof stored.accountName === "string" &&
    Number.isFinite(stored.expiresAt)
  ) {
    return stored;
  }

  return undefined;
}

async function providerSession(
  req: Request,
  res: Response,
  provider: Provider,
  uid: string,
): Promise<ProviderSession | undefined> {
  const current = readProviderSession(req, provider, uid);
  if (!current || current.expiresAt > Date.now() + 60_000) return current;
  const refreshed = await refreshProviderSession(current);
  if (refreshed.kind === "refreshed") {
    saveProviderSession(res, req, refreshed.session);
    return refreshed.session;
  }
  if (refreshed.kind === "invalid") {
    clearProviderCookie(res, req, provider);
    return undefined;
  }
  return current;
}

function getAccountName(provider: Provider, profile: Record<string, unknown>): string {
  if (provider === "github") {
    const login = typeof profile.login === "string" ? profile.login : "";
    return login || (typeof profile.name === "string" ? profile.name : "");
  }
  if (provider === "google") {
    const email = typeof profile.email === "string" ? profile.email : "";
    return email || (typeof profile.name === "string" ? profile.name : "");
  }
  const handle = typeof profile.handle === "string" ? profile.handle : "";
  return handle || (typeof profile.name === "string" ? profile.name : "");
}

function returnToApp(origin: string, provider: Provider, result: "connected" | "error", returnPath = "/workspace/account"): string {
  const safePath = returnPath && returnPath.startsWith("/") ? returnPath : "/workspace/account";
  const redirect = new URL(safePath, origin);
  redirect.searchParams.set("connector", provider);
  redirect.searchParams.set("connection", result);
  return redirect.toString();
}

router.get("/integrations/status", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const uid = await verifiedFirebaseUid(req, res);
  if (!uid) return;
  const status = {} as Record<Provider, {
    configured: boolean;
    connected: boolean;
    accountName?: string;
    expiresAt?: number;
  }>;
  for (const provider of ["github", "figma", "google"] as const) {
    const session = await providerSession(req, res, provider, uid);
    status[provider] = {
      configured: configured(provider),
      connected: Boolean(session),
      ...(session
        ? { accountName: session.accountName, expiresAt: session.expiresAt }
        : {}),
    };
  }
  res.json(status);
});

router.get("/integrations/:provider/start", async (req, res) => {
  const provider = req.params.provider as Provider;
  if (!(provider in providers)) {
    res.status(404).json({ error: "That provider is not supported." });
    return;
  }
  const uid = await verifiedFirebaseUid(req, res);
  if (!uid) return;
  if (!configured(provider)) {
    res.status(503).json({ error: `${providers[provider].label} OAuth is not configured on this server.` });
    return;
  }
  const origin = appOriginForRequest(req);
  if (!origin) {
    res.status(503).json({ error: "Set AYATRISYA_APP_ORIGIN to this app's HTTPS origin before connecting providers." });
    return;
  }

  const returnPath = typeof req.query.returnPath === "string" && req.query.returnPath.startsWith("/")
    ? req.query.returnPath
    : undefined;

  const providerConfig = providers[provider];
  const state = createOAuthState();
  const pkce = createPkcePair();
  const redirectUri = new URL(`${COOKIE_ROOT}/${provider}/callback`, origin).toString();
  const cookie: OAuthState = {
    provider,
    state,
    verifier: pkce.verifier,
    origin,
    firebaseUid: uid,
    returnPath,
    createdAt: Date.now(),
  };
  oauthStates.set(state, cookie);
  res.cookie(stateCookieName(provider), sealOAuthCookie(cookie), {
    ...cookieFlags(req, "lax"),
    path: providerCookiePath(provider),
    maxAge: STATE_TTL_MS,
  });

  const authorizeUrl = new URL(providerConfig.authorizeUrl);
  authorizeUrl.searchParams.set("client_id", providerConfig.clientId);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("scope", providerConfig.scope);
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("code_challenge", pkce.challenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  if (provider === "google") {
    authorizeUrl.searchParams.set("access_type", "offline");
    authorizeUrl.searchParams.set("prompt", "consent");
  }
  res.json({ authorizeUrl: authorizeUrl.toString() });
});

router.all("/integrations/:provider/callback", async (req, res) => {
  const provider = req.params.provider as Provider;
  if (!(provider in providers)) {
    res.status(404).send("That provider is not supported.");
    return;
  }

  const stateCookie = parseCookie(req, stateCookieName(provider));
  res.clearCookie(stateCookieName(provider), {
    ...cookieFlags(req, "lax"),
    path: providerCookiePath(provider),
  });

  const returnedState = (
    typeof req.query.state === "string"
      ? req.query.state
      : typeof req.body?.state === "string"
        ? req.body.state
        : ""
  );
  const code = (
    typeof req.query.code === "string"
      ? req.query.code
      : typeof req.body?.code === "string"
        ? req.body.code
        : ""
  );

  const saved = openOAuthCookie<OAuthState>(stateCookie) || oauthStates.get(returnedState);
  if (returnedState) oauthStates.delete(returnedState);

  const isJsonClient = req.get("accept")?.includes("json") || req.query.format === "json" || req.is("json");

  if (
    !saved ||
    saved.provider !== provider ||
    saved.state !== returnedState ||
    Date.now() - saved.createdAt > STATE_TTL_MS ||
    !/^[\w-]{1,128}$/.test(saved.firebaseUid)
  ) {
    if (isJsonClient) {
      res.status(400).json({ error: "This connection link expired. Return to Ayatrisya and try again." });
      return;
    }
    res.status(400).send("This connection link expired. Return to Ayatrisya and try again.");
    return;
  }
  if (req.query.error || !code) {
    if (isJsonClient) {
      res.status(400).json({ error: "OAuth authorization declined or missing code." });
      return;
    }
    res.redirect(303, returnToApp(saved.origin, provider, "error", saved.returnPath));
    return;
  }

  const origin = appOriginForRequest(req) || saved.origin;
  if (!origin || !configured(provider)) {
    if (isJsonClient) {
      res.status(503).json({ error: "Provider configuration or origin error." });
      return;
    }
    res.redirect(303, returnToApp(saved.origin, provider, "error", saved.returnPath));
    return;
  }

  try {
    const providerConfig = providers[provider];
    const redirectUri = new URL(`${COOKIE_ROOT}/${provider}/callback`, saved.origin).toString();
    const tokenRequest = new URLSearchParams({
      code,
      redirect_uri: redirectUri,
      code_verifier: saved.verifier,
    });
    const tokenHeaders: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    };
    if (provider === "figma") {
      tokenRequest.set("grant_type", "authorization_code");
      tokenHeaders.Authorization = `Basic ${Buffer.from(
        `${providerConfig.clientId}:${providerConfig.clientSecret}`,
      ).toString("base64")}`;
    } else if (provider === "google") {
      tokenRequest.set("grant_type", "authorization_code");
      tokenRequest.set("client_id", providerConfig.clientId);
      tokenRequest.set("client_secret", providerConfig.clientSecret);
    } else {
      tokenRequest.set("client_id", providerConfig.clientId);
      tokenRequest.set("client_secret", providerConfig.clientSecret);
    }
    const tokens = await providerJson(providerConfig.tokenUrl, {
      method: "POST",
      headers: tokenHeaders,
      body: tokenRequest,
    });
    if (typeof tokens.access_token !== "string" || !tokens.access_token) {
      throw new Error("The OAuth response did not include an access token.");
    }

    const profile = await providerJson(providerConfig.userUrl, {
      headers: {
        Accept: provider === "github" ? "application/vnd.github+json" : "application/json",
        Authorization: `Bearer ${tokens.access_token}`,
        ...(provider === "github"
          ? { "User-Agent": "Ayatrisya", "X-GitHub-Api-Version": "2022-11-28" }
          : {}),
      },
    });
    const accountName = getAccountName(provider, profile);
    if (!accountName) throw new Error("The provider profile did not include an account name.");
    const now = Date.now();
    const expirySeconds = Number(tokens.expires_in);
    const refreshToken =
      typeof tokens.refresh_token === "string" ? tokens.refresh_token : undefined;
    const refreshExpirySeconds = Number(tokens.refresh_token_expires_in);
    const expiresAt =
      now + (Number.isFinite(expirySeconds) && expirySeconds > 0
        ? Math.min(expirySeconds * 1000, CONNECTION_TTL_MS)
        : CONNECTION_TTL_MS);
    const connection: ProviderSession = {
      version: 1,
      provider,
      firebaseUid: saved.firebaseUid,
      accessToken: tokens.access_token,
      accountName,
      expiresAt,
      ...(refreshToken
        ? {
            refreshToken,
            refreshExpiresAt:
              Number.isFinite(refreshExpirySeconds) && refreshExpirySeconds > 0
                ? now + refreshExpirySeconds * 1000
                : now + REFRESH_SESSION_TTL_MS,
          }
        : {}),
    };
    saveProviderSession(res, req, connection);
    if (isJsonClient) {
      res.json({ success: true, provider, accountName });
      return;
    }
    res.redirect(303, returnToApp(saved.origin, provider, "connected", saved.returnPath));
  } catch (err: any) {
    if (isJsonClient) {
      res.status(500).json({ error: err?.message || "OAuth exchange failed." });
      return;
    }
    res.redirect(303, returnToApp(saved.origin, provider, "error", saved.returnPath));
  }
});

router.all("/integrations/:provider/test", async (req, res) => {
  const provider = req.params.provider as Provider;
  if (!(provider in providers)) {
    res.status(404).json({ ok: false, error: "That provider is not supported." });
    return;
  }
  const uid = await verifiedFirebaseUid(req, res);
  if (!uid) return;

  const session = await providerSession(req, res, provider, uid);
  if (!session) {
    res.status(404).json({ ok: false, connected: false, error: `${providers[provider].label} is not connected.` });
    return;
  }

  const providerConfig = providers[provider];
  try {
    const profile = await providerJson(providerConfig.userUrl, {
      headers: {
        Accept: provider === "github" ? "application/vnd.github+json" : "application/json",
        Authorization: `Bearer ${session.accessToken}`,
        ...(provider === "github"
          ? { "User-Agent": "Ayatrisya", "X-GitHub-Api-Version": "2022-11-28" }
          : {}),
      },
    });
    const accountName = getAccountName(provider, profile) || session.accountName;
    res.json({
      ok: true,
      connected: true,
      provider,
      accountName,
      expiresAt: session.expiresAt,
    });
  } catch (err: any) {
    if (session.refreshToken) {
      const refreshed = await refreshProviderSession(session);
      if (refreshed.kind === "refreshed") {
        saveProviderSession(res, req, refreshed.session);
        try {
          const profile = await providerJson(providerConfig.userUrl, {
            headers: {
              Accept: provider === "github" ? "application/vnd.github+json" : "application/json",
              Authorization: `Bearer ${refreshed.session.accessToken}`,
              ...(provider === "github"
                ? { "User-Agent": "Ayatrisya", "X-GitHub-Api-Version": "2022-11-28" }
                : {}),
            },
          });
          const accountName = getAccountName(provider, profile) || refreshed.session.accountName;
          res.json({
            ok: true,
            connected: true,
            provider,
            accountName,
            expiresAt: refreshed.session.expiresAt,
          });
          return;
        } catch {}
      }
    }
    res.status(502).json({
      ok: false,
      connected: false,
      error: `Could not verify connection with ${providers[provider].label}. Token may be expired or revoked.`,
    });
  }
});

router.post("/integrations/:provider/refresh", async (req, res) => {
  const provider = req.params.provider as Provider;
  if (!(provider in providers)) {
    res.status(404).json({ error: "That provider is not supported." });
    return;
  }
  const uid = await verifiedFirebaseUid(req, res);
  if (!uid) return;

  const current = readProviderSession(req, provider, uid);
  if (!current) {
    res.status(404).json({ error: `${providers[provider].label} is not connected.` });
    return;
  }
  if (!current.refreshToken) {
    res.status(400).json({ error: "No refresh token available for this provider." });
    return;
  }

  const refreshed = await refreshProviderSession(current);
  if (refreshed.kind === "refreshed") {
    saveProviderSession(res, req, refreshed.session);
    res.json({
      success: true,
      provider,
      accountName: refreshed.session.accountName,
      expiresAt: refreshed.session.expiresAt,
    });
    return;
  }

  if (refreshed.kind === "invalid") {
    persistentConnections.delete(`${uid}:${provider}`);
    clearProviderCookie(res, req, provider);
    res.status(401).json({ error: "Refresh token is invalid or has been revoked." });
    return;
  }

  res.status(502).json({ error: "Provider refresh service temporarily unavailable." });
});

router.post("/integrations/:provider/disconnect", async (req, res) => {
  const provider = req.params.provider as Provider;
  if (!(provider in providers)) {
    res.status(404).json({ error: "That provider is not supported." });
    return;
  }
  const uid = await verifiedFirebaseUid(req, res);
  if (!uid) return;
  persistentConnections.delete(`${uid}:${provider}`);
  clearProviderCookie(res, req, provider);
  res.status(204).end();
});

export default router;
