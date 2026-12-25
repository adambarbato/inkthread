# GitHub server setup (GitHub.com & GHES)

Deploy a single shared `inkthread serve` instance so anyone on your team can review Markdown proposals on GitHub pull requests by clicking a link—no local install, no repo clone, and no token management required.

Inkthread supports both **GitHub.com** and **GitHub Enterprise Server (GHES)** with the exact same binary, Docker image, and configuration model.

Open [`docs/auth.html`](auth.html) locally in a browser for interactive diagrams of the deployment topology, OAuth sign-in sequence, and `Reviewer ∩ GitHub App` permission model.

---

## How hosted mode works

1. **One shared deployment.** You run a single Bun process (`inkthread serve`, or the official Docker image `ghcr.io/adambarbato/inkthread`) behind an HTTPS reverse proxy at an origin such as `https://review.example.com`. It serves both the bundled Vite/React frontend and the `/auth/*` and `/api/*` endpoints from that same origin.
2. **GitHub App user authorization.** On first visit to a PR review link, the reviewer clicks **Sign in with GitHub**, authorizes the GitHub App via OAuth, and is redirected straight back to the proposal.
3. **Every action runs as the reviewer.** Inkthread calls GitHub's REST and GraphQL APIs using the signed-in reviewer's **user access token**—never a shared installation token. GitHub enforces `Reviewer ∩ GitHub App` permissions on every file read, asset fetch, comment, reply, and thread resolution, and attributes every posted comment directly to that person.
4. **GitHub owns all discussion data.** Posted threads, replies, and resolutions live on GitHub. Unsent drafts stay in the reviewer's browser `sessionStorage`. The hosted server exposes no local filesystem or agent endpoints.

---

## Step 1: Register and install a GitHub App

