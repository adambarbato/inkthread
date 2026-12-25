import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { githubHandler } from "../src/github.ts";
import { formatCommentBody } from "../src/github-protocol.ts";
import type { Review } from "../src/types.ts";

const ORIGIN = "https://review.example.corp";
const GHES = "https://ghes.example.corp";
const CLIENT_ID = "Iv1.testclientid";
const CLIENT_SECRET = "super-secret-client-credential";
const SHA_1 = "1111111111111111111111111111111111111111";
const SHA_2 = "2222222222222222222222222222222222222222";
const BASE_SHA = "0000000000000000000000000000000000000000";

const RETRIES_MD = readFileSync(join(import.meta.dir, "..", "examples", "retries.md"), "utf8");
const RETRY_SVG = readFileSync(join(import.meta.dir, "..", "examples", "retry.svg"), "utf8");

const RETRIES_PATCH = [
  "@@ -3,5 +3,5 @@ ## Decision",
  " ## Decision",
  " ",
  "-Retry once **after 60 seconds** without a heartbeat. Give the replacement worker a new lease. Only the holder of the current lease may publish a result.",
  "+Retry once **after 30 seconds** without a heartbeat. Give the replacement worker a new lease. Only the holder of the current lease may publish a result.",
  " ",
  " ## Retry path",
].join("\n");

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

type MockFetchHandler = (
  url: string,
  init?: RequestInit,
) => Promise<Response> | Response;

function installMockFetch(fn: MockFetchHandler) {
  const calls: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : undefined;
    calls.push({ url, method, headers, body });
    return await fn(url, init);
  }) as typeof fetch;
  return calls;
}

function jsonRes(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function extractCookieValue(res: Response, name = "inkthread_session"): string | null {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) return null;
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(setCookie);
  return m ? m[1]! : null;
}

