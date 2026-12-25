import { resolve, join } from "node:path";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import pkg from "../package.json";
import { localHandler } from "./local";
import { githubHandler } from "./github";

function envOrigin(key: string) {
  const value = process.env[key];
  if (
    !value ||
    new URL(value).origin !== value ||
    !value.startsWith("https://")
  )
    throw new Error(key + " must be an HTTPS origin without a trailing slash");
  return value;
}
export async function run(args: string[]) {
  if (args.includes("--version")) {
    console.log(pkg.version);
    return;
  }
  if (args.includes("--help") || args.length === 0) {
    console.log(
      "Usage: inkthread [open] FILE.md [--wait] [--json] [--no-open]\n       inkthread --demo [--no-open]\n       inkthread serve  (see docs/github-server.md for configuration)",
    );
    return;
  }
  const hosted = args[0] === "serve";
  const secret = crypto.randomUUID();
  let file = args.filter(
    (x) => (!x.startsWith("--") && x !== "open") || x === "--demo",
  )[0];
  if (file === "--demo") {
    const folder = mkdtempSync(join(tmpdir(), "inkthread-"));
    cpSync(resolve(import.meta.dir, "../examples"), folder, {
      recursive: true,
    });
    file = join(folder, "retries.md");
    console.error("Demo copy:", file);
  }
  const origin = hosted ? envOrigin("REVIEW_ORIGIN") : "";
  if (
    hosted &&
    (!process.env.GITHUB_CLIENT_ID || !process.env.GITHUB_CLIENT_SECRET)
  )
    throw new Error("Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET");
  if (!hosted && (!file || !file.match(/\.md(x|own|arkdown)?$/i)))
    throw new Error("Specify a Markdown file");
  const handle = hosted
    ? githubHandler({
        origin,
        github: envOrigin("GITHUB_ORIGIN"),
        clientId: process.env.GITHUB_CLIENT_ID!,
        clientSecret: process.env.GITHUB_CLIENT_SECRET!,
      })
    : localHandler(
        resolve(file!),
        secret,
        process.env.INKTHREAD_DB ?? process.env.PROPOSAL_REVIEW_DB,
      );
  const dist = resolve(import.meta.dir, "../dist");
  if (!(await Bun.file(dist + "/index.html").exists()))
    throw new Error("Missing frontend. Run bun run build.");
  let finished = false;
  const server = Bun.serve({
    hostname: hosted ? process.env.HOST || "127.0.0.1" : "127.0.0.1",
    port: hosted ? Number(process.env.PORT || 3000) : 0,
    maxRequestBodySize: 3 * 1024 * 1024,
    async fetch(req, srv) {
      const expected = hosted ? origin : "http://127.0.0.1:" + srv.port;
      if (req.headers.get("host") !== new URL(expected).host)
        return new Response("Invalid host", { status: 403 });
      if (
        req.method !== "GET" &&
        req.method !== "HEAD" &&
        (req.method !== "POST" ||
          req.headers.get("origin") !== expected ||
          req.headers.get("x-review") !== "1" ||
          req.headers.get("content-type")?.split(";")[0] !== "application/json")
      )
        return new Response("Invalid request", { status: 403 });
      const url = new URL(req.url);
      const path = url.pathname;
      const request = hosted
        ? new Request(expected + path + url.search, req)
        : req;
      if (
        !hosted &&
        req.method === "POST" &&
        (path === "/api/done" || path === "/api/close")
      ) {
        const response = await handle(
          new Request(expected + "/api/review", { headers: req.headers }),
        );
        if (!response?.ok)
          return response ?? new Response(null, { status: 401 });
        const {
          path: filePath,
          revision,
          threads,
        } = (await response.json()) as import("./types").Review;
        if (finished) return new Response(null, { status: 409 });
        finished = true;
        const decision = path === "/api/done" ? "done" : "closed";
        if (args.includes("--json"))
          console.log(
            JSON.stringify({ decision, path: filePath, revision, threads }),
          );
        else if (args.includes("--wait"))
          console.log(
            decision === "closed"
              ? "Review closed"
              : threads
                  .filter((t) => !t.resolved)
                  .map((t) => JSON.stringify(t))
                  .join("\n") || "No open feedback",
          );
        setTimeout(() => void srv.stop(true), 150);
        return Response.json({ ok: true });
      }
      let res = await handle(request);
      if (!res) {
        if (req.method !== "GET" && req.method !== "HEAD")
          return new Response("Method not allowed", { status: 405 });
        const resource =
          path === "/" ||
          (hosted && /^\/[\w.-]+\/[\w.-]+\/pull\/\d+\/?$/.test(path))
            ? "/index.html"
            : path;
        if (
          resource !== "/index.html" &&
          !/^\/assets\/[\w.-]+\.(js|css|woff2|svg|png)$/.test(resource)
        )
          return new Response("Not found", { status: 404 });
        const f = Bun.file(dist + resource);
        if (!(await f.exists()))
          return new Response("Not found", { status: 404 });
        res = new Response(f);
      }
      res.headers.set("X-Content-Type-Options", "nosniff");
      res.headers.set("Referrer-Policy", "no-referrer");
      res.headers.set("Cache-Control", "private, no-store");
      res.headers.set(
        "Content-Security-Policy",
        path === "/api/asset"
          ? "default-src 'none'; sandbox; style-src 'unsafe-inline'"
          : "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; form-action 'self'",
      );
      return res;
    },
    error() {
      return Response.json({ error: "Request failed" }, { status: 500 });
    },
  });
  if (hosted) {
    console.log("Serving " + origin + " on port " + server.port);
    return;
  }
  const launch = "http://127.0.0.1:" + server.port + "/?session=" + secret;
  if (args.includes("--json") || args.includes("--wait")) console.error(launch);
  else console.log(launch);
  if (!args.includes("--no-open")) {
    const command =
      process.platform === "darwin"
        ? ["open"]
        : process.platform === "win32"
          ? ["rundll32", "url.dll,FileProtocolHandler"]
          : ["xdg-open"];
    if (Bun.which(command[0]!))
      Bun.spawn([...command, launch], {
        stdout: "ignore",
        stderr: "ignore",
      }).unref();
  }
}
