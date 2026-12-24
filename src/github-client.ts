import { ghFetch, type NormalizedConfig } from "./github-auth.ts";
import { encodeRepoPath, isValidSha, parseCommentBody } from "./github-protocol.ts";
import type { Thread } from "./types.ts";

export class GithubApiError extends Error {
  status: number;
  isRateLimit: boolean;
  retryAfter?: string;
  ghMessage?: string;

  constructor(
    status: number,
    message: string,
    opts?: { isRateLimit?: boolean; retryAfter?: string; ghMessage?: string },
  ) {
    super(message);
    this.name = "GithubApiError";
    this.status = status;
    this.isRateLimit = Boolean(opts?.isRateLimit);
    this.retryAfter = opts?.retryAfter;
    this.ghMessage = opts?.ghMessage;
  }
}

export interface PullRequestMeta {
  number: number;
  htmlUrl: string;
  headSha: string;
  baseSha: string;
  headOwner: string;
  headRepo: string;
  changedFiles: number;
  locked: boolean;
  archived: boolean;
  canWriteRepo: boolean;
}

export interface PullRequestFile {
  filename: string;
  previousFilename?: string;
  status: string;
  patch?: string;
}

export interface RepoFileContent {
  bytes: Uint8Array;
  sha: string;
  size: number;
}

const MAX_PAGES = 30;
const REVIEW_THREADS_FULL_QUERY = `
query ReviewThreads($owner: String!, $repo: String!, $pr: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      reviewThreads(first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          startLine
          originalStartLine
          diffSide
          viewerCanResolve
          viewerCanUnresolve
          viewerCanReply
          comments(first: 50) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              databaseId
              body
              url
              author { login }
            }
          }
        }
      }
    }
  }
}
`;

const REVIEW_THREADS_MINIMAL_QUERY = `
query ReviewThreadsMinimal($owner: String!, $repo: String!, $pr: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      reviewThreads(first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          path
          line
          originalLine
          comments(first: 50) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              databaseId
              body
              url
              author { login }
            }
          }
        }
      }
    }
  }
}
`;

const THREAD_COMMENTS_QUERY = `
query ThreadComments($threadId: ID!, $after: String!) {
  node(id: $threadId) {
    ... on PullRequestReviewThread {
      comments(first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          databaseId
          body
          url
          author { login }
        }
      }
    }
  }
}
`;

const RESOLVE_THREAD_MUTATION = `
mutation ResolveThread($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) {
    thread { id isResolved }
  }
}
`;

const UNRESOLVE_THREAD_MUTATION = `
mutation UnresolveThread($threadId: ID!) {
  unresolveReviewThread(input: { threadId: $threadId }) {
    thread { id isResolved }
  }
}
`;

export function encodeThreadId(restRootId: number | null, graphqlId: string | null): string {
  if (restRootId !== null && graphqlId) {
    return `t:${restRootId}:${graphqlId}`;
  }
  if (graphqlId) {
    return `g:${graphqlId}`;
  }
  if (restRootId !== null) {
    return `r:${restRootId}`;
  }
  return "u:0";
}

export function encodeConversationId(issueCommentId: number): string {
  return `c:${issueCommentId}`;
}

export function parseThreadId(id: string): {
  kind: "thread" | "graphql" | "rest" | "conversation" | "invalid";
  restId?: number;
  graphqlId?: string;
} {
  if (typeof id !== "string" || !id) return { kind: "invalid" };
  if (id.startsWith("t:")) {
    const rest = id.slice(2);
    const sep = rest.indexOf(":");
    if (sep <= 0) return { kind: "invalid" };
    const restPart = rest.slice(0, sep);
    const gqlPart = rest.slice(sep + 1);
    if (!/^[1-9][0-9]*$/.test(restPart) || !gqlPart) return { kind: "invalid" };
    return { kind: "thread", restId: Number(restPart), graphqlId: gqlPart };
  }
  if (id.startsWith("g:")) {
    const gqlPart = id.slice(2);
    if (!gqlPart) return { kind: "invalid" };
    return { kind: "graphql", graphqlId: gqlPart };
  }
  if (id.startsWith("r:")) {
    const restPart = id.slice(2);
    if (!/^[1-9][0-9]*$/.test(restPart)) return { kind: "invalid" };
    return { kind: "rest", restId: Number(restPart) };
  }
  if (id.startsWith("c:")) {
    const restPart = id.slice(2);
    if (!/^[1-9][0-9]*$/.test(restPart)) return { kind: "invalid" };
    return { kind: "conversation", restId: Number(restPart) };
  }
  return { kind: "invalid" };
}

