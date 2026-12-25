# Protocol & API reference

This document describes the technical contract implemented by `inkthread`: how selections and media targets are captured, anchored, reanchored, synced to GitHub PR comments, and served over the local and hosted HTTP APIs.

---

## 1. Core data model

Defined in [`src/types.ts`](../src/types.ts):

### `Target`

```ts
export interface Target {
  path: string;                              // Workspace/repo-relative POSIX path ("" for unanchored PR conversation)
  start: number;                             // 1-based inclusive start line (-1 local / 0 GitHub for file-level)
  end: number;                               // 1-based inclusive end line
  quote: string;                             // Selected text, heading, alt text, step label, or element label
  prefix?: string;                           // Up to 48 chars before quote
  suffix?: string;                           // Up to 48 chars after quote
  asset?: string;                            // Repo-relative path to referenced asset (.svg, .steps.json, .mp4, .mmd, ...)
  digest?: string;                           // SHA-256 hex digest of asset bytes or diagram source (or "sha256:..." for truncated quotes)
  region?: [number, number, number, number]; // Normalized figure ellipse [cx, cy, rx, ry] in [0, 1]
  time?: number;                             // Video timestamp in milliseconds
  step?: string;                             // Walkthrough step id
}
```

### `Thread`

```ts
export interface Thread {
  id: string;
  target: Target;
  body: string;
  author: string;
  resolved: boolean;
  outdated?: boolean;
  url?: string;
  replies: { author: string; body: string }[];
  canResolve?: boolean;
  canReply?: boolean;
}
```

### `Review`

```ts
export interface Review {
  mode: "local" | "github";
  path: string;      // Current entry document path
  files: string[];   // Reviewable Markdown files ([entry] in local mode; changed Markdown files in GitHub mode)
  revision: string;  // Snapshot SHA-256 hex (local) or 40-char head commit SHA (GitHub)
  source: string;    // Raw UTF-8 Markdown source of `path`
  threads: Thread[];
  user: string;      // "Local" or GitHub login
  patch?: string;    // Unified diff patch for `path` (GitHub mode, when available)
  url?: string;      // GitHub PR HTML URL (GitHub mode)
  canPost: boolean;
}
```

---

## 2. Capturing selections & mapping to Markdown lines

In [`web/Reader.tsx`](../web/Reader.tsx):

1. Markdown is rendered with `react-markdown`, `remark-gfm`, and a custom rehype plugin (`markedTree`) that tags block elements (`p`, `h1`–`h6`, `li`, `td`, `th`, `pre`, `blockquote`) with `data-md-block`, `data-start`, and `data-end`, and wraps every rendered text leaf in `<span data-md-leaf data-offset="..." data-limit="...">`.
2. When the user selects text with mouse or keyboard (`Shift` + navigation keys), `visibleCharacters()` builds a canonical visible-text stream (excluding reader UI controls via `[data-reader-control]`), mapping each displayed UTF-16 character back to its original Markdown source offset—handling backslash escapes, HTML entities, and CRLF newlines—and then to 1-based source line numbers.
3. The captured `Target` records `path` (the owning document or included `.md` file), `start`, `end`, `quote`, and up to 48 characters of `prefix` and `suffix`. If any character in the selection cannot be mapped cleanly to a source offset, lines fall back to the containing block's `data-start`..`data-end`.
4. Highlighting a selected thread uses the browser CSS Custom Highlight API (`CSS.highlights`) for exact sub-block text ranges, falling back to `.reader-active-block` on the smallest containing block or media element.

### Media targets
- **Figures (`<img>`):** Anchor to the Markdown image embed lines, record `asset`, `digest` (SHA-256 of fetched asset bytes), alt text (or chosen SVG element label from **Comment on element…**) as `quote`, and optional `region` ellipse `[cx, cy, rx, ry]` in `[0, 1]`.
- **Walkthroughs (`.steps.json`):** Anchor to the link lines, record `asset` (manifest path), `digest` (manifest SHA-256), `step` (step `id`), and `quote` (step `label`).
- **Mermaid diagrams:** Fenced blocks anchor to the fence lines (recording SHA-256 source `digest` for whole-diagram notes, and the selected label in `quote` for **Comment on element…** notes); linked `.mmd` files anchor to the link lines with `asset` and asset `digest`. Element labels are extracted from the rendered SVG via `DOMParser` (`image/svg+xml`) without mounting untrusted SVG in the DOM.
- **Videos (`.mp4`, `.webm`):** Anchor to the link lines, record `asset`, `digest`, and `time` in milliseconds.

