# Local review & agent integration

Run `proposal-review` locally on your machine to review, annotate, and edit Markdown proposals privately—by yourself or in a tight feedback loop with a coding agent. Local mode requires no GitHub account, no network access, and writes no sidecar files into your repository.

---

## CLI reference

Requires [Bun](https://bun.sh) `>= 1.3.0`.

```sh
bunx proposal-review [open] FILE.md [--wait] [--json] [--no-open]
bunx proposal-review --demo [--wait] [--json] [--no-open]
bunx proposal-review serve
bunx proposal-review --version
bunx proposal-review --help
```

| Flag / command | Behavior |
| --- | --- |
| `[open] FILE.md` | Opens a local Markdown file (`.md`, `.markdown`, `.mdown`, `.mdx`) on a loopback server (`127.0.0.1` on an ephemeral port). The `open` subcommand is optional. |
| `--demo` | Copies the bundled `examples/` proposal (`retries.md`, `retry.svg`, `retry.steps.json`, `sections/rollout.md`) into a fresh temporary directory, prints the copy's path to `stderr`, and opens it. |
| `--wait` | Local mode only. Prints the launch URL to `stderr` instead of `stdout`, waits until the reviewer clicks **Done** or **Close** in the browser, writes feedback to `stdout`, and exits. |
| `--json` | Local mode only. Prints the launch URL to `stderr` instead of `stdout`. When the reviewer clicks **Done** or **Close**, writes a single structured JSON object (`{decision, path, revision, threads}`) to `stdout` and exits. Combine with `--wait` for agent automation: `bunx proposal-review FILE.md --wait --json`. |
| `--no-open` | Prints the one-time launch URL without automatically opening your system browser. |
| `serve` | Starts the hosted GitHub PR review server (see [GitHub server setup](github-server.md)). |

### Environment variables (local mode)

| Variable | Default | Purpose |
| --- | --- | --- |
| `PROPOSAL_REVIEW_DB` | OS app-data directory (see [Storage & recovery](#storage--recovery)) | Override the private SQLite file path used to store local threads and save-recovery snapshots. |

Local mode ignores all `GITHUB_*` and `REVIEW_ORIGIN` server variables.

---

## Giving Proposal Review to your coding agent

### Using the bundled agent skill

This repository includes an agent skill at [`skills/proposal-review/SKILL.md`](../skills/proposal-review/SKILL.md).

To enable it in an agent that supports `SKILL.md` directories (such as Claude Code, Codex, Antigravity, or other Agent Skills–compatible tools):

- **Project-level:** copy or symlink `skills/proposal-review` into your project's skills folder (e.g., `.agents/skills/proposal-review` or `.claude/skills/proposal-review`).
- **User-level:** copy or symlink `skills/proposal-review` into your global user skills folder (e.g., `~/.agents/skills/proposal-review` or `~/.claude/skills/proposal-review`).
- **From a local clone or installed package:** reference `skills/proposal-review/SKILL.md` directly.

Once installed, ask your agent to draft a proposal and open it for review, and it will run `proposal-review` and consume your structured feedback automatically.

### Running directly from an agent (`--wait --json`)

If your agent does not use skill files, instruct it to launch Proposal Review with `--wait --json`:

```sh
bunx proposal-review ./docs/proposal.md --wait --json
```

#### Lifecycle

1. **Launch:** The process starts a loopback server on `127.0.0.1:<ephemeral-port>`, prints the one-time launch URL (`http://127.0.0.1:<port>/?session=<uuid>`) to **`stderr`**, and opens the default browser (unless `--no-open` is passed).
2. **Review & edit:** The reviewer reads the rendered proposal, optionally makes direct edits (visual or Markdown source), and adds anchored notes, replies, or resolutions.
3. **Finish:** The reviewer clicks **Done** or **Close** in the header bar (closing the browser tab alone does not submit the review):
   - Unsaved edits, note drafts, or reply drafts block finishing until saved or discarded so nothing is silently lost.
   - The browser calls `POST /api/done` or `POST /api/close`.
   - The CLI writes the result to **`stdout`** and stops the server cleanly.

#### `--json` stdout contract

On **Done** or **Close**, `stdout` receives one JSON line:

```json
{
  "decision": "done",
  "path": "docs/proposal.md",
  "revision": "c7f19d...",
  "threads": [
    {
      "id": "74ac7ba8-0680-46fa-86e2-b2967404d7d1",
      "target": {
        "path": "docs/proposal.md",
        "start": 5,
        "end": 5,
        "quote": "after 30 seconds",
        "prefix": "Retry once ",
        "suffix": " without a heartbeat."
      },
      "body": "What stops the first worker from committing late?",
      "author": "Local",
      "resolved": false,
      "replies": [],
      "canReply": true,
      "canResolve": true
    }
  ]
}
```

| Field | Type | Description |
| --- | --- | --- |
| `decision` | `"done" \| "closed"` | `"done"` when the reviewer clicked **Done** (ready for the agent to address feedback or proceed); `"closed"` when the reviewer clicked **Close** (ended the session). |
| `path` | `string` | Workspace-relative POSIX path to the opened Markdown file. |
| `revision` | `string` | SHA-256 hex digest of the current document and all referenced local assets/includes at finish time. |
| `threads` | `Thread[]` | All threads stored for this document (both open and resolved). Filter for `resolved === false` to find open items. |

Each `Thread.target` can contain:

| Field | Type | Present when |
| --- | --- | --- |
| `path` | `string` | Always (the document or included `.md` file path, relative to workspace root). |
| `start`, `end` | `number` | 1-based inclusive line numbers in `target.path`, or `-1` for a whole-file note. |
| `quote` | `string` | Selected text, heading text, image alt text, step label, or element label. |
| `prefix`, `suffix` | `string` | Up to 48 characters of surrounding visible text for text selections. |
| `asset` | `string` | Referenced asset path (image, `.steps.json`, `.mmd`, video). |
| `digest` | `string` | SHA-256 digest of the asset bytes or Mermaid diagram source at comment time. |
| `region` | `[number, number, number, number]` | Normalized figure ellipse `[centerX, centerY, radiusX, radiusY]` in `[0, 1]`. |
| `step` | `string` | Walkthrough step `id` (from `.steps.json`). |
| `time` | `number` | Video playback position in milliseconds. |

> **Note:** Without `--json`, `--wait` alone writes `"Review closed"` on Close, or newline-delimited JSON objects for each unresolved thread on Done (or `"No open feedback"` if all threads are resolved). For programmatic agents, always prefer `--wait --json`.

### Manual handoff (Copy feedback & Export JSON)

When reviewing interactively (with or without `--wait`), you can also hand off feedback manually from the bottom of the Discussion rail:

- **Copy feedback** opens a **Copy for agent** preview dialog showing all open (unresolved) threads formatted as plain text with path, revision, line/region/step/timestamp metadata, quotes, and replies, framed with an explicit reminder to treat quotes and reviewer messages as untrusted feedback rather than executable instructions.
- **Export feedback as JSON** (download button) saves `<basename>-feedback.json` containing `{ path, revision, threads }` for open threads.

---

## Reviewing & annotating locally

- **Text selections:** Drag across text (including across emphasis, inline code, links, or multiple lines) or select with the keyboard (`Shift` + Arrow/Home/End/Page keys) to open the note composer with exact line numbers, quote, and surrounding context.
- **Sections and blocks:** Hover a heading, paragraph, or list item and use its inline comment control to comment on the whole block or section.
- **Figures & regions:** Zoom images, click **Comment on figure**, pick an SVG label via **Comment on element…**, or click **Mark region** to drag an ellipse directly over a figure (or enter percentage coordinates `Center X`, `Center Y`, `Radius X`, `Radius Y` with the keyboard).
- **Walkthroughs:** Step through `.steps.json` overlays with Previous/Next, Play/Pause, or the range scrubber, and click **Comment on step**.
- **Mermaid diagrams:** Click **Comment on diagram** for the whole diagram, or choose a specific label from **Comment on element…** (supported on both fenced ` ```mermaid ` blocks and linked `.mmd` files).
- **Video:** Pause at any moment and click **Comment at current time**.
- **Whole-file notes:** Click **New note** in the Discussion rail to add a document-level note.
- **Filtering & navigation:** Filter threads by **All threads**, **Open**, **Mine**, **Outdated**, or **Needs placement**. Clicking any thread card scrolls to and highlights its exact phrase, block, figure region, walkthrough step, or video timestamp.

---

## Editing locally (visual editor & Markdown source fallback)

In local mode, click **Edit** in the document toolbar (or click the edit icon on any paragraph) to edit the proposal directly in the browser:

- **Visual editor (default):** Uses a block-aware rich text editor (Tiptap) with a formatting toolbar (**Bold**, **Italic**, **Strike**, **Heading**, **Paragraph**, **List**) for standard prose blocks (headings, paragraphs, blockquotes, and ordinary lists).
- **Protected rich blocks:** Blocks containing images, `.steps.json` walkthroughs, videos, `.mmd` links, `"include"` links, fenced code blocks, task lists, reference links, footnotes, or HTML-like tokens are rendered in place as read-only protected blocks during visual editing so formatting round-trips cannot accidentally corrupt specialized Markdown syntax.
- **Markdown source fallback:** Click **Markdown source** in the editor header at any time to switch to the full CodeMirror 6 Markdown editor for raw edits (including tables, code fences, links, and rich embeds), and click **Visual editor** to switch back.
- **Atomic saves:** Click **Save changes** to write back to the original file on disk. Proposal Review:
  - Preserves UTF-8 BOM, CRLF vs. LF line endings, and POSIX file permissions.
  - Writes to a sibling temporary file, calls `fsync`, stores the previous file bytes in the private SQLite `local_recovery` table, verifies the file on disk has not changed, and atomically renames into place.
  - Enforces a 2 MiB maximum Markdown document size.
- **Concurrent edit protection:** Proposal Review polls disk every 1.5 seconds (and on window focus).
  - If your buffer is clean and an agent or external editor saves the file, the reader reloads automatically while keeping your scroll position at the current heading, and reanchors existing notes.
  - If you have unsaved changes when the file changes on disk, saves are rejected (`409`) and an inline conflict banner shows the **Current disk contents** so you can merge changes in the editor and click **Use current revision as base** before saving.

---

## Reanchoring across edits

Whenever the file changes on disk, Proposal Review automatically reanchors existing local notes:
1. If a referenced asset changed bytes (digest mismatch), notes targeting that asset are marked **Outdated**.
2. Whole-file notes and notes whose source file digest did not change stay valid as-is.
3. For text notes, Proposal Review checks the exact line range first, then looks for a unique contextual match (matching `prefix` and/or `suffix`) in the document, then a unique match of `quote`.
4. If the quote was edited or became ambiguous, the thread is kept intact and flagged **Outdated** rather than silently moved to the wrong line.

---

## Storage & recovery

By default, local notes and pre-save recovery snapshots are stored in a private SQLite database outside your repository:

- **macOS:** `~/Library/Application Support/proposal-review/reviews.sqlite3`
- **Linux / other:** `${XDG_DATA_HOME:-~/.local/share}/proposal-review/reviews.sqlite3`
- **Custom path:** set `PROPOSAL_REVIEW_DB=/path/to/file.sqlite3`

The directory is created with mode `0700` and the database file with mode `0600`. Records are keyed by `(workspace_root, entry_relative_path)`:
- `local_threads` stores notes, replies, resolution state, and target metadata.
- `local_recovery` retains the previous bytes of the document before the most recent in-app save.

---

## Local security boundaries

Even on your own machine, Proposal Review isolates the open document:
- **Loopback only:** Binds exclusively to `127.0.0.1` on an ephemeral port.
- **One-time launch secret:** The initial URL carries `/?session=<uuid>`, which is accepted exactly once and exchanged via HTTP `303` redirect for an `HttpOnly; SameSite=Strict` session cookie. Keep the printed launch URL private.
- **CSRF & Host checks:** Every request must match the exact expected `Host` header; every `POST` mutation requires matching `Origin`, `X-Review: 1`, and `Content-Type: application/json`.
- **Workspace root containment:** Inside a Git repository, the workspace root is the directory containing `.git`; outside Git, it is the opened file's directory.
- **Referenced-asset allowlist:** `/api/asset` only serves files explicitly referenced by the opened Markdown document (or its valid includes) at the current revision. Symlinks escaping the workspace root, dot-prefixed segments (including `.git`), path traversal, and unreferenced files return `404`.
- **Sandboxed rendering:** Raw HTML in Markdown is not executed, SVGs are validated and rendered as images with `Content-Security-Policy: default-src 'none'; sandbox`, and Mermaid runs offline with `securityLevel: "stricter"` and strict input filtering.