async function readErrorDetails(res: Response): Promise<{ message: string; isRateLimit: boolean }> {
  const retryAfter = res.headers.get("retry-after");
  const remaining = res.headers.get("x-ratelimit-remaining");
  let bodyMsg = "";
  try {
    const text = await res.text();
    if (text) {
      try {
        const parsed = JSON.parse(text) as { message?: string; errors?: Array<{ message?: string }> };
        if (typeof parsed.message === "string") {
          bodyMsg = parsed.message;
        }
        if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
          const extra = parsed.errors
            .map((e) => (typeof e?.message === "string" ? e.message : ""))
            .filter(Boolean)
            .join("; ");
          if (extra) bodyMsg = bodyMsg ? `${bodyMsg}: ${extra}` : extra;
        }
      } catch {
        bodyMsg = text.slice(0, 300);
      }
    }
  } catch {
    // Ignore body read failures
  }
  const isRateLimit =
    res.status === 429 ||
    (res.status === 403 &&
      (remaining === "0" || Boolean(retryAfter) || /rate limit/i.test(bodyMsg)));
  return {
    message: bodyMsg || `GitHub API error (${res.status})`,
    isRateLimit,
  };
}

async function restRequest<T>(
  config: NormalizedConfig,
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<{ data: T; headers: Headers }> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/vnd.github+json");
  }
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await ghFetch(config, `${config.restBase}${path}`, {
    ...init,
    headers,
  });

  if (!res.ok) {
    const { message, isRateLimit } = await readErrorDetails(res);
    throw new GithubApiError(res.status, message, {
      isRateLimit,
      retryAfter: res.headers.get("retry-after") ?? undefined,
      ghMessage: message,
    });
  }

  const data = (await res.json()) as T;
  return { data, headers: res.headers };
}

