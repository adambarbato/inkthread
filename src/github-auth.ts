import { randomBytes, timingSafeEqual } from "node:crypto";

export interface GithubConfig {
  origin: string;
  github: string;
  clientId: string;
  clientSecret: string;
}

export interface NormalizedConfig {
  origin: string;
  isHttpsOrigin: boolean;
  githubOrigin: string;
  githubWebOrigin: string;
  restBase: string;
  graphqlUrl: string;
  authorizeUrl: string;
  tokenUrl: string;
  allowedOutboundOrigins: Set<string>;
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
}

export interface SessionRecord {
  id: string;
  token: string;
  user: string;
  userId?: number;
  createdAt: number;
  expiresAt: number;
}

interface PendingOAuthState {
  state: string;
  browserSessionId: string;
  returnTo: string;
  expiresAt: number;
}

export const SESSION_COOKIE_NAME = "inkthread_session";
const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_REDIRECTS = 2;

export function normalizeConfig(config: GithubConfig): NormalizedConfig {
  if (!config || typeof config !== "object") {
    throw new Error("githubHandler requires a config object");
  }
  const { origin, github, clientId, clientSecret } = config;
  if (!clientId || typeof clientId !== "string" || !clientId.trim()) {
    throw new Error("config.clientId is required");
  }
  if (!clientSecret || typeof clientSecret !== "string" || !clientSecret.trim()) {
    throw new Error("config.clientSecret is required");
  }

  const originUrl = parseStrictOrigin(origin, "config.origin", true);
  const githubUrl = parseStrictOrigin(github, "config.github", false);

  const isGithubCom =
    githubUrl.hostname.toLowerCase() === "github.com" &&
    (githubUrl.port === "" || githubUrl.port === "443");

  const githubOrigin = githubUrl.origin;
  const restBase = isGithubCom ? "https://api.github.com" : `${githubOrigin}/api/v3`;
  const graphqlUrl = isGithubCom ? "https://api.github.com/graphql" : `${githubOrigin}/api/graphql`;
  const authorizeUrl = `${githubOrigin}/login/oauth/authorize`;
  const tokenUrl = `${githubOrigin}/login/oauth/access_token`;

  const allowedOutboundOrigins = new Set<string>([githubOrigin]);
  if (isGithubCom) {
    allowedOutboundOrigins.add("https://api.github.com");
  }

  return {
    origin: originUrl.origin,
    isHttpsOrigin: originUrl.protocol === "https:",
    githubOrigin,
    githubWebOrigin: githubOrigin,
    restBase,
    graphqlUrl,
    authorizeUrl,
    tokenUrl,
    allowedOutboundOrigins,
    clientId: clientId.trim(),
    clientSecret: clientSecret.trim(),
    callbackUrl: `${originUrl.origin}/auth/callback`,
  };
}

function parseStrictOrigin(raw: string, label: string, allowHttp: boolean): URL {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(`${label} must be a non-empty URL origin`);
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${label} is not a valid URL`);
  }
  if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) {
    throw new Error(`${label} must use HTTPS`);
  }
  if (url.username || url.password) {
    throw new Error(`${label} must not contain credentials`);
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new Error(`${label} must be an origin without path, query, or fragment`);
  }
  return url;
}

export function randomToken(byteLength = 32): string {
  return randomBytes(byteLength).toString("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.get("cookie");
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name && !(name in out)) {
      out[name] = val;
    }
  }
  return out;
}

export function buildSessionCookie(
  value: string,
  isHttps: boolean,
  maxAgeSeconds?: number,
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (isHttps) {
    parts.push("Secure");
  }
  if (typeof maxAgeSeconds === "number") {
    parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`);
    if (maxAgeSeconds <= 0) {
      parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    }
  }
  return parts.join("; ");
}

export function validateReturnTo(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return "/";
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return "/";
  if (/[\x00-\x1f\x7f\\]/.test(trimmed)) return "/";
  // Verify parsing against a dummy origin keeps the exact same origin
  try {
    const resolved = new URL(trimmed, "https://review.invalid");
    if (resolved.pathname.startsWith("//") || resolved.origin !== "https://review.invalid") return "/";
    if (resolved.pathname.startsWith("/api/") || resolved.pathname === "/api") return "/";
    if (resolved.pathname.startsWith("/auth/") || resolved.pathname === "/auth") return "/";
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return "/";
  }
}