async function signIn(
  handler: (req: Request) => Promise<Response | null>,
  opts: {
    user: string;
    token: string;
    returnTo?: string;
    githubOrigin?: string;
    restBase?: string;
  },
): Promise<string> {
  const ghOrigin = opts.githubOrigin ?? GHES;
  const restBase = opts.restBase ?? `${ghOrigin}/api/v3`;
  const returnTo = opts.returnTo ?? "/engineering/jobs/pull/42?file=examples/retries.md";

  const loginRes = (await handler(
    new Request(`${ORIGIN}/auth/login?returnTo=${encodeURIComponent(returnTo)}`),
  ))!;
  expect(loginRes.status).toBe(302);
  const preCookie = extractCookieValue(loginRes)!;
  expect(preCookie).toBeTruthy();

  const authLocation = new URL(loginRes.headers.get("location")!);
  expect(authLocation.origin).toBe(ghOrigin);
  expect(authLocation.pathname).toBe("/login/oauth/authorize");
  const state = authLocation.searchParams.get("state")!;
  expect(state).toBeTruthy();

  const prevFetch = globalThis.fetch;
  installMockFetch((url, init) => {
    if (url === `${ghOrigin}/login/oauth/access_token`) {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, string>;
      expect(payload.client_id).toBe(CLIENT_ID);
      expect(payload.client_secret).toBe(CLIENT_SECRET);
      expect(payload.code).toBe("good-code");
      expect(payload.redirect_uri).toBe(`${ORIGIN}/auth/callback`);
      return jsonRes({ access_token: opts.token, token_type: "bearer", expires_in: 28800 });
    }
    if (url === `${restBase}/user`) {
      const auth = new Headers(init?.headers).get("authorization");
      expect(auth).toBe(`Bearer ${opts.token}`);
      return jsonRes({ login: opts.user, id: 101 });
    }
    return jsonRes({ message: "unexpected url: " + url }, 500);
  });

  const cbRes = (await handler(
    new Request(
      `${ORIGIN}/auth/callback?code=good-code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: `inkthread_session=${preCookie}` } },
    ),
  ))!;
  globalThis.fetch = prevFetch;

  expect(cbRes.status).toBe(302);
  expect(cbRes.headers.get("location")).toBe(returnTo);
  const rotatedCookie = extractCookieValue(cbRes)!;
  expect(rotatedCookie).toBeTruthy();
  expect(rotatedCookie).not.toBe(preCookie);
  return rotatedCookie;
}

describe("githubHandler configuration and routing", () => {
  test("validates config strictly (HTTPS github origin, no credentials or path)", () => {
    expect(() =>
      githubHandler({
        origin: ORIGIN,
        github: "http://ghes.example.corp",
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
      }),
    ).toThrow();
    expect(() =>
      githubHandler({
        origin: ORIGIN,
        github: "https://user:pass@ghes.example.corp",
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
      }),
    ).toThrow();
    expect(() =>
      githubHandler({
        origin: ORIGIN,
        github: "https://ghes.example.corp/api/v3",
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
      }),
    ).toThrow();
    expect(() =>
      githubHandler({
        origin: ORIGIN,
        github: GHES,
        clientId: "",
        clientSecret: CLIENT_SECRET,
      }),
    ).toThrow();
  });

  test("returns null for frontend paths and 404/403 for unknown or local-only API routes", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });

    expect(await handler(new Request(`${ORIGIN}/`))).toBeNull();
    expect(await handler(new Request(`${ORIGIN}/index.html`))).toBeNull();
    expect(await handler(new Request(`${ORIGIN}/assets/app.js`))).toBeNull();
    expect(
      await handler(new Request(`${ORIGIN}/engineering/jobs/pull/42?file=examples/retries.md`)),
    ).toBeNull();

    const unknownApi = (await handler(new Request(`${ORIGIN}/api/nonexistent`)))!;
    expect(unknownApi.status).toBe(404);

    const unknownAuth = (await handler(new Request(`${ORIGIN}/auth/nonexistent`)))!;
    expect(unknownAuth.status).toBe(404);

    const saveRes = (await handler(
      new Request(`${ORIGIN}/api/save`, {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          "X-Review": "1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ revision: SHA_1, source: "x" }),
      }),
    ))!;
    expect(saveRes.status).toBe(403);
  });
});

describe("OAuth, session rotation, logout, and isolation", () => {
  test("401 includes login URL with returnTo, sets Secure HttpOnly SameSite=Lax cookie, prevents replay/CSRF", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });

    const unauth = (await handler(
      new Request(
        `${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=42&file=examples/retries.md`,
      ),
    ))!;
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("private, no-store");
    const unauthJson = (await unauth.json()) as { error: string; login: string };
    expect(unauthJson.login).toBe(
      `/auth/login?returnTo=${encodeURIComponent("/engineering/jobs/pull/42?file=examples/retries.md")}`,
    );

    // Open redirect in returnTo is sanitized to /
    const openRedirect = (await handler(
      new Request(`${ORIGIN}/auth/login?returnTo=${encodeURIComponent("https://evil.example/steal")}`),
    ))!;
    expect(openRedirect.status).toBe(302);
    const setCookie = openRedirect.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("Path=/");

    const preCookie = extractCookieValue(openRedirect)!;
    const state = new URL(openRedirect.headers.get("location")!).searchParams.get("state")!;

    // Mismatched browser session cookie must fail BEFORE touching GitHub token endpoint
    const calls = installMockFetch(() => {
      throw new Error("Should not call GitHub when OAuth state/session mismatches");
    });
    const badSessionCb = (await handler(
      new Request(`${ORIGIN}/auth/callback?code=abc&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: "inkthread_session=wrong-browser-cookie" },
      }),
    ))!;
    expect(badSessionCb.status).toBe(403);
    expect(calls).toHaveLength(0);

    // Replaying the same state even with the original cookie fails (strictly one-time)
    const replayCb = (await handler(
      new Request(`${ORIGIN}/auth/callback?code=abc&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: `inkthread_session=${preCookie}` },
      }),
    ))!;
    expect(replayCb.status).toBe(403);
    expect(calls).toHaveLength(0);

    // User denying consent on GHES
    const deniedCb = (await handler(
      new Request(`${ORIGIN}/auth/callback?error=access_denied&error_description=User+denied`),
    ))!;
    expect(deniedCb.status).toBe(403);
  });

  test("isolates two accounts and destroys session on logout or upstream 401", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });

    const aliceCookie = await signIn(handler, { user: "alice", token: "tok_alice" });
    const bobCookie = await signIn(handler, { user: "bob", token: "tok_bob" });

    // Verify each request sends its own account token
    const seenTokens: string[] = [];
    installMockFetch((url, init) => {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      seenTokens.push(auth);
      if (auth === "Bearer tok_bob") {
        return jsonRes({ message: "Bad credentials" }, 401);
      }
      if (url.endsWith("/pulls/42")) {
        return jsonRes({
          number: 42,
          html_url: `${GHES}/engineering/jobs/pull/42`,
          changed_files: 1,
          head: { sha: SHA_1, repo: { name: "jobs", owner: { login: "engineering" }, html_url: `${GHES}/engineering/jobs` } },
          base: { sha: BASE_SHA, repo: { archived: false } },
        });
      }
      if (url.includes("/pulls/42/files")) {
        return jsonRes([{ filename: "examples/retries.md", status: "modified", patch: RETRIES_PATCH }]);
      }
      if (url.includes("/contents/examples/retries.md")) {
        return jsonRes({
          type: "file",
          encoding: "base64",
          content: Buffer.from(RETRIES_MD, "utf8").toString("base64"),
          size: Buffer.byteLength(RETRIES_MD),
          sha: "blobsha",
        });
      }
      if (url.endsWith("/api/graphql")) {
        return jsonRes({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] } } } } });
      }
      if (url.includes("/issues/42/comments")) {
        return jsonRes([]);
      }
      return jsonRes({ message: "not found" }, 404);
    });

    const aliceRes = (await handler(
      new Request(`${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=42`, {
        headers: { Cookie: `inkthread_session=${aliceCookie}` },
      }),
    ))!;
    expect(aliceRes.status).toBe(200);
    const aliceReview = (await aliceRes.json()) as Review;
    expect(aliceReview.user).toBe("alice");

    // Bob's upstream 401 clears Bob's session and offers sign-in, without affecting Alice
    const bobRes = (await handler(
      new Request(`${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=42`, {
        headers: { Cookie: `inkthread_session=${bobCookie}` },
      }),
    ))!;
    expect(bobRes.status).toBe(401);
    expect(bobRes.headers.get("set-cookie")).toContain("Max-Age=0");
    const bobJson = (await bobRes.json()) as { login: string };
    expect(bobJson.login).toContain("/auth/login");

    // GET logout rejected (CSRF), POST logout without X-Review rejected, valid POST logout succeeds
    expect((await handler(new Request(`${ORIGIN}/auth/logout`)))!.status).toBe(405);
    expect(
      (await handler(
        new Request(`${ORIGIN}/auth/logout`, {
          method: "POST",
          headers: { Origin: ORIGIN, Cookie: `inkthread_session=${aliceCookie}` },
        }),
      ))!.status,
    ).toBe(403);

    const logoutRes = (await handler(
      new Request(`${ORIGIN}/auth/logout`, {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          "X-Review": "1",
          Cookie: `inkthread_session=${aliceCookie}`,
        },
      }),
    ))!;
    expect(logoutRes.status).toBe(200);
    expect(await logoutRes.json()).toEqual({ ok: true });
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");

    // Alice's cookie is now invalid
    const afterLogout = (await handler(
      new Request(`${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=42`, {
        headers: { Cookie: `inkthread_session=${aliceCookie}` },
      }),
    ))!;
    expect(afterLogout.status).toBe(401);
    expect(seenTokens.some((t) => t === "Bearer tok_alice")).toBe(true);
    expect(seenTokens.some((t) => t === "Bearer tok_bob")).toBe(true);
  });

  test("blocks cross-origin outbound redirects from GitHub", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });
    const cookie = await signIn(handler, { user: "alice", token: "tok_alice" });

    installMockFetch(() =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://evil.example/steal-token" },
      }),
    );

    const res = (await handler(
      new Request(`${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=42`, {
        headers: { Cookie: `inkthread_session=${cookie}` },
      }),
    ))!;
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("cross-origin redirect");
    expect(body.error).not.toContain("tok_alice");
    expect(body.error).not.toContain(CLIENT_SECRET);
  });
});

describe("PR snapshot reads, pagination, GHES fallbacks, and github.com support", () => {
  test("supports github.com API/GraphQL endpoints and reads fork head repo", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: "https://github.com",
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });
    const cookie = await signIn(handler, {
      user: "octocat",
      token: "ghu_octo",
      githubOrigin: "https://github.com",
      restBase: "https://api.github.com",
    });

    const calls = installMockFetch((url) => {
      if (url === "https://api.github.com/repos/upstream/docs/pulls/7") {
        return jsonRes({
          number: 7,
          html_url: "https://github.com/upstream/docs/pull/7",
          changed_files: 1,
          head: {
            sha: SHA_1,
            repo: {
              name: "docs-fork",
              owner: { login: "contributor" },
              html_url: "https://github.com/contributor/docs-fork",
            },
          },
          base: { sha: BASE_SHA, repo: { archived: false } },
        });
      }
      if (url.startsWith("https://api.github.com/repos/upstream/docs/pulls/7/files")) {
        return jsonRes([
          { filename: "examples/retries.md", status: "modified", patch: RETRIES_PATCH },
        ]);
      }
      if (
        url ===
        `https://api.github.com/repos/contributor/docs-fork/contents/examples/retries.md?ref=${SHA_1}`
      ) {
        return jsonRes({
          type: "file",
          encoding: "base64",
          content: Buffer.from(RETRIES_MD, "utf8").toString("base64"),
          size: Buffer.byteLength(RETRIES_MD),
          sha: "blob1",
        });
      }
      if (url === "https://api.github.com/graphql") {
        return jsonRes({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
              },
            },
          },
        });
      }
      if (url.startsWith("https://api.github.com/repos/upstream/docs/issues/7/comments")) {
        return jsonRes([]);
      }
      return jsonRes({ message: `unexpected ${url}` }, 404);
    });

    const res = (await handler(
      new Request(`${ORIGIN}/api/review?owner=upstream&repo=docs&pr=7`, {
        headers: { Cookie: `inkthread_session=${cookie}` },
      }),
    ))!;
    expect(res.status).toBe(200);
    const review = (await res.json()) as Review;
    expect(review.mode).toBe("github");
    expect(review.path).toBe("examples/retries.md");
    expect(review.revision).toBe(SHA_1);
    expect(review.source).toBe(RETRIES_MD);
    expect(review.url).toBe("https://github.com/upstream/docs/pull/7");
    expect(calls.some((c) => c.url.includes("/repos/contributor/docs-fork/contents/"))).toBe(true);
  });

  test("refreshes snapshot if PR head moves during file pagination, and paginates nested GraphQL threads/comments", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });
    const cookie = await signIn(handler, { user: "alice", token: "tok_alice" });

    let prFetchCount = 0;
    const anchoredBody = formatCommentBody({
      owner: "engineering",
      repo: "jobs",
      revision: SHA_2,
      target: {
        path: "examples/retries.md",
        start: 5,
        end: 5,
        quote: "after 30 seconds",
      },
      body: "What stops the first worker?",
      scope: "line",
      githubWebOrigin: GHES,
      uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });

    installMockFetch((url, init) => {
      if (url === `${GHES}/api/v3/repos/engineering/jobs/pulls/42`) {
        prFetchCount += 1;
        // First read sees SHA_1; recheck after pagination sees SHA_2!
        const sha = prFetchCount === 1 ? SHA_1 : SHA_2;
        return jsonRes({
          number: 42,
          html_url: `${GHES}/engineering/jobs/pull/42`,
          changed_files: 2,
          head: {
            sha,
            repo: { name: "jobs", owner: { login: "engineering" }, html_url: `${GHES}/engineering/jobs` },
          },
          base: { sha: BASE_SHA, repo: { archived: false } },
        });
      }
      if (url.includes("/pulls/42/files?per_page=100&page=1")) {
        return jsonRes(
          [{ filename: "examples/retries.md", status: "modified", patch: RETRIES_PATCH }],
          200,
          { Link: `<${GHES}/api/v3/repos/engineering/jobs/pulls/42/files?per_page=100&page=2>; rel="next"` },
        );
      }
      if (url.includes("/pulls/42/files?per_page=100&page=2")) {
        return jsonRes([{ filename: "examples/retry.svg", status: "modified" }]);
      }
      if (url === `${GHES}/api/v3/repos/engineering/jobs/contents/examples/retries.md?ref=${SHA_2}`) {
        return jsonRes({
          type: "file",
          encoding: "base64",
          content: Buffer.from(RETRIES_MD, "utf8").toString("base64"),
          size: Buffer.byteLength(RETRIES_MD),
          sha: "blob-new",
        });
      }
      if (url === `${GHES}/api/graphql`) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          query: string;
          variables: Record<string, unknown>;
        };
        if (body.query.includes("ThreadComments")) {
          expect(body.variables.threadId).toBe("PRRT_1");
          expect(body.variables.after).toBe("c_cursor_1");
          return jsonRes({
            data: {
              node: {
                comments: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    { id: "PRRC_3", databaseId: 103, body: "Page 2 reply", url: `${GHES}/c/3`, author: { login: "carol" } },
                  ],
                },
              },
            },
          });
        }
        if (body.variables.after === null) {
          return jsonRes({
            data: {
              repository: {
                pullRequest: {
                  reviewThreads: {
                    pageInfo: { hasNextPage: true, endCursor: "t_cursor_1" },
                    nodes: [
                      {
                        id: "PRRT_1",
                        isResolved: false,
                        isOutdated: false,
                        path: "examples/retries.md",
                        line: 5,
                        originalLine: 5,
                        viewerCanResolve: true,
                        viewerCanUnresolve: true,
                        viewerCanReply: true,
                        comments: {
                          pageInfo: { hasNextPage: true, endCursor: "c_cursor_1" },
                          nodes: [
                            { id: "PRRC_1", databaseId: 101, body: anchoredBody, url: `${GHES}/c/1`, author: { login: "alice" } },
                            { id: "PRRC_2", databaseId: 102, body: "First reply", url: `${GHES}/c/2`, author: { login: "bob" } },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            },
          });
        }
        // Page 2 of reviewThreads: includes an unrelated code file thread (filtered out) and a referenced asset thread (kept)
        return jsonRes({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: "PRRT_2",
                      isResolved: true,
                      isOutdated: false,
                      path: "examples/retry.svg",
                      line: null,
                      originalLine: null,
                      viewerCanResolve: false,
                      viewerCanUnresolve: true,
                      viewerCanReply: true,
                      comments: {
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [
                          { id: "PRRC_4", databaseId: 201, body: "SVG arrow looks clear", url: `${GHES}/c/4`, author: { login: "bob" } },
                        ],
                      },
                    },
                    {
                      id: "PRRT_3",
                      isResolved: false,
                      path: "src/unrelated.ts",
                      line: 10,
                      comments: {
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [
                          { id: "PRRC_5", databaseId: 301, body: "Rename variable", url: `${GHES}/c/5`, author: { login: "bob" } },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        });
      }
      if (url.includes("/issues/42/comments")) {
        return jsonRes([
          { id: 901, body: "General PR discussion note", html_url: `${GHES}/issue/901`, user: { login: "dave" } },
        ]);
      }
      return jsonRes({ message: "unexpected " + url }, 404);
    });

    const res = (await handler(
      new Request(`${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=42`, {
        headers: { Cookie: `inkthread_session=${cookie}` },
      }),
    ))!;
    expect(res.status).toBe(200);
    const review = (await res.json()) as Review;
    // Automatically refreshed to SHA_2 after detecting drift during pagination
    expect(review.revision).toBe(SHA_2);
    expect(prFetchCount).toBe(2);
    expect(review.files).toEqual(["examples/retries.md"]);
    // Kept: retries.md thread (with both pages of replies), referenced retry.svg thread, general conversation comment; excluded src/unrelated.ts
    expect(review.threads).toHaveLength(3);
    expect(review.threads[0]!.id).toBe("t:101:PRRT_1");
    expect(review.threads[0]!.body).toBe("What stops the first worker?");
    expect(review.threads[0]!.target.quote).toBe("after 30 seconds");
    expect(review.threads[0]!.replies).toEqual([
      { author: "bob", body: "First reply" },
      { author: "carol", body: "Page 2 reply" },
    ]);
    expect(review.threads[1]!.target.path).toBe("examples/retry.svg");
    expect(review.threads[1]!.resolved).toBe(true);
    expect(review.threads[2]!.id).toBe("c:901");
    expect(review.threads[2]!.target.path).toBe("");
    expect(review.threads[2]!.canResolve).toBe(false);
  });

  test("degrades gracefully on older GHES: missing GraphQL fields -> minimal query, or GraphQL failure -> REST grouping", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });
    const cookie = await signIn(handler, { user: "alice", token: "tok_alice" });

    // Case 1: Missing optional GraphQL field falls back to minimal GraphQL query
    let gqlCalls = 0;
    installMockFetch((url, init) => {
      if (url.endsWith("/pulls/42")) {
        return jsonRes({
          number: 42,
          html_url: `${GHES}/engineering/jobs/pull/42`,
          changed_files: 1,
          head: { sha: SHA_1, repo: { name: "jobs", owner: { login: "engineering" }, html_url: `${GHES}/engineering/jobs` } },
          base: { sha: BASE_SHA, repo: { archived: false } },
        });
      }
      if (url.includes("/pulls/42/files")) {
        return jsonRes([{ filename: "examples/retries.md", status: "modified", patch: RETRIES_PATCH }]);
      }
      if (url.includes("/contents/examples/retries.md")) {
        return jsonRes({
          type: "file",
          encoding: "base64",
          content: Buffer.from(RETRIES_MD, "utf8").toString("base64"),
          size: Buffer.byteLength(RETRIES_MD),
          sha: "b1",
        });
      }
      if (url.endsWith("/api/graphql")) {
        gqlCalls += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { query: string };
        if (body.query.includes("viewerCanReply")) {
          return jsonRes({
            errors: [{ message: "Field 'viewerCanReply' doesn't exist on type 'PullRequestReviewThread'" }],
          });
        }
        return jsonRes({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      id: "PRRT_MIN",
                      isResolved: false,
                      path: "examples/retries.md",
                      line: 5,
                      comments: {
                        pageInfo: { hasNextPage: false },
                        nodes: [
                          { id: "C1", databaseId: 501, body: "Minimal query thread", url: `${GHES}/c/501`, author: { login: "bob" } },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        });
      }
      if (url.includes("/issues/42/comments")) return jsonRes([]);
      return jsonRes({}, 404);
    });

    const minRes = (await handler(
      new Request(`${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=42`, {
        headers: { Cookie: `inkthread_session=${cookie}` },
      }),
    ))!;
    expect(minRes.status).toBe(200);
    expect(gqlCalls).toBe(2);
    const minReview = (await minRes.json()) as Review;
    expect(minReview.threads[0]!.id).toBe("t:501:PRRT_MIN");

    // Case 2: Total GraphQL failure falls back to REST grouping with resolved=false, canResolve=false
    installMockFetch((url) => {
      if (url.endsWith("/pulls/42")) {
        return jsonRes({
          number: 42,
          html_url: `${GHES}/engineering/jobs/pull/42`,
          changed_files: 1,
          head: { sha: SHA_1, repo: { name: "jobs", owner: { login: "engineering" }, html_url: `${GHES}/engineering/jobs` } },
          base: { sha: BASE_SHA, repo: { archived: false } },
        });
      }
      if (url.includes("/pulls/42/files")) {
        return jsonRes([{ filename: "examples/retries.md", status: "modified", patch: RETRIES_PATCH }]);
      }
      if (url.includes("/contents/examples/retries.md")) {
        return jsonRes({
          type: "file",
          encoding: "base64",
          content: Buffer.from(RETRIES_MD, "utf8").toString("base64"),
          size: Buffer.byteLength(RETRIES_MD),
          sha: "b1",
        });
      }
      if (url.endsWith("/api/graphql")) {
        return jsonRes({ message: "GraphQL disabled" }, 500);
      }
      if (url.includes("/pulls/42/comments")) {
        return jsonRes([
          { id: 700, path: "examples/retries.md", line: 5, body: "REST root", html_url: `${GHES}/r/700`, user: { login: "bob" } },
          { id: 701, in_reply_to_id: 700, path: "examples/retries.md", line: 5, body: "REST reply", html_url: `${GHES}/r/701`, user: { login: "alice" } },
        ]);
      }
      if (url.includes("/issues/42/comments")) return jsonRes([]);
      return jsonRes({}, 404);
    });

    const restRes = (await handler(
      new Request(`${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=42`, {
        headers: { Cookie: `inkthread_session=${cookie}` },
      }),
    ))!;
    expect(restRes.status).toBe(200);
    const restReview = (await restRes.json()) as Review;
    expect(restReview.threads).toHaveLength(1);
    expect(restReview.threads[0]!.id).toBe("r:700");
    expect(restReview.threads[0]!.resolved).toBe(false);
    expect(restReview.threads[0]!.canResolve).toBe(false);
    expect(restReview.threads[0]!.canReply).toBe(true);
    expect(restReview.threads[0]!.replies).toEqual([{ author: "alice", body: "REST reply" }]);
  });
});

describe("Assets (/api/asset)", () => {
  test("serves pinned SVG safely with sandbox CSP, rejects non-SHA, traversal, symlinks, and scripted SVGs", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });
    const cookie = await signIn(handler, { user: "alice", token: "tok_alice" });

    installMockFetch((url) => {
      if (url === `${GHES}/api/v3/repos/engineering/jobs/pulls/42`) {
        return jsonRes({
          number: 42,
          html_url: `${GHES}/engineering/jobs/pull/42`,
          changed_files: 1,
          head: { sha: SHA_2, repo: { name: "jobs-fork", owner: { login: "alice" }, html_url: `${GHES}/alice/jobs-fork` } },
          base: { sha: BASE_SHA, repo: { archived: false } },
        });
      }
      if (url === `${GHES}/api/v3/repos/alice/jobs-fork/contents/examples/retry.svg?ref=${SHA_1}`) {
        return jsonRes({
          type: "file",
          encoding: "base64",
          content: Buffer.from(RETRY_SVG, "utf8").toString("base64"),
          size: Buffer.byteLength(RETRY_SVG),
          sha: "svgsha",
        });
      }
      if (url === `${GHES}/api/v3/repos/alice/jobs-fork/contents/examples/evil.svg?ref=${SHA_1}`) {
        const evil = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
        return jsonRes({
          type: "file",
          encoding: "base64",
          content: Buffer.from(evil, "utf8").toString("base64"),
          size: Buffer.byteLength(evil),
          sha: "evilsha",
        });
      }
      if (url === `${GHES}/api/v3/repos/alice/jobs-fork/contents/examples/link.png?ref=${SHA_1}`) {
        return jsonRes({ type: "symlink", target: "/etc/passwd", size: 11, sha: "symsha" });
      }
      return jsonRes({ message: "not found" }, 404);
    });

    // Valid SVG pinned at old revision SHA_1 (even though PR head is now SHA_2)
    const okRes = (await handler(
      new Request(
        `${ORIGIN}/api/asset?owner=engineering&repo=jobs&pr=42&path=examples/retry.svg&revision=${SHA_1}`,
        { headers: { Cookie: `inkthread_session=${cookie}` } },
      ),
    ))!;
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toBe("image/svg+xml");
    expect(okRes.headers.get("cache-control")).toBe("private, no-store");
    expect(okRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(okRes.headers.get("content-security-policy")).toContain("sandbox");
    expect(await okRes.text()).toBe(RETRY_SVG);

    // Non-SHA ref rejected (prevents silently reading default branch)
    const branchRes = (await handler(
      new Request(
        `${ORIGIN}/api/asset?owner=engineering&repo=jobs&pr=42&path=examples/retry.svg&revision=main`,
        { headers: { Cookie: `inkthread_session=${cookie}` } },
      ),
    ))!;
    expect(branchRes.status).toBe(400);

    // Traversal rejected
    const travRes = (await handler(
      new Request(
        `${ORIGIN}/api/asset?owner=engineering&repo=jobs&pr=42&path=../secret.svg&revision=${SHA_1}`,
        { headers: { Cookie: `inkthread_session=${cookie}` } },
      ),
    ))!;
    expect(travRes.status).toBe(400);

    // Disallowed extension rejected
    const htmlRes = (await handler(
      new Request(
        `${ORIGIN}/api/asset?owner=engineering&repo=jobs&pr=42&path=examples/page.html&revision=${SHA_1}`,
        { headers: { Cookie: `inkthread_session=${cookie}` } },
      ),
    ))!;
    expect(htmlRes.status).toBe(415);

    // Scripted SVG rejected
    const evilSvgRes = (await handler(
      new Request(
        `${ORIGIN}/api/asset?owner=engineering&repo=jobs&pr=42&path=examples/evil.svg&revision=${SHA_1}`,
        { headers: { Cookie: `inkthread_session=${cookie}` } },
      ),
    ))!;
    expect(evilSvgRes.status).toBe(422);

    // Symlink rejected
    const symRes = (await handler(
      new Request(
        `${ORIGIN}/api/asset?owner=engineering&repo=jobs&pr=42&path=examples/link.png&revision=${SHA_1}`,
        { headers: { Cookie: `inkthread_session=${cookie}` } },
      ),
    ))!;
    expect(symRes.status).toBe(400);
  });

  test("falls back to Git Blobs API for large assets (>1MB inline limit) and enforces size caps", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });
    const cookie = await signIn(handler, { user: "alice", token: "tok_alice" });

    const fakeVideo = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    installMockFetch((url) => {
      if (url === `${GHES}/api/v3/repos/engineering/jobs/contents/media/demo.mp4?ref=${SHA_1}`) {
        return jsonRes({
          type: "file",
          encoding: "none",
          content: "",
          size: 2_000_000,
          sha: "blobvideo123",
        });
      }
      if (url === `${GHES}/api/v3/repos/engineering/jobs/git/blobs/blobvideo123`) {
        return new Response(fakeVideo, {
          status: 200,
          headers: { "Content-Type": "application/octet-stream" },
        });
      }
      if (url === `${GHES}/api/v3/repos/engineering/jobs/contents/media/huge.png?ref=${SHA_1}`) {
        return jsonRes({
          type: "file",
          encoding: "none",
          content: "",
          size: 25 * 1024 * 1024, // > 10 MiB image cap
          sha: "blobhuge",
        });
      }
      return jsonRes({ message: "not found" }, 404);
    });

    const videoRes = (await handler(
      new Request(
        `${ORIGIN}/api/asset?owner=engineering&repo=jobs&path=media/demo.mp4&revision=${SHA_1}`,
        { headers: { Cookie: `inkthread_session=${cookie}` } },
      ),
    ))!;
    expect(videoRes.status).toBe(200);
    expect(videoRes.headers.get("content-type")).toBe("video/mp4");
    expect(new Uint8Array(await videoRes.arrayBuffer())).toEqual(fakeVideo);

    const hugeRes = (await handler(
      new Request(
        `${ORIGIN}/api/asset?owner=engineering&repo=jobs&path=media/huge.png&revision=${SHA_1}`,
        { headers: { Cookie: `inkthread_session=${cookie}` } },
      ),
    ))!;
    expect(hugeRes.status).toBe(413);
  });
});