async function graphqlRequest<T>(
  config: NormalizedConfig,
  token: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<{ data?: T; errors?: Array<{ message: string; type?: string }> }> {
  const res = await ghFetch(config, config.graphqlUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    const { message, isRateLimit } = await readErrorDetails(res);
    throw new GithubApiError(res.status, message, {
      isRateLimit,
      retryAfter: res.headers.get("retry-after") ?? undefined,
      ghMessage: message,
    });
  }

  return (await res.json()) as { data?: T; errors?: Array<{ message: string; type?: string }> };
}

export async function fetchAuthenticatedUser(
  config: NormalizedConfig,
  token: string,
): Promise<{ login: string; id?: number }> {
  const { data } = await restRequest<{ login?: string; id?: number }>(config, token, "/user");
  if (!data || typeof data.login !== "string" || !data.login.trim()) {
    throw new GithubApiError(502, "GitHub /user response missing login");
  }
  return { login: data.login, id: typeof data.id === "number" ? data.id : undefined };
}

export async function fetchPullRequestMeta(
  config: NormalizedConfig,
  token: string,
  owner: string,
  repo: string,
  pr: number,
): Promise<PullRequestMeta> {
  interface RawPR {
    number: number;
    html_url?: string;
    locked?: boolean;
    changed_files?: number;
    head?: {
      sha?: string;
      repo?: {
        name?: string;
        html_url?: string;
        owner?: { login?: string };
      } | null;
    };
    base?: {
      sha?: string;
      repo?: {
        archived?: boolean;
        permissions?: { push?: boolean; maintain?: boolean; admin?: boolean };
      };
    };
  }

  const { data } = await restRequest<RawPR>(
    config,
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pr}`,
  );

  const headSha = data.head?.sha;
  const baseSha = data.base?.sha ?? "";
  if (!isValidSha(headSha)) {
    throw new GithubApiError(502, "Pull request response missing valid head SHA");
  }
  if (!data.head?.repo || !data.head.repo.owner?.login || !data.head.repo.name) {
    throw new GithubApiError(
      404,
      "Pull request head repository is unavailable or inaccessible",
    );
  }

  // Enforce same-instance check for fork head repository
  if (data.head.repo.html_url) {
    let headUrl: URL;
    try {
      headUrl = new URL(data.head.repo.html_url);
    } catch {
      throw new GithubApiError(502, "Pull request head repository URL is invalid");
    }
    if (headUrl.origin !== config.githubWebOrigin) {
      throw new GithubApiError(
        403,
        "Pull request head repository is on a different host than the configured GitHub instance",
      );
    }
  }

  let htmlUrl = `${config.githubWebOrigin}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pull/${pr}`;
  if (data.html_url) {
    try {
      const parsed = new URL(data.html_url);
      if (parsed.origin === config.githubWebOrigin) {
        htmlUrl = parsed.toString();
      }
    } catch {
      // Keep constructed URL
    }
  }

  const perms = data.base?.repo?.permissions;
  const canWriteRepo = Boolean(perms?.push || perms?.maintain || perms?.admin);

  return {
    number: pr,
    htmlUrl,
    headSha,
    baseSha,
    headOwner: data.head.repo.owner.login,
    headRepo: data.head.repo.name,
    changedFiles: typeof data.changed_files === "number" ? data.changed_files : 0,
    locked: Boolean(data.locked),
    archived: Boolean(data.base?.repo?.archived),
    canWriteRepo,
  };
}

export async function fetchPullRequestFiles(
  config: NormalizedConfig,
  token: string,
  owner: string,
  repo: string,
  pr: number,
): Promise<PullRequestFile[]> {
  interface RawFile {
    filename: string;
    previous_filename?: string;
    status: string;
    patch?: string;
  }

  const all: PullRequestFile[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { data, headers } = await restRequest<RawFile[]>(
      config,
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pr}/files?per_page=100&page=${page}`,
    );
    if (!Array.isArray(data)) break;
    for (const item of data) {
      if (typeof item?.filename === "string") {
        all.push({
          filename: item.filename,
          previousFilename:
            typeof item.previous_filename === "string" ? item.previous_filename : undefined,
          status: typeof item.status === "string" ? item.status : "modified",
          patch: typeof item.patch === "string" ? item.patch : undefined,
        });
      }
    }
    const link = headers.get("link") ?? "";
    const hasNext = /rel="next"/.test(link);
    if (data.length < 100 && !hasNext) break;
    if (data.length === 0) break;
  }
  return all;
}

export async function fetchConsistentPullRequestSnapshot(
  config: NormalizedConfig,
  token: string,
  owner: string,
  repo: string,
  pr: number,
): Promise<{ meta: PullRequestMeta; files: PullRequestFile[]; incompleteFiles: boolean }> {
  let meta = await fetchPullRequestMeta(config, token, owner, repo, pr);
  let files = await fetchPullRequestFiles(config, token, owner, repo, pr);

  // Recheck head after pagination; refresh once if head moved (protocol.md Section 2)
  const recheck = await fetchPullRequestMeta(config, token, owner, repo, pr);
  if (recheck.headSha !== meta.headSha) {
    meta = recheck;
    files = await fetchPullRequestFiles(config, token, owner, repo, pr);
  }

  const incompleteFiles = meta.changedFiles > 0 && files.length < meta.changedFiles;
  return { meta, files, incompleteFiles };
}

