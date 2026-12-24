import assert from "node:assert/strict";
import { join } from "node:path";

export async function checkHosted(cwd: string) {
  const origin = "https://review.example.test";
  const github = "https://git.example.test";
  const child = Bun.spawn(
    [join(cwd, "node_modules/.bin/proposal-review"), "serve"],
    {
      cwd,
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: "0",
        REVIEW_ORIGIN: origin,
        GITHUB_ORIGIN: github,
        GITHUB_CLIENT_ID: "fixture",
        GITHUB_CLIENT_SECRET: "test-only",
      },
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  try {
    const start = await child.stdout.getReader().read();
    const port = new TextDecoder().decode(start.value).match(/port (\d+)/)?.[1];
    assert(port);
    const request = (path: string, init: RequestInit = {}) =>
      fetch("http://127.0.0.1:" + port + path, {
        redirect: "manual",
        ...init,
        headers: { Host: "review.example.test", ...init.headers },
      });
    const page = await request("/demo/example/pull/7");
    assert.equal(page.status, 200);
    assert(!(await page.text()).includes("test-only"));
    const unauth = await request(
      "/api/review?owner=demo&repo=example&pr=7&file=example.md",
    );
    assert.equal(unauth.status, 401);
    const { login } = (await unauth.json()) as { login: string };
    assert(login.startsWith("/auth/login?"));
    const challenge = await request(login);
    const destination = new URL(challenge.headers.get("location")!);
    assert.equal(destination.origin, github);
    assert.equal(destination.pathname, "/login/oauth/authorize");
    assert.equal(
      destination.searchParams.get("redirect_uri"),
      origin + "/auth/callback",
    );
    assert(destination.searchParams.get("state"));
    assert(!destination.href.includes("test-only"));
    const callback = await request("/auth/callback?code=invalid&state=bogus");
    assert.equal(callback.status, 403);
    const denied = await request("/api/create", {
      method: "POST",
      headers: {
        Origin: "https://untrusted.test",
        "Content-Type": "application/json",
        "X-Review": "1",
      },
      body: "{}",
    });
    assert.equal(denied.status, 403);
    console.log(
      "Packed hosted service passed OAuth redirect and rejection checks",
    );
  } finally {
    child.kill();
    await child.exited;
  }
}
