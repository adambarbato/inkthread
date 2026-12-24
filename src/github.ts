import { randomUUID } from "node:crypto";
import {
  buildLoginUrl,
  buildSessionCookie,
  ghFetch,
  normalizeConfig,
  OutboundSecurityError,
  parseCookies,
  randomToken,
  SESSION_COOKIE_NAME,
  SessionStore,
  validateReturnTo,
  type GithubConfig,
  type NormalizedConfig,
  type SessionRecord,
} from "./github-auth.ts";
import {
  createConversationComment,
  createReviewComment,
  fetchAllThreads,
  fetchAuthenticatedUser,
  fetchConsistentPullRequestSnapshot,
  fetchPullRequestFiles,
  fetchPullRequestMeta,
  fetchRepoFileAtRef,
  findPostedCommentByUuid,
  GithubApiError,
  parseThreadId,
  replyToReviewComment,
  setThreadResolvedState,
} from "./github-client.ts";
import {
  extractReferencedRelativePaths,
  formatCommentBody,
  getAssetSpec,
  isMarkdownPath,
  isRangeInSingleHunk,
  isValidSha,
  normalizeRepoPath,
  parsePatchHunks,
  validateOwnerOrRepo,
  validatePrNumber,
  validateSvgSafety,
  validateTargetInput,
} from "./github-protocol.ts";
import type { Review } from "./types.ts";

export type { GithubConfig } from "./github-auth.ts";

const MAX_JSON_BODY_BYTES = 1024 * 1024; // 1 MiB
const MAX_DOC_BYTES = 5 * 1024 * 1024; // 5 MiB
const MAX_COMMENT_BODY_CHARS = 60_000;

function baseHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers(extra);
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return headers;
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = baseHeaders(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers });
}

function unauthorizedResponse(
  req: Request,
  config: NormalizedConfig,
  message: string,
  opts?: {
    clearCookie?: boolean;
    owner?: string | null;
    repo?: string | null;
    pr?: string | null;
    file?: string | null;
  },
): Response {
  const login = buildLoginUrl(req, config, {
    owner: opts?.owner,
    repo: opts?.repo,
    pr: opts?.pr,
    file: opts?.file,
  });
  const extra: Record<string, string> = {};
  if (opts?.clearCookie) {
    extra["Set-Cookie"] = buildSessionCookie("", config.isHttpsOrigin, 0);
  }
  return jsonResponse({ error: message, login }, 401, extra);
}

function validateWriteSecurity(req: Request, config: NormalizedConfig): Response | null {
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "POST" });
  }
  const origin = req.headers.get("origin");
  if (!origin || origin !== config.origin) {
    return jsonResponse({ error: "Invalid or missing Origin header" }, 403);
  }
  if (req.headers.get("x-review") !== "1") {
    return jsonResponse({ error: "Missing or invalid X-Review CSRF header" }, 403);
  }
  return null;
}

async function readJsonBody(
  req: Request,
): Promise<{ data?: Record<string, unknown>; errorResponse?: Response }> {
  const contentType = req.headers.get("content-type") ?? "";
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    return {
      errorResponse: jsonResponse(
        { error: "Content-Type must be application/json" },
        415,
      ),
    };
  }

  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BODY_BYTES) {
    return {
      errorResponse: jsonResponse({ error: "Request body too large" }, 413),
    };
  }

  let text: string;
  try {
    text = await req.text();
  } catch {
    return {
      errorResponse: jsonResponse({ error: "Failed to read request body" }, 400),
    };
  }
  if (Buffer.byteLength(text, "utf8") > MAX_JSON_BODY_BYTES) {
    return {
      errorResponse: jsonResponse({ error: "Request body too large" }, 413),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      errorResponse: jsonResponse({ error: "Invalid JSON body" }, 400),
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      errorResponse: jsonResponse({ error: "JSON body must be an object" }, 400),
    };
  }
  return { data: parsed as Record<string, unknown> };
}