export async function fetchRepoFileAtRef(
  config: NormalizedConfig,
  token: string,
  owner: string,
  repo: string,
  normalizedPath: string,
  refSha: string,
  maxBytes: number,
): Promise<RepoFileContent> {
  interface RawContent {
    type?: string;
    encoding?: string;
    content?: string;
    size?: number;
    sha?: string;
  }

  const { data } = await restRequest<RawContent | RawContent[]>(
    config,
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(normalizedPath)}?ref=${encodeURIComponent(refSha)}`,
  );

  if (Array.isArray(data) || !data || data.type !== "file") {
    throw new GithubApiError(400, "Requested path is not a regular file (directories and symlinks are rejected)");
  }

  if (typeof data.size === "number" && data.size > maxBytes) {
    throw new GithubApiError(413, `File exceeds maximum allowed size (${maxBytes} bytes)`);
  }

  let bytes: Uint8Array;
  if (typeof data.content === "string" && data.encoding === "base64") {
    const cleaned = data.content.replace(/\s+/g, "");
    bytes = new Uint8Array(Buffer.from(cleaned, "base64"));
  } else if (data.sha && (data.size ?? 0) > 0) {
    // Fallback to Git Blobs API for files larger than GitHub's 1 MiB Contents inline limit
    const res = await ghFetch(
      config,
      `${config.restBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(data.sha)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.raw+json",
        },
      },
    );
    if (!res.ok) {
      const { message, isRateLimit } = await readErrorDetails(res);
      throw new GithubApiError(res.status, message, {
        isRateLimit,
        retryAfter: res.headers.get("retry-after") ?? undefined,
      });
    }
    const contentLen = Number(res.headers.get("content-length") ?? "0");
    if (contentLen > maxBytes) {
      throw new GithubApiError(413, `File exceeds maximum allowed size (${maxBytes} bytes)`);
    }
    bytes = new Uint8Array(await res.arrayBuffer());
  } else if (data.size === 0) {
    bytes = new Uint8Array(0);
  } else {
    throw new GithubApiError(502, "Unsupported file content encoding from GitHub");
  }

  if (bytes.byteLength > maxBytes) {
    throw new GithubApiError(413, `File exceeds maximum allowed size (${maxBytes} bytes)`);
  }

  return {
    bytes,
    sha: data.sha ?? "",
    size: bytes.byteLength,
  };
}

interface RawGqlComment {
  id?: string;
  databaseId?: number | null;
  body?: string;
  url?: string;
  author?: { login?: string } | null;
}

interface RawGqlThreadNode {
  id: string;
  isResolved?: boolean;
  isOutdated?: boolean;
  path?: string | null;
  line?: number | null;
  originalLine?: number | null;
  startLine?: number | null;
  originalStartLine?: number | null;
  diffSide?: string | null;
  viewerCanResolve?: boolean;
  viewerCanUnresolve?: boolean;
  viewerCanReply?: boolean;
  comments?: {
    pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
    nodes?: Array<RawGqlComment | null>;
  };
}

export async function fetchAllThreads(params: {
  config: NormalizedConfig;
  token: string;
  owner: string;
  repo: string;
  pr: number;
  canPost: boolean;
  renamedFrom?: string;
  currentPath: string;
}): Promise<Thread[]> {
  const { config, token, owner, repo, pr, canPost, renamedFrom, currentPath } = params;
  const repoFullName = `${owner}/${repo}`;

  let reviewThreads: Thread[];
  try {
    reviewThreads = await fetchReviewThreadsGraphQL({
      config,
      token,
      owner,
      repo,
      pr,
      repoFullName,
      canPost,
      renamedFrom,
      currentPath,
    });
  } catch (err) {
    // Re-throw auth/rate-limit errors immediately; fall back to REST on GraphQL incompatibility
    if (err instanceof GithubApiError && (err.status === 401 || err.isRateLimit)) {
      throw err;
    }
    reviewThreads = await fetchReviewThreadsRestFallback({
      config,
      token,
      owner,
      repo,
      pr,
      repoFullName,
      canPost,
      renamedFrom,
      currentPath,
    });
  }

  let conversationThreads: Thread[] = [];
  try {
    conversationThreads = await fetchConversationThreads({
      config,
      token,
      owner,
      repo,
      pr,
      repoFullName,
    });
  } catch (err) {
    if (err instanceof GithubApiError && (err.status === 401 || err.isRateLimit)) {
      throw err;
    }
    // Degrade gracefully if Issues API is restricted on an appliance
    if (!(err instanceof GithubApiError && (err.status === 403 || err.status === 404 || err.status === 410))) {
      throw err;
    }
  }

  return [...reviewThreads, ...conversationThreads];
}