---

## 3. Local snapshots, saving, and reanchoring

Implemented in [`src/local-files.ts`](../src/local-files.ts) and [`src/local.ts`](../src/local.ts):

- **Snapshot revision:** Starting from the entry Markdown file, `snapshot()` parses the GFM AST, resolves all relative references (and `"include"` Markdown files up to depth 5 and 50 distinct files), validates media magic bytes and SVG safety, hashes every included file/asset with SHA-256, and hashes the sorted `[path, hash]` manifest to produce a single `revision` digest.
- **Reanchoring (`reanchor()`):** When the current `revision` differs from a thread's stored revision:
  - Asset targets verify that the asset still exists with the same SHA-256 `digest` and re-match the reference line span if it moved uniquely.
  - Whole-file notes (`start: -1, end: -1`) and notes whose owning document digest did not change stay valid.
  - Text targets search the parsed AST's normalized visible text for `quote`: keeping exact line matches first, then a unique `prefix`/`suffix` contextual match, then a unique exact-quote match.
  - Any target that fails to reanchor uniquely or whose asset bytes changed is flagged `outdated: true` while preserving its original quote and coordinates.
- **Atomic saves:** Before overwriting, `save()` re-verifies the file digest on disk (`409` on mismatch), preserves UTF-8 BOM, CRLF line endings, and file mode, writes and `fsync`s a sibling `.tmp` file, records the prior bytes in SQLite `local_recovery`, and atomically renames into place.

---

## 4. GitHub PR snapshots & diff-aware placement

Implemented in [`src/github-client.ts`](../src/github-client.ts), [`src/github-protocol.ts`](../src/github-protocol.ts), and [`src/github.ts`](../src/github.ts):