describe("Renamed files, asset-only PRs, and locked/archived repos", () => {
  test("maps renamed file threads, opens unchanged entry doc in asset-only PR, and marks locked PR read-only", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });
    const cookie = await signIn(handler, { user: "alice", token: "tok_alice" });

    installMockFetch((url) => {
      if (url === `${GHES}/api/v3/repos/engineering/jobs/pulls/50`) {
        return jsonRes({
          number: 50,
          html_url: `${GHES}/engineering/jobs/pull/50`,
          changed_files: 1,
          locked: true,
          head: { sha: SHA_1, repo: { name: "jobs", owner: { login: "engineering" }, html_url: `${GHES}/engineering/jobs` } },
          base: { sha: BASE_SHA, repo: { archived: false, permissions: { pull: true, push: false } } },
        });
      }
      if (url.includes("/pulls/50/files")) {
        return jsonRes([
          {
            filename: "docs/retries-v2.md",
            previous_filename: "examples/retries.md",
            status: "renamed",
            patch: RETRIES_PATCH,
          },
        ]);
      }
      if (url === `${GHES}/api/v3/repos/engineering/jobs/contents/docs/retries-v2.md?ref=${SHA_1}`) {
        return jsonRes({
          type: "file",
          encoding: "base64",
          content: Buffer.from(RETRIES_MD, "utf8").toString("base64"),
          size: Buffer.byteLength(RETRIES_MD),
          sha: "b2",
        });
      }
      if (url === `${GHES}/api/v3/repos/engineering/jobs/contents/docs/unchanged.md?ref=${SHA_1}`) {
        const content = "# Unchanged entry doc\r\n\r\nPreserves CRLF.\r\n";
        return jsonRes({
          type: "file",
          encoding: "base64",
          content: Buffer.from(content, "utf8").toString("base64"),
          size: Buffer.byteLength(content),
          sha: "b3",
        });
      }
      if (url === `${GHES}/api/graphql`) {
        return jsonRes({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      id: "PRRT_REN",
                      isResolved: false,
                      isOutdated: true,
                      path: "examples/retries.md",
                      line: null,
                      originalLine: 5,
                      comments: {
                        pageInfo: { hasNextPage: false },
                        nodes: [
                          { id: "C1", databaseId: 801, body: "Thread from old filename", url: `${GHES}/c/801`, author: { login: "bob" } },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        });
      }
      if (url.includes("/issues/50/comments")) return jsonRes([]);
      return jsonRes({ message: "not found" }, 404);
    });

    const renRes = (await handler(
      new Request(`${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=50`, {
        headers: { Cookie: `inkthread_session=${cookie}` },
      }),
    ))!;
    expect(renRes.status).toBe(200);
    const renReview = (await renRes.json()) as Review;
    expect(renReview.path).toBe("docs/retries-v2.md");
    expect(renReview.canPost).toBe(false);
    expect(renReview.threads).toHaveLength(1);
    expect(renReview.threads[0]!.target.path).toBe("docs/retries-v2.md");
    expect(renReview.threads[0]!.outdated).toBe(true);

    // Explicit file param can open an unchanged doc and preserves CRLF
    const unchangedRes = (await handler(
      new Request(`${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=50&file=docs/unchanged.md`, {
        headers: { Cookie: `inkthread_session=${cookie}` },
      }),
    ))!;
    expect(unchangedRes.status).toBe(200);
    const unchangedReview = (await unchangedRes.json()) as Review;
    expect(unchangedReview.path).toBe("docs/unchanged.md");
    expect(unchangedReview.patch).toBeUndefined();
    expect(unchangedReview.source).toBe("# Unchanged entry doc\r\n\r\nPreserves CRLF.\r\n");
    expect(unchangedReview.files).toEqual(["docs/unchanged.md", "docs/retries-v2.md"]);
  });
});