async function fetchReviewThreadsGraphQL(params: {
  config: NormalizedConfig;
  token: string;
  owner: string;
  repo: string;
  pr: number;
  repoFullName: string;
  canPost: boolean;
  renamedFrom?: string;
  currentPath: string;
}): Promise<Thread[]> {
  const { config, token, owner, repo, pr, repoFullName, canPost, renamedFrom, currentPath } = params;
  let useMinimal = false;
  let after: string | null = null;
  const collected: RawGqlThreadNode[] = [];

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = useMinimal ? REVIEW_THREADS_MINIMAL_QUERY : REVIEW_THREADS_FULL_QUERY;
    type ReviewData = {
      repository?: {
        pullRequest?: {
          reviewThreads?: {
            pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
            nodes?: Array<RawGqlThreadNode | null>;
          };
        };
      };
    };
    const result: Awaited<ReturnType<typeof graphqlRequest<ReviewData>>> = await graphqlRequest<ReviewData>(config, token, query, { owner, repo, pr, after });

    if (result.errors && result.errors.length > 0 && !result.data?.repository?.pullRequest) {
      const msg = result.errors.map((e) => e.message).join("; ");
      if (!useMinimal && /field .+ doesn't exist|cannot query field/i.test(msg)) {
        // Retry from page 0 with minimal GHES-compatible field set
        useMinimal = true;
        after = null;
        collected.length = 0;
        page = -1;
        continue;
      }
      throw new GithubApiError(502, `GraphQL reviewThreads error: ${msg}`);
    }

    const conn: {pageInfo?: {hasNextPage?: boolean; endCursor?: string|null}; nodes?: Array<RawGqlThreadNode|null>} | undefined = result.data?.repository?.pullRequest?.reviewThreads;
    if (!conn) {
      throw new GithubApiError(502, "GraphQL reviewThreads missing from response");
    }

    for (const node of conn.nodes ?? []) {
      if (node && node.id) collected.push(node);
    }

    if (conn.pageInfo?.hasNextPage && conn.pageInfo.endCursor) {
      after = conn.pageInfo.endCursor;
    } else {
      break;
    }
  }

  const threads: Thread[] = [];
  for (const node of collected) {
    const comments: RawGqlComment[] = (node.comments?.nodes ?? []).filter(
      (c): c is RawGqlComment => Boolean(c),
    );

    // Paginate nested comments if thread has more than first page
    let commentAfter = node.comments?.pageInfo?.hasNextPage
      ? node.comments?.pageInfo?.endCursor ?? null
      : null;
    for (let cPage = 0; commentAfter && cPage < MAX_PAGES; cPage += 1) {
      const more = await graphqlRequest<{
        node?: {
          comments?: {
            pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
            nodes?: Array<RawGqlComment | null>;
          };
        };
      }>(config, token, THREAD_COMMENTS_QUERY, { threadId: node.id, after: commentAfter });

      const moreConn = more.data?.node?.comments;
      for (const c of moreConn?.nodes ?? []) {
        if (c) comments.push(c);
      }
      commentAfter =
        moreConn?.pageInfo?.hasNextPage && moreConn.pageInfo.endCursor
          ? moreConn.pageInfo.endCursor
          : null;
    }

    if (comments.length === 0) continue;
    const root = comments[0]!;
    const restRootId = typeof root.databaseId === "number" ? root.databaseId : null;
    const effectivePath =
      renamedFrom && node.path === renamedFrom ? currentPath : node.path ?? "";

    const nativeEnd = node.line ?? node.originalLine ?? null;
    const nativeStart = node.startLine ?? node.originalStartLine ?? nativeEnd;

    const parsed = parseCommentBody({
      rawBody: root.body ?? "",
      repoFullName,
      nativePath: effectivePath,
      nativeStartLine: nativeStart,
      nativeEndLine: nativeEnd,
    });

    const isResolved = Boolean(node.isResolved);
    const canResolve =
      typeof node.viewerCanResolve === "boolean" || typeof node.viewerCanUnresolve === "boolean"
        ? isResolved
          ? Boolean(node.viewerCanUnresolve)
          : Boolean(node.viewerCanResolve)
        : undefined;
    const canReply =
      restRootId !== null
        ? typeof node.viewerCanReply === "boolean"
          ? node.viewerCanReply
          : canPost
        : false;

    const replies = comments.slice(1).map((c) => ({
      author: c.author?.login ?? "ghost",
      body: c.body ?? "",
    }));

    threads.push({
      id: encodeThreadId(restRootId, node.id),
      target: parsed.target,
      body: parsed.body,
      author: root.author?.login ?? "ghost",
      resolved: isResolved,
      outdated: typeof node.isOutdated === "boolean" ? node.isOutdated : undefined,
      url: root.url,
      replies,
      canResolve,
      canReply,
    });
  }

  return threads;
}