function mapUpstreamError(
  err: unknown,
  req: Request,
  config: NormalizedConfig,
  sessions: SessionStore,
  sessionId: string | undefined,
  params?: { owner?: string | null; repo?: string | null; pr?: string | null; file?: string | null },
): Response {
  if (err instanceof OutboundSecurityError) {
    return jsonResponse({ error: err.message }, 502);
  }
  if (err instanceof GithubApiError) {
    if (err.status === 401) {
      sessions.deleteSession(sessionId);
      return unauthorizedResponse(req, config, "Session expired; sign in again", {
        clearCookie: true,
        ...params,
      });
    }
    if (err.isRateLimit || err.status === 429) {
      const extra: Record<string, string> = {};
      if (err.retryAfter) extra["Retry-After"] = err.retryAfter;
      return jsonResponse(
        { error: "GitHub API rate limit exceeded; retry later" },
        429,
        extra,
      );
    }
    if (err.status === 403) {
      return jsonResponse(
        { error: "Permission denied for this repository or action" },
        403,
      );
    }
    if (err.status === 404) {
      return jsonResponse(
        { error: err.message || "Repository, pull request, or file not found" },
        404,
      );
    }
    if (err.status === 400 || err.status === 413 || err.status === 422) {
      return jsonResponse({ error: err.message }, err.status);
    }
    return jsonResponse({ error: err.message || "Upstream GitHub error" }, 502);
  }
  return jsonResponse({ error: "Upstream GitHub request failed" }, 502);
}

async function exchangeOAuthCode(
  config: NormalizedConfig,
  code: string,
): Promise<{ accessToken: string; expiresIn?: number }> {
  const res = await ghFetch(config, config.tokenUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      redirect_uri: config.callbackUrl,
    }),
  });

  if (!res.ok) {
    throw new GithubApiError(res.status, "OAuth token exchange failed");
  }

  const contentType = res.headers.get("content-type") ?? "";
  let accessToken = "";
  let expiresIn: number | undefined;
  let oauthError = "";

  if (contentType.includes("application/json")) {
    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (data.error) {
      oauthError = data.error_description || data.error;
    } else if (typeof data.access_token === "string") {
      accessToken = data.access_token;
      if (typeof data.expires_in === "number") expiresIn = data.expires_in;
    }
  } else {
    const text = await res.text();
    const form = new URLSearchParams(text);
    const err = form.get("error");
    if (err) {
      oauthError = form.get("error_description") || err;
    } else {
      accessToken = form.get("access_token") ?? "";
      const exp = Number(form.get("expires_in"));
      if (Number.isFinite(exp) && exp > 0) expiresIn = exp;
    }
  }

  if (oauthError || !accessToken) {
    throw new GithubApiError(
      401,
      oauthError ? `OAuth authorization failed: ${oauthError}` : "OAuth response missing access token",
    );
  }

  return { accessToken, expiresIn };
}