describe("Native thread writes, placement validation, timeout reconciliation, reply, and resolve", () => {
  test("enforces CSRF/Origin, validates hunks & scopes, handles stale head, 422 fallback, and timeout reconciliation", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });
    const cookie = await signIn(handler, { user: "alice", token: "tok_alice" });

    // CSRF / method checks
    expect(
      (await handler(
        new Request(`${ORIGIN}/api/create?owner=engineering&repo=jobs&pr=42`, {
          method: "GET",
          headers: { Cookie: `inkthread_session=${cookie}` },
        }),
      ))!.status,
    ).toBe(405);
    expect(
      (await handler(
        new Request(`${ORIGIN}/api/create?owner=engineering&repo=jobs&pr=42`, {
          method: "POST",
          headers: {
            Origin: "https://evil.example",
            "X-Review": "1",
            "Content-Type": "application/json",
            Cookie: `inkthread_session=${cookie}`,
          },
          body: "{}",
        }),
      ))!.status,
    ).toBe(403);
    expect(
      (await handler(
        new Request(`${ORIGIN}/api/create?owner=engineering&repo=jobs&pr=42`, {
          method: "POST",
          headers: {
            Origin: ORIGIN,
            "Content-Type": "application/json",
            Cookie: `inkthread_session=${cookie}`,
          },
          body: "{}",
        }),
      ))!.status,
    ).toBe(403);

    let postedPayloads: Array<{ url: string; payload: Record<string, unknown> }> = [];
    let currentHead = SHA_1;
    let simulate422OnFile = false;
    let simulateTimeout = false;
    let timeoutCommentActuallyLanded = false;
    let lastPostedBody = "";

    installMockFetch((url, init) => {
      if (url === `${GHES}/api/v3/repos/engineering/jobs/pulls/42`) {
        return jsonRes({
          number: 42,
          html_url: `${GHES}/engineering/jobs/pull/42`,
          changed_files: 2,
          head: { sha: currentHead, repo: { name: "jobs", owner: { login: "engineering" }, html_url: `${GHES}/engineering/jobs` } },
          base: { sha: BASE_SHA, repo: { archived: false } },
        });
      }
      if (url.includes("/pulls/42/files")) {
        return jsonRes([
          { filename: "examples/retries.md", status: "modified", patch: RETRIES_PATCH },
          { filename: "examples/retry.svg", status: "modified" }, // changed file without patch
        ]);
      }
      if (url.endsWith("/pulls/42/comments") && init?.method === "POST") {
        const payload = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        lastPostedBody = String(payload.body ?? "");
        if (simulateTimeout) {
          throw new Error("network timeout");
        }
        if (simulate422OnFile && payload.subject_type === "file") {
          return jsonRes({ message: "subject_type file not supported" }, 422);
        }
        postedPayloads.push({ url, payload });
        return jsonRes({ id: 9001, commit_id: currentHead, line: payload.line ?? null }, 201);
      }
      if (url.includes("/pulls/42/comments") && (init?.method ?? "GET") === "GET") {
        if (timeoutCommentActuallyLanded) {
          return jsonRes([{ id: 9002, body: lastPostedBody, user: { login: "alice" } }]);
        }
        return jsonRes([]);
      }
      if (url.endsWith("/issues/42/comments") && init?.method === "POST") {
        const payload = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        postedPayloads.push({ url, payload });
        return jsonRes({ id: 9500 }, 201);
      }
      return jsonRes({ message: "unexpected " + url }, 404);
    });

    const postCreate = (body: unknown) =>
      handler(
        new Request(`${ORIGIN}/api/create?owner=engineering&repo=jobs&pr=42`, {
          method: "POST",
          headers: {
            Origin: ORIGIN,
            "X-Review": "1",
            "Content-Type": "application/json",
            Cookie: `inkthread_session=${cookie}`,
          },
          body: JSON.stringify(body),
        }),
      );

    // 1. Single eligible line -> POST pulls/42/comments with line + side=RIGHT
    const singleRes = (await postCreate({
      revision: SHA_1,
      target: { path: "examples/retries.md", start: 5, end: 5, quote: "after 30 seconds" },
      body: "Single line note",
    }))!;
    expect(singleRes.status).toBe(200);
    expect(await singleRes.json()).toEqual({ ok: true });
    expect(postedPayloads[0]!.payload.line).toBe(5);
    expect(postedPayloads[0]!.payload.side).toBe("RIGHT");
    expect(postedPayloads[0]!.payload.start_line).toBeUndefined();
    expect(postedPayloads[0]!.payload.commit_id).toBe(SHA_1);

    // 2. Multi-line within single hunk -> adds start_line + start_side=RIGHT
    const multiRes = (await postCreate({
      revision: SHA_1,
      target: { path: "examples/retries.md", start: 4, end: 6, quote: "Retry once" },
      body: "Multi-line note",
      scope: "line",
    }))!;
    expect(multiRes.status).toBe(200);
    expect(postedPayloads[1]!.payload.start_line).toBe(4);
    expect(postedPayloads[1]!.payload.start_side).toBe("RIGHT");
    expect(postedPayloads[1]!.payload.line).toBe(6);
    expect(postedPayloads[1]!.payload.side).toBe("RIGHT");

    // 3. Line outside hunk on changed file -> 409 suggesting scope: "file"
    const outsideRes = (await postCreate({
      revision: SHA_1,
      target: { path: "examples/retries.md", start: 20, end: 20, quote: "Start with" },
      body: "Outside hunk note",
    }))!;
    expect(outsideRes.status).toBe(409);
    expect((await outsideRes.json()) as { scope: string }).toMatchObject({ scope: "file" });

    // 4. Changed file with missing patch on default line scope -> 409 suggesting scope: "file"
    const noPatchRes = (await postCreate({
      revision: SHA_1,
      target: { path: "examples/retry.svg", start: 1, end: 1, quote: "Retry arrow" },
      body: "SVG note",
    }))!;
    expect(noPatchRes.status).toBe(409);
    expect((await noPatchRes.json()) as { scope: string }).toMatchObject({ scope: "file" });

    // 5. Explicit scope: "file" -> POST pulls/42/comments with subject_type: "file" and no line fields
    const fileScopeRes = (await postCreate({
      revision: SHA_1,
      target: { path: "examples/retry.svg", start: 0, end: 0, quote: "Retry arrow" },
      body: "File-level SVG note",
      scope: "file",
    }))!;
    expect(fileScopeRes.status).toBe(200);
    const filePayload = postedPayloads[2]!.payload;
    expect(filePayload.subject_type).toBe("file");
    expect(filePayload.line).toBeUndefined();
    expect(filePayload.side).toBeUndefined();

    // 6. Unchanged file (e.g. asset-only PR) -> 409 suggesting scope: "conversation"
    const unchangedRes = (await postCreate({
      revision: SHA_1,
      target: { path: "examples/sections/rollout.md", start: 3, end: 3, quote: "Start with one" },
      body: "Unchanged file note",
      scope: "file",
    }))!;
    expect(unchangedRes.status).toBe(409);
    expect((await unchangedRes.json()) as { scope: string }).toMatchObject({ scope: "conversation" });

    // 7. Explicit scope: "conversation" -> POST issues/42/comments
    const convRes = (await postCreate({
      revision: SHA_1,
      target: { path: "examples/sections/rollout.md", start: 3, end: 3, quote: "Start with one" },
      body: "Conversation fallback note",
      scope: "conversation",
    }))!;
    expect(convRes.status).toBe(200);
    expect(postedPayloads[3]!.url).toContain("/issues/42/comments");
    expect(String(postedPayloads[3]!.payload.body)).toContain(
      `${GHES}/engineering/jobs/blob/${SHA_1}/examples/sections/rollout.md#L3`,
    );

    // 8. 422 on file comment -> suggests conversation fallback (409)
    simulate422OnFile = true;
    const unsupportedFileRes = (await postCreate({
      revision: SHA_1,
      target: { path: "examples/retry.svg", start: 0, end: 0, quote: "" },
      body: "Try file scope",
      scope: "file",
    }))!;
    expect(unsupportedFileRes.status).toBe(409);
    expect((await unsupportedFileRes.json()) as { scope: string }).toMatchObject({
      scope: "conversation",
    });
    simulate422OnFile = false;

    // 9. Timeout after comment actually landed -> reconciles by UUID, returns 200 without duplicating!
    simulateTimeout = true;
    timeoutCommentActuallyLanded = true;
    const reconciledRes = (await postCreate({
      revision: SHA_1,
      target: { path: "examples/retries.md", start: 5, end: 5, quote: "after 30 seconds" },
      body: "Timeout but succeeded on GitHub",
    }))!;
    expect(reconciledRes.status).toBe(200);
    expect(await reconciledRes.json()).toEqual({ ok: true });

    // 10. Timeout when comment did NOT land -> 504 (manual retry safe)
    timeoutCommentActuallyLanded = false;
    const failedTimeoutRes = (await postCreate({
      revision: SHA_1,
      target: { path: "examples/retries.md", start: 5, end: 5, quote: "after 30 seconds" },
      body: "Timeout and did not land",
    }))!;
    expect(failedTimeoutRes.status).toBe(504);
    simulateTimeout = false;

    // 11. Stale head SHA -> 409 with new revision, no POST sent
    currentHead = SHA_2;
    const countBefore = postedPayloads.length;
    const staleRes = (await postCreate({
      revision: SHA_1,
      target: { path: "examples/retries.md", start: 5, end: 5, quote: "after 30 seconds" },
      body: "Stale revision note",
    }))!;
    expect(staleRes.status).toBe(409);
    expect((await staleRes.json()) as { revision: string }).toMatchObject({ revision: SHA_2 });
    expect(postedPayloads.length).toBe(countBefore);
  });

  test("replies via REST root ID and resolves via GraphQL thread ID, keeping ID types distinct", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });
    const cookie = await signIn(handler, { user: "alice", token: "tok_alice" });

    let replyUrl = "";
    let replyBody = "";
    let gqlMutation = "";
    let gqlThreadId = "";
    let forbidResolve = false;

    installMockFetch((url, init) => {
      if (url.includes("/pulls/42/comments/101/replies") && init?.method === "POST") {
        replyUrl = url;
        replyBody = (JSON.parse(String(init.body)) as { body: string }).body;
        return jsonRes({ id: 202 }, 201);
      }
      if (url === `${GHES}/api/graphql` && init?.method === "POST") {
        const parsed = JSON.parse(String(init.body)) as {
          query: string;
          variables: { threadId: string };
        };
        gqlMutation = parsed.query;
        gqlThreadId = parsed.variables.threadId;
        if (forbidResolve) {
          return jsonRes({ errors: [{ type: "FORBIDDEN", message: "Viewer cannot resolve" }] });
        }
        return jsonRes({
          data: {
            resolveReviewThread: { thread: { id: gqlThreadId, isResolved: true } },
            unresolveReviewThread: { thread: { id: gqlThreadId, isResolved: false } },
          },
        });
      }
      return jsonRes({ message: "unexpected " + url }, 404);
    });

    const postApi = (action: string, payload: unknown) =>
      handler(
        new Request(`${ORIGIN}/api/${action}?owner=engineering&repo=jobs&pr=42`, {
          method: "POST",
          headers: {
            Origin: ORIGIN,
            "X-Review": "1",
            "Content-Type": "application/json",
            Cookie: `inkthread_session=${cookie}`,
          },
          body: JSON.stringify(payload),
        }),
      );

    // Reply uses REST root ID 101 from composite thread ID t:101:PRRT_ABC
    const replyRes = (await postApi("reply", { id: "t:101:PRRT_ABC", body: "Agreed, fixing now." }))!;
    expect(replyRes.status).toBe(200);
    expect(replyUrl).toBe(`${GHES}/api/v3/repos/engineering/jobs/pulls/42/comments/101/replies`);
    expect(replyBody).toBe("Agreed, fixing now.");

    // Conversation ID rejected for reply
    expect((await postApi("reply", { id: "c:901", body: "Nope" }))!.status).toBe(400);

    // Resolve uses GraphQL ID PRRT_ABC (not REST ID 101)
    const resolveRes = (await postApi("resolve", { id: "t:101:PRRT_ABC", resolved: true }))!;
    expect(resolveRes.status).toBe(200);
    expect(gqlMutation).toContain("resolveReviewThread");
    expect(gqlThreadId).toBe("PRRT_ABC");

    // Unresolve uses unresolveReviewThread
    const unresolveRes = (await postApi("resolve", { id: "t:101:PRRT_ABC", resolved: false }))!;
    expect(unresolveRes.status).toBe(200);
    expect(gqlMutation).toContain("unresolveReviewThread");
    expect(gqlThreadId).toBe("PRRT_ABC");

    // REST-only fallback ID cannot be resolved via GraphQL -> 409
    expect((await postApi("resolve", { id: "r:700", resolved: true }))!.status).toBe(409);

    // Conversation ID cannot be resolved -> 400
    expect((await postApi("resolve", { id: "c:901", resolved: true }))!.status).toBe(400);

    // GraphQL FORBIDDEN -> 403
    forbidResolve = true;
    expect((await postApi("resolve", { id: "t:101:PRRT_ABC", resolved: true }))!.status).toBe(403);
  });

  test("distinguishes 403 permission denied vs 403 rate limiting (429)", async () => {
    const handler = githubHandler({
      origin: ORIGIN,
      github: GHES,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });
    const cookie = await signIn(handler, { user: "alice", token: "tok_alice" });

    installMockFetch(() =>
      jsonRes({ message: "API rate limit exceeded" }, 403, {
        "X-RateLimit-Remaining": "0",
        "Retry-After": "60",
      }),
    );

    const rateRes = (await handler(
      new Request(`${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=42`, {
        headers: { Cookie: `inkthread_session=${cookie}` },
      }),
    ))!;
    expect(rateRes.status).toBe(429);
    expect(rateRes.headers.get("retry-after")).toBe("60");

    installMockFetch(() => jsonRes({ message: "Resource not accessible by integration" }, 403));

    const permRes = (await handler(
      new Request(`${ORIGIN}/api/review?owner=engineering&repo=jobs&pr=42`, {
        headers: { Cookie: `inkthread_session=${cookie}` },
      }),
    ))!;
    expect(permRes.status).toBe(403);
  });
});