async function fetchReviewThreadsRestFallback(params: {
  config: NormalizedConfig;
  token: string;
  owner: string;
  repo: string;
  pr: number;
  repoFullName: string;
  canPost: boolean;
  renamedFrom?: string;
  currentPath: string;
}): Promise<Thread[]> {
  interface RawRestComment {
    id: number;
    in_reply_to_id?: number;
    path?: string;
    line?: number | null;
    original_line?: number | null;
    start_line?: number | null;
    original_start_line?: number | null;
    body?: string;
    html_url?: string;
    user?: { login?: string } | null;
  }

  const { config, token, owner, repo, pr, repoFullName, canPost, renamedFrom, currentPath } = params;
  const all: RawRestComment[] = [];

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { data, headers } = await restRequest<RawRestComment[]>(
      config,
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pr}/comments?per_page=100&page=${page}`,
    );
    if (!Array.isArray(data) || data.length === 0) break;
    all.push(...data);
    const hasNext = /rel="next"/.test(headers.get("link") ?? "");
    if (data.length < 100 && !hasNext) break;
  }

  const roots = new Map<number, RawRestComment>();
  const repliesByRoot = new Map<number, RawRestComment[]>();
  for (const c of all) {
    if (c.in_reply_to_id) {
      const list = repliesByRoot.get(c.in_reply_to_id) ?? [];
      list.push(c);
      repliesByRoot.set(c.in_reply_to_id, list);
    } else {
      roots.set(c.id, c);
    }
  }

  const threads: Thread[] = [];
  for (const [rootId, root] of roots) {
    const effectivePath =
      renamedFrom && root.path === renamedFrom ? currentPath : root.path ?? "";
    const nativeEnd = root.line ?? root.original_line ?? null;
    const nativeStart = root.start_line ?? root.original_start_line ?? nativeEnd;
    const parsed = parseCommentBody({
      rawBody: root.body ?? "",
      repoFullName,
      nativePath: effectivePath,
      nativeStartLine: nativeStart,
      nativeEndLine: nativeEnd,
    });

    const replies = (repliesByRoot.get(rootId) ?? []).map((r) => ({
      author: r.user?.login ?? "ghost",
      body: r.body ?? "",
    }));

    threads.push({
      id: encodeThreadId(rootId, null),
      target: parsed.target,
      body: parsed.body,
      author: root.user?.login ?? "ghost",
      // Per enterprise.md: never count unknown threads as resolved
      resolved: false,
      outdated: root.line === null && typeof root.original_line === "number" ? true : undefined,
      url: root.html_url,
      replies,
      canResolve: false,
      canReply: canPost,
    });
  }
  return threads;
}

async function fetchConversationThreads(params: {
  config: NormalizedConfig;
  token: string;
  owner: string;
  repo: string;
  pr: number;
  repoFullName: string;
}): Promise<Thread[]> {
  interface RawIssueComment {
    id: number;
    body?: string;
    html_url?: string;
    user?: { login?: string } | null;
  }

  const { config, token, owner, repo, pr, repoFullName } = params;
  const all: RawIssueComment[] = [];

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { data, headers } = await restRequest<RawIssueComment[]>(
      config,
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${pr}/comments?per_page=100&page=${page}`,
    );
    if (!Array.isArray(data) || data.length === 0) break;
    all.push(...data);
    const hasNext = /rel="next"/.test(headers.get("link") ?? "");
    if (data.length < 100 && !hasNext) break;
  }

  return all.map((c) => {
    const parsed = parseCommentBody({
      rawBody: c.body ?? "",
      repoFullName,
      nativePath: "",
      nativeStartLine: 0,
      nativeEndLine: 0,
    });
    return {
      id: encodeConversationId(c.id),
      target: parsed.target,
      body: parsed.body,
      author: c.user?.login ?? "ghost",
      resolved: false,
      url: c.html_url,
      replies: [],
      canResolve: false,
      canReply: false,
    };
  });
}