export function githubHandler(config: GithubConfig): (req: Request) => Promise<Response | null> {
  const cfg = normalizeConfig(config);
  const sessions = new SessionStore();

  function requireSession(
    req: Request,
    params?: { owner?: string | null; repo?: string | null; pr?: string | null; file?: string | null },
  ): { session?: SessionRecord; sessionId?: string; errorResponse?: Response } {
    const cookies = parseCookies(req);
    const sessionId = cookies[SESSION_COOKIE_NAME];
    const session = sessions.getSession(sessionId);
    if (!session) {
      return {
        errorResponse: unauthorizedResponse(req, cfg, "Authentication required", {
          clearCookie: Boolean(sessionId),
          ...params,
        }),
      };
    }
    return { session, sessionId };
  }

  async function handleAuthLogin(req: Request, url: URL): Promise<Response> {
    if (req.method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
    }
    const returnTo = validateReturnTo(
      url.searchParams.get("returnTo") ?? url.searchParams.get("next"),
    );
    const cookies = parseCookies(req);
    const browserSessionId = cookies[SESSION_COOKIE_NAME] || randomToken(32);
    const state = sessions.createOAuthState(browserSessionId, returnTo);

    const authorize = new URL(cfg.authorizeUrl);
    authorize.searchParams.set("client_id", cfg.clientId);
    authorize.searchParams.set("redirect_uri", cfg.callbackUrl);
    authorize.searchParams.set("state", state);

    const headers = baseHeaders({
      Location: authorize.toString(),
      "Set-Cookie": buildSessionCookie(browserSessionId, cfg.isHttpsOrigin),
    });
    return new Response(null, { status: 302, headers });
  }

  async function handleAuthCallback(req: Request, url: URL): Promise<Response> {
    if (req.method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
    }
    const cookies = parseCookies(req);
    const browserSessionId = cookies[SESSION_COOKIE_NAME];
    const state = url.searchParams.get("state");
    const oauthError = url.searchParams.get("error");

    if (oauthError) {
      sessions.consumeOAuthState(state, browserSessionId);
      const desc = url.searchParams.get("error_description");
      return jsonResponse(
        { error: desc ? `Authorization denied: ${desc}` : `Authorization denied: ${oauthError}` },
        403,
      );
    }

    const code = url.searchParams.get("code");
    const pending = sessions.consumeOAuthState(state, browserSessionId);
    if (!pending) {
      return jsonResponse({ error: "Invalid or expired OAuth state" }, 403);
    }
    if (!code || !code.trim()) {
      return jsonResponse({ error: "Missing OAuth authorization code" }, 400);
    }

    try {
      const { accessToken, expiresIn } = await exchangeOAuthCode(cfg, code.trim());
      const user = await fetchAuthenticatedUser(cfg, accessToken);

      // Rotate session ID on login
      sessions.deleteSession(browserSessionId);
      const newSession = sessions.createSession(accessToken, user.login, user.id, expiresIn);
      const maxAge = Math.max(1, Math.floor((newSession.expiresAt - Date.now()) / 1000));

      const headers = baseHeaders({
        Location: pending.returnTo,
        "Set-Cookie": buildSessionCookie(newSession.id, cfg.isHttpsOrigin, maxAge),
      });
      return new Response(null, { status: 302, headers });
    } catch (err) {
      if (err instanceof OutboundSecurityError) {
        return jsonResponse({ error: err.message }, 502);
      }
      if (err instanceof GithubApiError) {
        return jsonResponse(
          { error: err.message },
          err.status === 401 || err.status === 403 ? err.status : 502,
        );
      }
      return jsonResponse({ error: "OAuth sign-in failed" }, 502);
    }
  }

  async function handleLogout(req: Request): Promise<Response> {
    const secErr = validateWriteSecurity(req, cfg);
    if (secErr) return secErr;
    const cookies = parseCookies(req);
    sessions.deleteSession(cookies[SESSION_COOKIE_NAME]);
    return jsonResponse({ ok: true }, 200, {
      "Set-Cookie": buildSessionCookie("", cfg.isHttpsOrigin, 0),
    });
  }

  async function handleGetReview(req: Request, url: URL): Promise<Response> {
    if (req.method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
    }
    const rawOwner = url.searchParams.get("owner");
    const rawRepo = url.searchParams.get("repo");
    const rawPr = url.searchParams.get("pr");
    const rawFile = url.searchParams.get("file");

    const auth = requireSession(req, {
      owner: rawOwner,
      repo: rawRepo,
      pr: rawPr,
      file: rawFile,
    });
    if (auth.errorResponse) return auth.errorResponse;
    const { session, sessionId } = auth;

    const owner = validateOwnerOrRepo(rawOwner, "owner");
    const repo = validateOwnerOrRepo(rawRepo, "repo");
    const pr = validatePrNumber(rawPr);
    if (!owner || !repo || pr === null) {
      return jsonResponse({ error: "Valid owner, repo, and pr query parameters are required" }, 400);
    }

    let requestedFile: string | null = null;
    if (rawFile !== null && rawFile !== "") {
      requestedFile = normalizeRepoPath(rawFile);
      if (!requestedFile) {
        return jsonResponse({ error: "Invalid file path" }, 400);
      }
    }

    try {
      const snapshot = await fetchConsistentPullRequestSnapshot(
        cfg,
        session!.token,
        owner,
        repo,
        pr,
      );

      const nonRemoved = snapshot.files.filter((f) => f.status !== "removed");
      const markdownFiles = nonRemoved
        .filter((f) => isMarkdownPath(f.filename))
        .map((f) => f.filename);

      const selectedPath =
        requestedFile ?? markdownFiles[0] ?? nonRemoved[0]?.filename ?? null;
      if (!selectedPath) {
        return jsonResponse({ error: "No reviewable files found in this pull request" }, 404);
      }

      const files =
        markdownFiles.length > 0
          ? [...markdownFiles]
          : nonRemoved.map((f) => f.filename);
      if (!files.includes(selectedPath)) {
        files.unshift(selectedPath);
      }

      const prFile = snapshot.files.find((f) => f.filename === selectedPath);

      const content = await fetchRepoFileAtRef(
        cfg,
        session!.token,
        snapshot.meta.headOwner,
        snapshot.meta.headRepo,
        selectedPath,
        snapshot.meta.headSha,
        MAX_DOC_BYTES,
      );

      const source = new TextDecoder("utf-8", { fatal: false }).decode(content.bytes);
      const canPost =
        !snapshot.meta.archived && (!snapshot.meta.locked || snapshot.meta.canWriteRepo);

      const allThreads = await fetchAllThreads({
        config: cfg,
        token: session!.token,
        owner,
        repo,
        pr,
        canPost,
        renamedFrom: prFile?.previousFilename,
        currentPath: selectedPath,
      });

      const referenced = extractReferencedRelativePaths(selectedPath, source);
      const threads = allThreads.filter((t) => {
        if (t.target.path === "" || t.target.path === selectedPath) return true;
        if (referenced.has(t.target.path)) return true;
        if (t.target.asset && referenced.has(t.target.asset)) return true;
        return false;
      });

      const review: Review = {
        mode: "github",
        path: selectedPath,
        files,
        revision: snapshot.meta.headSha,
        source,
        threads,
        user: session!.user,
        canPost,
        url: snapshot.meta.htmlUrl,
        ...(prFile?.patch !== undefined ? { patch: prFile.patch } : {}),
      };

      return jsonResponse(review, 200);
    } catch (err) {
      return mapUpstreamError(err, req, cfg, sessions, sessionId, {
        owner: rawOwner,
        repo: rawRepo,
        pr: rawPr,
        file: rawFile,
      });
    }
  }

  async function handleGetAsset(req: Request, url: URL): Promise<Response> {
    if (req.method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
    }
    const rawOwner = url.searchParams.get("owner");
    const rawRepo = url.searchParams.get("repo");
    const rawPr = url.searchParams.get("pr");
    const rawPath = url.searchParams.get("path");
    const rawRevision = url.searchParams.get("revision");

    const auth = requireSession(req, {
      owner: rawOwner,
      repo: rawRepo,
      pr: rawPr,
    });
    if (auth.errorResponse) return auth.errorResponse;
    const { session, sessionId } = auth;

    const owner = validateOwnerOrRepo(rawOwner, "owner");
    const repo = validateOwnerOrRepo(rawRepo, "repo");
    const assetPath = normalizeRepoPath(rawPath);
    if (!owner || !repo || !assetPath) {
      return jsonResponse(
        { error: "Valid owner, repo, and repository-relative path are required" },
        400,
      );
    }
    if (!isValidSha(rawRevision)) {
      return jsonResponse(
        { error: "revision must be a pinned 40-character commit SHA" },
        400,
      );
    }

    let pr: number | null = null;
    if (rawPr !== null && rawPr !== "") {
      pr = validatePrNumber(rawPr);
      if (pr === null) {
        return jsonResponse({ error: "Invalid pr parameter" }, 400);
      }
    }

    const assetSpec = getAssetSpec(assetPath);
    if (!assetSpec) {
      return jsonResponse({ error: "Unsupported asset file type" }, 415);
    }

    try {
      let targetOwner = owner;
      let targetRepo = repo;

      if (pr !== null) {
        const meta = await fetchPullRequestMeta(cfg, session!.token, owner, repo, pr);
        targetOwner = meta.headOwner;
        targetRepo = meta.headRepo;
      }

      const content = await fetchRepoFileAtRef(
        cfg,
        session!.token,
        targetOwner,
        targetRepo,
        assetPath,
        rawRevision,
        assetSpec.maxBytes,
      );

      if (assetSpec.mime === "image/svg+xml") {
        const check = validateSvgSafety(content.bytes);
        if (!check.ok) {
          return jsonResponse({ error: check.reason ?? "Blocked unsafe SVG asset" }, 422);
        }
      }

      const headers = baseHeaders({
        "Content-Type": assetSpec.mime,
        "Content-Security-Policy": "default-src 'none'; sandbox",
      });
      return new Response(new Uint8Array(content.bytes), { status: 200, headers });
    } catch (err) {
      return mapUpstreamError(err, req, cfg, sessions, sessionId, {
        owner: rawOwner,
        repo: rawRepo,
        pr: rawPr,
      });
    }
  }

  async function handlePostCreate(req: Request, url: URL): Promise<Response> {
    const secErr = validateWriteSecurity(req, cfg);
    if (secErr) return secErr;

    const rawOwner = url.searchParams.get("owner");
    const rawRepo = url.searchParams.get("repo");
    const rawPr = url.searchParams.get("pr");
    const rawFile = url.searchParams.get("file");

    const auth = requireSession(req, {
      owner: rawOwner,
      repo: rawRepo,
      pr: rawPr,
      file: rawFile,
    });
    if (auth.errorResponse) return auth.errorResponse;
    const { session, sessionId } = auth;

    const owner = validateOwnerOrRepo(rawOwner, "owner");
    const repo = validateOwnerOrRepo(rawRepo, "repo");
    const pr = validatePrNumber(rawPr);
    if (!owner || !repo || pr === null) {
      return jsonResponse({ error: "Valid owner, repo, and pr query parameters are required" }, 400);
    }

    const parsedBody = await readJsonBody(req);
    if (parsedBody.errorResponse) return parsedBody.errorResponse;
    const input = parsedBody.data!;

    const revision = input.revision;
    if (!isValidSha(revision as string)) {
      return jsonResponse({ error: "revision must be a 40-character commit SHA" }, 400);
    }

    if (
      typeof input.body !== "string" ||
      !input.body.trim() ||
      input.body.length > MAX_COMMENT_BODY_CHARS
    ) {
      return jsonResponse({ error: "body must be a non-empty string" }, 400);
    }

    const targetResult = validateTargetInput(input.target);
    if (!targetResult.target) {
      return jsonResponse({ error: targetResult.error ?? "Invalid target" }, 400);
    }
    const target = targetResult.target;

    const rawScope = input.scope;
    if (
      rawScope !== undefined &&
      rawScope !== "line" &&
      rawScope !== "file" &&
      rawScope !== "conversation"
    ) {
      return jsonResponse(
        { error: "scope must be 'line', 'file', or 'conversation'" },
        400,
      );
    }
    const requestedScope: "line" | "file" | "conversation" = rawScope ?? "line";

    let canFile = false;
    try {
      // Recheck head immediately before sending (protocol.md Section 3)
      const meta = await fetchPullRequestMeta(cfg, session!.token, owner, repo, pr);
      if (meta.headSha !== revision) {
        return jsonResponse(
          {
            error: "Pull request head has changed since this revision was loaded",
            revision: meta.headSha,
          },
          409,
        );
      }

      if (meta.archived || (meta.locked && !meta.canWriteRepo)) {
        return jsonResponse(
          { error: "Pull request is read-only or locked" },
          403,
        );
      }

      const prFiles = await fetchPullRequestFiles(cfg, session!.token, owner, repo, pr);
      const prFile = prFiles.find(
        (f) => f.filename === target.path && f.status !== "removed",
      );
      const hunks = prFile?.patch ? parsePatchHunks(prFile.patch) : [];
      const canLine =
        Boolean(prFile && prFile.patch) &&
        target.start >= 1 &&
        isRangeInSingleHunk(hunks, target.start, target.end);
      canFile = Boolean(prFile);

      if (requestedScope === "line" && !canLine) {
        const suggestedScope = canFile ? "file" : "conversation";
        return jsonResponse(
          {
            error: prFile
              ? prFile.patch
                ? "Selected lines are outside a single diff hunk"
                : "Diff patch is unavailable for this file; use a file-level comment"
              : "Target file is not changed in this pull request; use a conversation comment",
            scope: suggestedScope,
          },
          409,
        );
      }

      if (requestedScope === "file" && !canFile) {
        return jsonResponse(
          {
            error: "Target file is not changed in this pull request; use a conversation comment",
            scope: "conversation",
          },
          409,
        );
      }

      const uuid = randomUUID();
      const formattedBody = formatCommentBody({
        owner,
        repo,
        revision,
        target,
        body: input.body,
        scope: requestedScope,
        githubWebOrigin: cfg.githubWebOrigin,
        uuid,
      });

      try {
        if (requestedScope === "line") {
          const payload: Record<string, unknown> = {
            body: formattedBody,
            path: target.path,
            commit_id: revision,
            line: target.end,
            side: "RIGHT",
          };
          if (target.start < target.end) {
            payload.start_line = target.start;
            payload.start_side = "RIGHT";
          }
          await createReviewComment({
            config: cfg,
            token: session!.token,
            owner,
            repo,
            pr,
            payload,
          });
        } else if (requestedScope === "file") {
          await createReviewComment({
            config: cfg,
            token: session!.token,
            owner,
            repo,
            pr,
            payload: {
              body: formattedBody,
              path: target.path,
              commit_id: revision,
              subject_type: "file",
            },
          });
        } else {
          await createConversationComment({
            config: cfg,
            token: session!.token,
            owner,
            repo,
            pr,
            body: formattedBody,
          });
        }
        return jsonResponse({ ok: true }, 200);
      } catch (writeErr) {
        // On 422: refresh head and explain validation error before offering fallback scope
        if (writeErr instanceof GithubApiError && writeErr.status === 422) {
          try {
            const latest = await fetchPullRequestMeta(cfg, session!.token, owner, repo, pr);
            if (latest.headSha !== revision) {
              return jsonResponse(
                {
                  error: "Pull request head changed during submission",
                  revision: latest.headSha,
                },
                409,
              );
            }
          } catch {
            // Fall through to validation error response
          }
          if (requestedScope === "line") {
            return jsonResponse(
              {
                error: writeErr.message || "GitHub rejected inline placement",
                scope: canFile ? "file" : "conversation",
              },
              409,
            );
          }
          if (requestedScope === "file") {
            return jsonResponse(
              {
                error: writeErr.message || "File-level comments are not supported for this target",
                scope: "conversation",
              },
              409,
            );
          }
          return jsonResponse({ error: writeErr.message }, 422);
        }

        // On timeout / network failure: reconcile by client UUID before offering manual retry
        if (
          !(writeErr instanceof GithubApiError) &&
          !(writeErr instanceof OutboundSecurityError)
        ) {
          const alreadyPosted = await findPostedCommentByUuid({
            config: cfg,
            token: session!.token,
            owner,
            repo,
            pr,
            author: session!.user,
            uuid,
            scope: requestedScope,
          });
          if (alreadyPosted) {
            return jsonResponse({ ok: true }, 200);
          }
          return jsonResponse(
            {
              error:
                "Request timed out and the comment was not found on GitHub; safe to retry manually",
            },
            504,
          );
        }

        throw writeErr;
      }
    } catch (err) {
      return mapUpstreamError(err, req, cfg, sessions, sessionId, {
        owner: rawOwner,
        repo: rawRepo,
        pr: rawPr,
        file: rawFile,
      });
    }
  }

  async function handlePostReply(req: Request, url: URL): Promise<Response> {
    const secErr = validateWriteSecurity(req, cfg);
    if (secErr) return secErr;

    const rawOwner = url.searchParams.get("owner");
    const rawRepo = url.searchParams.get("repo");
    const rawPr = url.searchParams.get("pr");

    const auth = requireSession(req, {
      owner: rawOwner,
      repo: rawRepo,
      pr: rawPr,
    });
    if (auth.errorResponse) return auth.errorResponse;
    const { session, sessionId } = auth;

    const owner = validateOwnerOrRepo(rawOwner, "owner");
    const repo = validateOwnerOrRepo(rawRepo, "repo");
    const pr = validatePrNumber(rawPr);
    if (!owner || !repo || pr === null) {
      return jsonResponse({ error: "Valid owner, repo, and pr query parameters are required" }, 400);
    }

    const parsedBody = await readJsonBody(req);
    if (parsedBody.errorResponse) return parsedBody.errorResponse;
    const input = parsedBody.data!;

    if (typeof input.id !== "string" || !input.id) {
      return jsonResponse({ error: "id must be a non-empty string" }, 400);
    }
    if (
      typeof input.body !== "string" ||
      !input.body.trim() ||
      input.body.length > MAX_COMMENT_BODY_CHARS
    ) {
      return jsonResponse({ error: "body must be a non-empty string" }, 400);
    }

    const parsedId = parseThreadId(input.id);
    if (parsedId.kind === "conversation") {
      return jsonResponse(
        { error: "Conversation comments do not support native review-thread replies" },
        400,
      );
    }
    if ((parsedId.kind !== "thread" && parsedId.kind !== "rest") || !parsedId.restId) {
      return jsonResponse({ error: "Invalid review thread ID for reply" }, 400);
    }

    try {
      await replyToReviewComment({
        config: cfg,
        token: session!.token,
        owner,
        repo,
        pr,
        rootCommentId: parsedId.restId,
        body: input.body.trim(),
      });
      return jsonResponse({ ok: true }, 200);
    } catch (err) {
      if (!(err instanceof GithubApiError) && !(err instanceof OutboundSecurityError)) {
        return jsonResponse(
          { error: "Reply request timed out; refresh the thread before retrying" },
          504,
        );
      }
      return mapUpstreamError(err, req, cfg, sessions, sessionId, {
        owner: rawOwner,
        repo: rawRepo,
        pr: rawPr,
      });
    }
  }

  async function handlePostResolve(req: Request, url: URL): Promise<Response> {
    const secErr = validateWriteSecurity(req, cfg);
    if (secErr) return secErr;

    const rawOwner = url.searchParams.get("owner");
    const rawRepo = url.searchParams.get("repo");
    const rawPr = url.searchParams.get("pr");

    const auth = requireSession(req, {
      owner: rawOwner,
      repo: rawRepo,
      pr: rawPr,
    });
    if (auth.errorResponse) return auth.errorResponse;
    const { session, sessionId } = auth;

    const owner = validateOwnerOrRepo(rawOwner, "owner");
    const repo = validateOwnerOrRepo(rawRepo, "repo");
    const pr = validatePrNumber(rawPr);
    if (!owner || !repo || pr === null) {
      return jsonResponse({ error: "Valid owner, repo, and pr query parameters are required" }, 400);
    }

    const parsedBody = await readJsonBody(req);
    if (parsedBody.errorResponse) return parsedBody.errorResponse;
    const input = parsedBody.data!;

    if (typeof input.id !== "string" || !input.id) {
      return jsonResponse({ error: "id must be a non-empty string" }, 400);
    }
    if (typeof input.resolved !== "boolean") {
      return jsonResponse({ error: "resolved must be a boolean" }, 400);
    }

    const parsedId = parseThreadId(input.id);
    if (parsedId.kind === "conversation") {
      return jsonResponse(
        { error: "Conversation comments cannot be resolved as review threads" },
        400,
      );
    }
    if (parsedId.kind === "rest") {
      return jsonResponse(
        { error: "Thread resolution requires GraphQL support; resolve this thread on GitHub" },
        409,
      );
    }
    if ((parsedId.kind !== "thread" && parsedId.kind !== "graphql") || !parsedId.graphqlId) {
      return jsonResponse({ error: "Invalid review thread ID for resolve" }, 400);
    }

    try {
      await setThreadResolvedState({
        config: cfg,
        token: session!.token,
        graphqlThreadId: parsedId.graphqlId,
        resolved: input.resolved,
      });
      return jsonResponse({ ok: true }, 200);
    } catch (err) {
      return mapUpstreamError(err, req, cfg, sessions, sessionId, {
        owner: rawOwner,
        repo: rawRepo,
        pr: rawPr,
      });
    }
  }

  return async function handleRequest(req: Request): Promise<Response | null> {
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      return jsonResponse({ error: "Invalid request URL" }, 400);
    }

    const { pathname } = url;

    if (pathname.startsWith("/auth/") || pathname === "/auth") {
      if (pathname === "/auth/login") return handleAuthLogin(req, url);
      if (pathname === "/auth/callback") return handleAuthCallback(req, url);
      if (pathname === "/auth/logout") return handleLogout(req);
      return jsonResponse({ error: "Not found" }, 404);
    }

    if (pathname.startsWith("/api/") || pathname === "/api") {
      if (pathname === "/api/review") return handleGetReview(req, url);
      if (pathname === "/api/asset") return handleGetAsset(req, url);
      if (pathname === "/api/create") return handlePostCreate(req, url);
      if (pathname === "/api/reply") return handlePostReply(req, url);
      if (pathname === "/api/resolve") return handlePostResolve(req, url);
      if (pathname === "/api/logout") return handleLogout(req);
      if (pathname === "/api/save") {
        return jsonResponse(
          { error: "Local file editing is disabled in hosted GitHub mode" },
          403,
        );
      }
      return jsonResponse({ error: "Not found" }, 404);
    }

    // Frontend paths return null so the outer server can serve the SPA / static assets
    return null;
  };
}