export function buildLoginUrl(req: Request, config: NormalizedConfig, fallbackParams?: {
  owner?: string | null;
  repo?: string | null;
  pr?: string | null;
  file?: string | null;
}): string {
  let returnTo = "/";
  const referer = req.headers.get("referer");
  if (referer) {
    try {
      const refUrl = new URL(referer);
      if (refUrl.origin === config.origin) {
        const candidate = validateReturnTo(`${refUrl.pathname}${refUrl.search}`);
        if (candidate !== "/") {
          returnTo = candidate;
        }
      }
    } catch {
      // Ignore malformed Referer
    }
  }
  if (returnTo === "/" && fallbackParams?.owner && fallbackParams?.repo && fallbackParams?.pr) {
    const owner = fallbackParams.owner.trim();
    const repo = fallbackParams.repo.trim();
    const pr = fallbackParams.pr.trim();
    if (
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(owner) &&
      /^[A-Za-z0-9._-]{1,100}$/.test(repo) &&
      /^[1-9][0-9]{0,9}$/.test(pr)
    ) {
      const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pull/${pr}`;
      let qs = "";
      if (fallbackParams.file && !/[\x00-\x1f\x7f\\]/.test(fallbackParams.file)) {
        const encodedFile = fallbackParams.file
          .split("/")
          .map((seg) => encodeURIComponent(seg))
          .join("/");
        qs = `?file=${encodedFile}`;
      }
      returnTo = validateReturnTo(`${base}${qs}`);
    }
  }
  return `/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
}

export class SessionStore {
  private sessions = new Map<string, SessionRecord>();
  private oauthStates = new Map<string, PendingOAuthState>();

  private prune(now = Date.now()): void {
    for (const [id, rec] of this.sessions) {
      if (rec.expiresAt <= now) this.sessions.delete(id);
    }
    for (const [state, rec] of this.oauthStates) {
      if (rec.expiresAt <= now) this.oauthStates.delete(state);
    }
  }

  getSession(id: string | undefined): SessionRecord | null {
    if (!id) return null;
    const now = Date.now();
    const rec = this.sessions.get(id);
    if (!rec) return null;
    if (rec.expiresAt <= now) {
      this.sessions.delete(id);
      return null;
    }
    return rec;
  }

  createSession(
    token: string,
    user: string,
    userId?: number,
    expiresInSeconds?: number,
  ): SessionRecord {
    this.prune();
    const now = Date.now();
    const ttlMs =
      typeof expiresInSeconds === "number" && Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
        ? Math.min(DEFAULT_SESSION_TTL_MS, Math.floor(expiresInSeconds * 1000))
        : DEFAULT_SESSION_TTL_MS;
    const id = randomToken(32);
    const rec: SessionRecord = {
      id,
      token,
      user,
      userId,
      createdAt: now,
      expiresAt: now + ttlMs,
    };
    this.sessions.set(id, rec);
    return rec;
  }

  deleteSession(id: string | undefined): void {
    if (id) {
      this.sessions.delete(id);
    }
  }

  createOAuthState(browserSessionId: string, returnTo: string): string {
    this.prune();
    const state = randomToken(32);
    this.oauthStates.set(state, {
      state,
      browserSessionId,
      returnTo,
      expiresAt: Date.now() + OAUTH_STATE_TTL_MS,
    });
    return state;
  }

  consumeOAuthState(
    state: string | null,
    browserSessionId: string | undefined,
  ): { returnTo: string } | null {
    this.prune();
    if (!state || !browserSessionId) return null;
    const pending = this.oauthStates.get(state);
    // Always delete on lookup attempt so state is strictly one-time
    this.oauthStates.delete(state);
    if (!pending) return null;
    if (pending.expiresAt <= Date.now()) return null;
    if (!safeEqual(pending.state, state)) return null;
    if (!safeEqual(pending.browserSessionId, browserSessionId)) return null;
    return { returnTo: pending.returnTo };
  }
}

export class OutboundSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutboundSecurityError";
  }
}

export async function ghFetch(
  config: NormalizedConfig,
  rawUrl: string,
  init: RequestInit = {},
): Promise<Response> {
  let currentUrl = validateOutboundUrl(rawUrl, config.allowedOutboundOrigins);
  let redirects = 0;

  while (true) {
    const headers = new Headers(init.headers);
    if (!headers.has("User-Agent")) {
      headers.set("User-Agent", "inkthread");
    }

    const res = await fetch(currentUrl.toString(), {
      ...init,
      headers,
      redirect: "manual",
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new OutboundSecurityError("Upstream redirect missing Location header");
      }
      if (redirects >= MAX_REDIRECTS) {
        throw new OutboundSecurityError("Too many upstream redirects");
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new OutboundSecurityError("Upstream redirect returned invalid URL");
      }
      // Strictly reject cross-origin redirects or redirects with credentials
      if (nextUrl.origin !== currentUrl.origin) {
        throw new OutboundSecurityError(
          `Blocked cross-origin redirect from ${currentUrl.origin} to ${nextUrl.origin}`,
        );
      }
      validateOutboundUrl(nextUrl.toString(), config.allowedOutboundOrigins);
      currentUrl = nextUrl;
      redirects += 1;
      continue;
    }

    return res;
  }
}

function validateOutboundUrl(rawUrl: string, allowedOrigins: Set<string>): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new OutboundSecurityError("Invalid outbound URL");
  }
  if (parsed.protocol !== "https:") {
    throw new OutboundSecurityError("Outbound requests must use HTTPS");
  }
  if (parsed.username || parsed.password) {
    throw new OutboundSecurityError("Outbound URL must not contain credentials");
  }
  if (!allowedOrigins.has(parsed.origin)) {
    throw new OutboundSecurityError(`Outbound request to disallowed host ${parsed.origin}`);
  }
  return parsed;
}