export async function createReviewComment(params: {
  config: NormalizedConfig;
  token: string;
  owner: string;
  repo: string;
  pr: number;
  payload: Record<string, unknown>;
}): Promise<{ id: number; commit_id?: string; line?: number | null }> {
  const { config, token, owner, repo, pr, payload } = params;
  const { data } = await restRequest<{ id: number; commit_id?: string; line?: number | null }>(
    config,
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pr}/comments`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return data;
}

export async function createConversationComment(params: {
  config: NormalizedConfig;
  token: string;
  owner: string;
  repo: string;
  pr: number;
  body: string;
}): Promise<{ id: number }> {
  const { config, token, owner, repo, pr, body } = params;
  const { data } = await restRequest<{ id: number }>(
    config,
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${pr}/comments`,
    {
      method: "POST",
      body: JSON.stringify({ body }),
    },
  );
  return data;
}

export async function replyToReviewComment(params: {
  config: NormalizedConfig;
  token: string;
  owner: string;
  repo: string;
  pr: number;
  rootCommentId: number;
  body: string;
}): Promise<{ id: number }> {
  const { config, token, owner, repo, pr, rootCommentId, body } = params;
  const { data } = await restRequest<{ id: number }>(
    config,
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pr}/comments/${rootCommentId}/replies`,
    {
      method: "POST",
      body: JSON.stringify({ body }),
    },
  );
  return data;
}

export async function setThreadResolvedState(params: {
  config: NormalizedConfig;
  token: string;
  graphqlThreadId: string;
  resolved: boolean;
}): Promise<boolean> {
  const { config, token, graphqlThreadId, resolved } = params;
  const mutation = resolved ? RESOLVE_THREAD_MUTATION : UNRESOLVE_THREAD_MUTATION;
  const result = await graphqlRequest<{
    resolveReviewThread?: { thread?: { id: string; isResolved: boolean } };
    unresolveReviewThread?: { thread?: { id: string; isResolved: boolean } };
  }>(config, token, mutation, { threadId: graphqlThreadId });

  if (result.errors && result.errors.length > 0) {
    const first = result.errors[0]!;
    const msg = result.errors.map((e) => e.message).join("; ");
    if (first.type === "FORBIDDEN" || /forbidden|not authorized|permission/i.test(msg)) {
      throw new GithubApiError(403, msg);
    }
    if (first.type === "NOT_FOUND" || /not found|could not resolve to a node/i.test(msg)) {
      throw new GithubApiError(404, msg);
    }
    throw new GithubApiError(422, msg);
  }

  const thread = resolved
    ? result.data?.resolveReviewThread?.thread
    : result.data?.unresolveReviewThread?.thread;
  if (!thread) {
    throw new GithubApiError(502, "GraphQL resolve mutation returned no thread");
  }
  return Boolean(thread.isResolved);
}

export async function findPostedCommentByUuid(params: {
  config: NormalizedConfig;
  token: string;
  owner: string;
  repo: string;
  pr: number;
  author: string;
  uuid: string;
  scope: "line" | "file" | "conversation";
}): Promise<boolean> {
  const { config, token, owner, repo, pr, author, uuid, scope } = params;
  const endpoint =
    scope === "conversation"
      ? `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${pr}/comments?per_page=100`
      : `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pr}/comments?per_page=100`;

  try {
    const { data } = await restRequest<
      Array<{ body?: string; user?: { login?: string } | null }>
    >(config, token, endpoint);
    if (!Array.isArray(data)) return false;
    for (const c of data) {
      if ((c.user?.login ?? "").toLowerCase() !== author.toLowerCase()) continue;
      if (typeof c.body === "string" && c.body.includes("proposal-review:v1:")) {
        // Decode anchor UUID safely
        const m = /<!--\s*proposal-review:v1:([A-Za-z0-9+/=]+)\s*-->/.exec(c.body);
        if (!m) continue;
        try {
          const parsed = JSON.parse(Buffer.from(m[1]!, "base64").toString("utf8")) as {
            id?: string;
          };
          if (parsed?.id === uuid) return true;
        } catch {
          // Ignore malformed markers
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}