Register one GitHub App on the GitHub host you want to serve:
- **GitHub.com:** *Settings → Developer settings → GitHub Apps → New GitHub App* (or under your Organization's *Settings → Developer settings → GitHub Apps*).
- **GHES:** *Settings → Developer settings → GitHub Apps → New GitHub App* on your company appliance (e.g., `https://github.example.corp/settings/apps/new`). See GitHub's docs on [registering a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app).

Configure the app with:

| Setting | Value |
| --- | --- |
| **Homepage URL** | Your review service origin, e.g. `https://review.example.com` |
| **Callback URL** | `https://review.example.com/auth/callback` (exact match to `${REVIEW_ORIGIN}/auth/callback`) |
| **Expire user authorization tokens** | Recommended enabled (Inkthread honors `expires_in`, capped at 8 hours per session) |
| **Request user authorization (OAuth) during installation** | Optional (not required; users authorize on first visit) |
| **Webhook → Active** | **Unchecked / disabled.** Inkthread does not use webhooks, so your GitHub host needs no inbound network route back to the review service. |
| **Repository permissions → Contents** | **Read-only** (required to read PR Markdown files and relative assets at the head commit) |
| **Repository permissions → Pull requests** | **Read and write** (required to read PR metadata/diffs/threads and post review comments, replies, and resolve threads) |
| **Repository permissions → Issues** | **Read and write** *(optional; required if you want PR conversation-comment fallback via `POST /issues/{n}/comments` when a selection is outside a diff or on an unchanged file)* |
| **Where can this GitHub App be installed?** | Usually **Only on this account** (your org or enterprise) for private/internal deployments. |

After creating the app:
1. Note the **Client ID**.
2. Click **Generate a new client secret** and store it in your secret manager. Never commit secrets or bake them into frontend builds.
3. Click **Install App** and install it on the repositories (or organization) where you want to review proposals.
   > **Note:** A reviewer can only open proposals in repositories where *both* the reviewer has access and the GitHub App is installed.

---

## Step 2: Configure environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `REVIEW_ORIGIN` | Yes | Public HTTPS origin of your Inkthread service, with **no trailing slash** (e.g., `https://review.example.com` or `https://review.example.corp:8443`). |
| `GITHUB_ORIGIN` | Yes | HTTPS origin of your GitHub host, with **no trailing slash**. Use `https://github.com` for GitHub.com, or `https://github.example.corp` for GHES. |
| `GITHUB_CLIENT_ID` | Yes | Client ID of your registered GitHub App. |
| `GITHUB_CLIENT_SECRET` | Yes | Client secret of your registered GitHub App (inject at runtime from your secret manager). |
| `HOST` | No | Bind address for the Bun HTTP server. Defaults to `127.0.0.1`. |
| `PORT` | No | Listen port for the Bun HTTP server. Defaults to `3000`. |

### Automatic endpoint routing (`GITHUB_ORIGIN`)

Inkthread automatically derives all upstream endpoints from `GITHUB_ORIGIN` and strictly restricts outbound requests to those origins:

| Target | `GITHUB_ORIGIN` | REST API base | GraphQL endpoint | OAuth endpoints |
| --- | --- | --- | --- | --- |
| **GitHub.com** | `https://github.com` | `https://api.github.com` | `https://api.github.com/graphql` | `https://github.com/login/oauth/{authorize,access_token}` |
| **GHES** | `https://github.example.corp` | `https://github.example.corp/api/v3` | `https://github.example.corp/api/graphql` | `https://github.example.corp/login/oauth/{authorize,access_token}` |

Both `REVIEW_ORIGIN` and `GITHUB_ORIGIN` must be strict `https://` origins without credentials, paths, query strings, fragments, or trailing slashes.

---

## Step 3: Deploy with Docker Compose & Caddy (recommended)

GitHub Actions publishes multi-architecture (`linux/amd64`, `linux/arm64`) container images to GitHub Container Registry at **`ghcr.io/adambarbato/inkthread`**. The container starts `inkthread serve` automatically on `0.0.0.0:3000`.

Ready-to-use files live in [`deploy/`](../deploy/):
- [`deploy/docker-compose.yaml`](../deploy/docker-compose.yaml) — runs `inkthread` (read-only root filesystem, non-root user) behind Caddy with automatic HTTPS.
- [`deploy/Caddyfile`](../deploy/Caddyfile) — terminates TLS and proxies to `inkthread:3000` while preserving the `Host` header.
- [`deploy/.env.example`](../deploy/.env.example) — template for your domain and GitHub App credentials.

```sh
cd deploy
cp .env.example .env
# Edit .env with your REVIEW_DOMAIN, GITHUB_ORIGIN, GITHUB_CLIENT_ID, and GITHUB_CLIENT_SECRET
docker compose up -d
```

For GHES appliances using a private/internal CA, mount your PEM bundle in `deploy/docker-compose.yaml` and set `NODE_EXTRA_CA_CERTS=/certs/internal-ca.pem` (see the commented lines in `deploy/docker-compose.yaml`). For an internal-only hostname without public ACME, set `tls internal` or supply your corporate certificate pair in `deploy/Caddyfile`.

---

## Step 4: Alternative — bare Bun + reverse proxy

If you prefer to run without Docker, `inkthread serve` listens over plain HTTP on `HOST:PORT` (default `127.0.0.1:3000`) and expects TLS termination at your reverse proxy or load balancer.

### Reverse proxy requirements
1. **Terminate HTTPS** at the exact `REVIEW_ORIGIN`.
2. **Preserve the browser's `Host` header** (including any nonstandard port). The Bun server rejects requests whose `Host` header does not match `new URL(REVIEW_ORIGIN).host` with `403 Invalid host`.
3. **Route the entire origin** (`/`, `/<owner>/<repo>/pull/<n>`, `/auth/*`, `/api/*`, `/assets/*`) to the Bun process.
4. **Redact logs:** Do not log `Cookie` headers or query strings on `/auth/callback` (which carry one-time OAuth `code` and `state` parameters).
5. **Single instance:** Sessions and pending OAuth states are stored in memory inside the Bun process. Run a single instance (or sticky single backend); restarting the process clears active sessions and prompts reviewers to sign in again.

#### Example: Caddy

```caddyfile
review.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

#### Example: Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name review.example.com;

    # ssl_certificate / ssl_certificate_key ...

    # Avoid logging OAuth callback query strings
    access_log /var/log/nginx/inkthread.access.log combined if=$loggable;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $http_host;
        proxy_http_version 1.1;
    }
}
```

### Run the Bun service

Requires [Bun](https://bun.sh) `>= 1.3.0`.

```sh
export REVIEW_ORIGIN=https://review.example.com
export GITHUB_ORIGIN=https://github.com            # or https://github.example.corp for GHES
export GITHUB_CLIENT_ID=replace-with-app-client-id
# Inject GITHUB_CLIENT_SECRET from your secret manager at runtime
export HOST=127.0.0.1
export PORT=3000

bunx inkthread serve
```

When started, the server logs:

```text
Serving https://review.example.com on port 3000
```

### Air-gapped / isolated corporate networks

For networks without public internet access:
1. Mirror the `ghcr.io/adambarbato/inkthread` Docker image into your internal container registry, **or** mirror the pinned `inkthread` package and its runtime dependencies (`remark-gfm`, `remark-parse`, `unified`) into your internal npm registry / install from a pre-built tarball (`npm pack`).
2. Install globally or into a dedicated service directory, then run `inkthread serve`.
3. All browser assets (React, CodeMirror, Tiptap, Mermaid, Lucide icons, CSS) are pre-bundled in `dist/`—there are zero runtime CDN requests, external font loads, or telemetry calls.
4. Use your organization's managed certificate trust store for internal CAs (never disable TLS verification).

---

## Sharing PR review links

Inkthread does not automatically edit PR descriptions. Authors share a review link using the same path as the GitHub PR:

```text
https://review.example.com/<owner>/<repo>/pull/<number>?file=<repo-relative-path>
```

- **Specific file:** include `?file=docs/proposal.md` to jump directly to that proposal.
- **Default file:** omit `?file=` to open the first non-removed Markdown file changed in the PR.
- **Landing page:** visiting `https://review.example.com/` directly shows a form where anyone can paste a GitHub PR URL and optional file path to open it.
- **From local mode:** click **Review link** in the local header to paste your service URL + PR URL and copy the formatted link.
- **Asset-only PRs:** if a PR changes only an image or `.steps.json` referenced by an unchanged Markdown file, you can still open the entry Markdown file explicitly with `?file=...`.

---

## Security & isolation model

- **OAuth state & session rotation:** `/auth/login` validates `returnTo` as a safe same-origin relative path (rejecting protocol-relative URLs, `/api/*`, and `/auth/*`), generates a 256-bit one-time `state` bound to the initiating browser cookie (10-minute TTL), and redirects to `<GITHUB_ORIGIN>/login/oauth/authorize`. `/auth/callback` verifies and consumes `state` in constant time, exchanges `code` server-side at `/login/oauth/access_token`, verifies identity via `GET /user`, rotates the session ID, and sets `inkthread_session` (`Path=/; HttpOnly; SameSite=Lax; Secure`).
- **Session TTL & logout:** Sessions live in memory for up to 8 hours (or the token's `expires_in`, whichever is shorter). `POST /api/logout` (or `/auth/logout`) deletes the server session and clears the cookie. Any `401` from GitHub clears the session and prompts re-sign-in.
- **CSRF & Host protection:** Every request checks `Host` against `REVIEW_ORIGIN`. Every `POST` mutation requires `Origin === REVIEW_ORIGIN`, `X-Review: 1`, and `Content-Type: application/json`. Link parameters can never trigger writes.
- **Strict outbound allowlist:** All server-side `fetch` calls use `redirect: "manual"` and allow only HTTPS requests to the configured GitHub host (plus `https://api.github.com` when `GITHUB_ORIGIN` is `https://github.com`). Cross-origin redirects, non-HTTPS URLs, and URL credentials are blocked (`502`).
- **Same-instance fork check:** For fork PRs, Inkthread checks that the head repository's `html_url` matches `GITHUB_ORIGIN` and fetches files from the head repo at the pinned head SHA with the reviewer's token.
- **Response headers:** All responses include `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and a strict `Content-Security-Policy` (`default-src 'none'; sandbox` on `/api/asset`).
- **No local access:** `/api/save` always returns `403` in hosted mode; no filesystem or agent endpoints exist.

---

## GHES rollout & compatibility checklist

Before rolling out on an on-premises GitHub Enterprise Server appliance, verify behavior against a **private scratch repository** on your actual appliance (do not use GitHub.com results to sign off on a GHES version):

### Day-one verification steps
1. **Confirm origin & TLS:** Verify the Bun host trusts your internal CA for `GITHUB_ORIGIN` and that lookalike hosts / cross-origin redirects are rejected.
2. **Test OAuth & access control:** Sign in via `/auth/login` with an authorized account and open a private scratch PR. Repeat with an account lacking repository access (and with a repository where the app is not installed) and confirm no file names or content leak.
3. **Record versions:** Note your Bun version, `inkthread` version, and GHES release (from `GET /api/v3/meta` or the `X-GitHub-Enterprise-Version` header). Re-verify after GHES upgrades.
4. **Verify round-trip comments:** Post a line comment on a changed paragraph, a figure region comment, and a comment outside a diff hunk (testing file-level / conversation fallback). Reply from GitHub's native UI and refresh in a second browser session. Test resolve/reopen.
5. **Verify offline/air-gapped browser behavior:** Open DevTools Network tab in a fresh browser profile with public internet blocked; confirm zero external requests for fonts, Mermaid, icons, or assets.

### Compatibility gates & degraded behavior

| Check on your GHES appliance | How Inkthread handles it if unavailable |
| --- | --- |
| Private PR metadata, file list, head blob, and referenced SVG under the reviewer's permissions | Blocks reading with an actionable error (`401`/`403`/`404`). Never falls back to an installation token or public mirror. |
| Line review comment + native reply + refresh in a second session | Required for full rollout. Read-only viewing and **Copy feedback** / **Export JSON** still work if write access is restricted. |
| Multi-line comments, file-level comments (`subject_type: "file"`), and HTML comment preservation | Automatically offers scope fallback (`line` → `file` → `conversation`) via `409 { scope }` for explicit reviewer confirmation. If hidden markers are stripped, visible quotes and native line ranges remain usable. |
| GraphQL `reviewThreads` (full fields: `isOutdated`, `viewerCanResolve`, `viewerCanUnresolve`, `viewerCanReply`) | Automatically retries with a minimal GraphQL query if optional fields are missing, then falls back to REST `pulls/{n}/comments` grouped by `in_reply_to_id`. Never marks unknown REST-only threads as resolved; shows **View on GitHub** for resolution. |
| Internal CA, corporate proxy, expired session, two accounts, two repos | Sessions are isolated per cookie; `401` clears the session and keeps unsent drafts in browser `sessionStorage`; timeout writes reconcile by client UUID before allowing manual retry. |

### Current operational scope
- Single-instance in-memory session storage (restarts require re-sign-in).
- No automatic insertion of review links into PR descriptions.
- No browser extension is shipped; plain review links work in any modern browser without extensions.
- Formal GitHub PR review decisions (*Approve* / *Request changes*) remain on GitHub via the **View on GitHub** link.