### Consistent PR snapshot
1. `GET /repos/{owner}/{repo}/pulls/{pr}` fetches PR metadata (`head.sha`, `base.sha`, head repo owner/name, `changed_files`, `locked`, `archived`, permissions). For fork PRs, `head.repo.html_url` must share the configured `GITHUB_ORIGIN`.
2. `GET /repos/{owner}/{repo}/pulls/{pr}/files?per_page=100` paginates up to 30 pages.
3. Metadata is re-fetched once after pagination; if `head.sha` moved during pagination, files are re-fetched for the new head.
4. Markdown files and referenced assets are read from the **head repository** at the pinned `headSha` via `GET /repos/{headOwner}/{headRepo}/contents/{path}?ref={headSha}` (falling back to `GET /repos/{headOwner}/{headRepo}/git/blobs/{sha}` with `Accept: application/vnd.github.raw+json` for files above GitHub's 1 MiB Contents API inline limit). Symlinks and directories are rejected.

### Unified diff hunk eligibility & scope fallback
Before posting a new comment (`POST /api/create`), the server:
1. Re-fetches PR metadata immediately before writing; if `head.sha` changed, returns `409 { error, revision }` so the reviewer can retarget without losing their draft.
2. Parses the file's unified diff patch (`parsePatchHunks()`) into contiguous `RIGHT`-side line sets per hunk (`@@ -old +new @@`).
3. Maps the requested `scope` to a GitHub API call:

| Requested scope | Eligibility check | GitHub API call | If ineligible or rejected (`422`) |
| --- | --- | --- | --- |
| `line` (default) | Target file is changed in PR, has a patch, `start >= 1`, and `start..end` all lie within a single hunk's `RIGHT` lines | `POST /repos/{owner}/{repo}/pulls/{pr}/comments` with `commit_id`, `path`, `line: end`, `side: "RIGHT"` (plus `start_line: start`, `start_side: "RIGHT"` for multi-line) | Returns `409` with `{ scope: "file" }` (if file is in PR) or `{ scope: "conversation" }` |
| `file` | Target file is changed (and not removed) in PR | `POST /repos/{owner}/{repo}/pulls/{pr}/comments` with `commit_id`, `path`, `subject_type: "file"` | Returns `409` with `{ scope: "conversation" }` |
| `conversation` | Always available when `canPost` is true | `POST /repos/{owner}/{repo}/issues/{pr}/comments` with a permalink to `blob/{revision}/{path}#L{start}` | Returns upstream error |

The UI shows the suggested fallback scope and requires explicit reviewer confirmation before posting.

---

## 5. GitHub comment format & hidden anchor marker

Every comment posted by Inkthread is formatted by `formatCommentBody()` so it is cleanly readable in GitHub's native UI *and* machine-recoverable in Inkthread:

```markdown
**examples/retries.md · L5**

> after 30 seconds

What stops the first worker from committing late?

<!-- inkthread:v1:eyJ2IjoxLCJpZCI6Ii4uLiIsInJlcG8iOiIuLi4iLCJyZXZpc2lvbiI6Ii4uLiIsInRhcmdldCI6ey4uLn19 -->
```

Header fields include line range (`L5` or `L5–L8`), `asset \`...\``, `step \`...\``, human-readable `circled region: <area> (x <left>%–<right>% from left, y <top>%–<bottom>% from top)`, and `time <sec>s` when present. Conversation-scope comments hyperlink the file path directly to the reviewed commit SHA on GitHub.

### Anchor marker rules (`<!-- inkthread:v1:<base64> -->`)
- Payload schema: `{ v: 1, id: "<uuid>", repo: "<owner/repo>", revision: "<40-char sha>", target: Target }`. Legacy `<!-- proposal-review:v1:... -->` markers remain readable for backwards compatibility.
- **8 KiB size cap:** If the encoded marker exceeds 8,192 bytes, `target.quote` is truncated to 500 chars with `target.digest = "sha256:<hex>"` and `prefix`/`suffix` trimmed to 48 chars (or stripped if still over 8 KiB).
- **Untrusted input validation:** On read (`parseCommentBody()`), markers are validated against schema, size (`<= 8 KiB`), enclosing `owner/repo`, valid 40-char SHA, and enclosing file path (for file/line threads). Spoofed or cross-repo markers are ignored.
- **Visible edits win:** If someone edits the visible `> quote` block on GitHub, the edited visible quote overrides the hidden marker's quote (clearing stale `prefix`/`suffix`).
- **Stripped-marker fallback:** If a host strips HTML comments or a comment was written natively on GitHub, Inkthread falls back cleanly to the visible quote (if present) and GitHub's native file/line position.

### Timeout reconciliation
If a `POST /api/create` network call times out or fails before a response arrives (without an HTTP API error), the server checks recent comments by the signed-in user for the generated anchor `uuid` (`findPostedCommentByUuid()`). If the comment actually landed on GitHub, it returns `200 { ok: true }` instead of prompting a duplicate post; otherwise it returns `504` indicating it is safe to retry manually.

### Thread loading, replies & resolution
- **Reading threads:** Queries GitHub GraphQL `pullRequest.reviewThreads` (paginating both threads and nested comments up to 30 pages). If optional fields (`isOutdated`, `viewerCanResolve`, `viewerCanUnresolve`, `viewerCanReply`, `startLine`, `diffSide`) are rejected on an older GHES schema, automatically retries with a minimal GraphQL query; if GraphQL still fails, falls back to REST `GET /pulls/{pr}/comments` grouped by `in_reply_to_id` (marking `resolved: false` and `canResolve: false` so unknown state is never miscounted as resolved). Conversation comments from `GET /issues/{pr}/comments` are fetched separately (degrading gracefully on `403`/`404`/`410`).
- **Thread ID encoding:** Encodes distinct REST and GraphQL IDs cleanly:
  - `t:<restRootId>:<graphqlThreadId>` (full GraphQL thread with REST reply support)
  - `g:<graphqlThreadId>` (GraphQL-only)
  - `r:<restRootId>` (REST fallback — reply works, resolve returns `409` directing the user to GitHub)
  - `c:<issueCommentId>` (PR conversation comment — neither native thread reply nor resolve)
- **Replies:** `POST /repos/{owner}/{repo}/pulls/{pr}/comments/{rootCommentId}/replies`.
- **Resolve / reopen:** GraphQL `resolveReviewThread` / `unresolveReviewThread` mutations.

---

## 6. HTTP API & auth routes

All endpoints are same-origin under the running Bun server. Every `POST` request requires `Content-Type: application/json`, `X-Review: 1`, and `Origin` matching the server origin.

### Local mode (`inkthread FILE.md`)

| Method & path | Auth | Body / query | Response |
| --- | --- | --- | --- |
| `GET /?session=<uuid>` | One-time launch secret | — | `303` redirect to `/` setting `HttpOnly; SameSite=Strict` session cookie (`401` if invalid/reused) |
| `GET /api/review` | Session cookie | Optional `?file=<entry>` | `200` `Review` JSON |
| `GET /api/asset` | Session cookie | `?path=<rel>&revision=<rev>` | `200` / `206` raw asset bytes with sandboxed CSP (`409` on revision mismatch, `404` if unreferenced/invalid) |
| `POST /api/save` | Session cookie + CSRF | `{ revision, source }` | `200 { ok: true }` (`409` if disk changed) |
| `POST /api/create` | Session cookie + CSRF | `{ revision, target, body }` | `200 { ok: true }` (`409` on revision/line/asset mismatch) |
| `POST /api/reply` | Session cookie + CSRF | `{ id, body }` | `200 { ok: true }` |
| `POST /api/resolve` | Session cookie + CSRF | `{ id, resolved }` | `200 { ok: true }` |
| `POST /api/done` | Session cookie + CSRF | `{}` | `200 { ok: true }`, writes output if `--wait`/`--json` and stops server |
| `POST /api/close` | Session cookie + CSRF | `{}` | `200 { ok: true }`, writes output if `--wait`/`--json` and stops server |

### Hosted GitHub mode (`inkthread serve`)

| Method & path | Auth | Body / query | Response |
| --- | --- | --- | --- |
| `GET /` and `GET /:owner/:repo/pull/:pr` | Public SPA shell | Optional `?file=<path>` | `200` `index.html` |
| `GET /auth/login` | Public | `?returnTo=<relative-path>` | `302` to `<GITHUB_ORIGIN>/login/oauth/authorize` + sets browser session cookie |
| `GET /auth/callback` | Browser cookie + one-time `state` | `?code=...&state=...` | `302` to `returnTo` + rotates `inkthread_session` cookie (`HttpOnly; SameSite=Lax; Secure`) |
| `POST /auth/logout` or `POST /api/logout` | CSRF | `{}` | `200 { ok: true }`, clears session and cookie |
| `GET /api/review` | `inkthread_session` | `?owner=&repo=&pr=[&file=]` | `200` `Review` JSON (`401 { error, login }` if unauthenticated) |
| `GET /api/asset` | `inkthread_session` | `?owner=&repo=&[pr=]&path=&revision=<40-sha>` | `200` raw asset bytes with `Content-Security-Policy: default-src 'none'; sandbox` |
| `POST /api/create` | `inkthread_session` + CSRF | `?owner=&repo=&pr=` + `{ revision, target, body, scope? }` | `200 { ok: true }` or `409 { error, revision? , scope? }` |
| `POST /api/reply` | `inkthread_session` + CSRF | `?owner=&repo=&pr=` + `{ id, body }` | `200 { ok: true }` |
| `POST /api/resolve` | `inkthread_session` + CSRF | `?owner=&repo=&pr=` + `{ id, resolved }` | `200 { ok: true }` |
| `POST /api/save` | Disabled | — | `403` (local file editing disabled in hosted mode) |

---

## 7. Automated tests

Run `bun run test` for unit/integration suites and `bun run smoke` for the packed-tarball end-to-end suite:
- [`tests/local.test.ts`](../tests/local.test.ts) — one-time launch tokens, SQLite persistence & permissions, CRLF/mode preservation, conflict rejection, quote reanchoring, and asset allowlist/symlink-escape checks.
- [`tests/github-protocol.test.ts`](../tests/github-protocol.test.ts) — repo path normalization, asset MIME allowlist, SVG safety checks, unified diff hunk eligibility, anchor formatting, 8 KiB truncation, visible-quote override, and stripped/spoofed marker fallbacks.
- [`tests/github.test.ts`](../tests/github.test.ts) — simulated GitHub/GHES OAuth flow, session rotation, permission denial, head drift, scope fallbacks, GraphQL minimal/REST fallbacks, timeout UUID reconciliation, cross-origin redirect blocking, and CSRF enforcement.
- [`tests/return-path.test.ts`](../tests/return-path.test.ts) — `returnTo` open-redirect validation.
- [`scripts/smoke.ts`](../scripts/smoke.ts) & [`scripts/hosted-smoke.ts`](../scripts/hosted-smoke.ts) — installs the `npm pack` tarball in a clean directory, verifies hosted OAuth redirects and origin rejections, and runs a full Chromium Playwright pass with zero external network requests.
