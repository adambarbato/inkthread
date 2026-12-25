# Rich Markdown authoring

Proposal Review is designed around a simple contract: **keep one plain UTF-8 GitHub Flavored Markdown file plus relative assets in your repository.** No front matter, no MDX, no build step, and no separate publishing pipeline. Everything you add enhances the experience inside Proposal Review while degrading cleanly to ordinary Markdown on GitHub.

See [`examples/retries.md`](../examples/retries.md) for a complete working example.

---

## Core authoring principles

1. **Put decisions and key numbers in prose.** Diagrams, walkthroughs, and videos clarify structure and flow, but anyone reading natively on GitHub (or an agent reading the file) should still be able to follow every decision from the text.
2. **Use relative paths.** Resolve every image, walkthrough, diagram, video, and include relative to the Markdown file that references it.
3. **Stay inside the repository (or document folder).**
   - Inside a Git repo, paths must stay within the repository root.
   - Outside Git (in local mode), paths must stay within the opened file's directory tree.
   - Paths escaping the root (`../` past root), absolute URLs for embedded assets, Windows separators (`\`), `.git` paths, symlinks escaping the root, encoded path separators (`%2f`, `%5c`), and double-encoded paths are rejected.

---

## Standard Markdown (GFM)

Proposal Review parses GitHub Flavored Markdown via `unified`, `remark-parse`, and `remark-gfm`, including:
- Headings (`h1`–`h6`, automatically populated in the left-hand outline)
- Emphasis, strikethrough, inline code, links, autolinks, blockquotes
- Ordered, unordered, and task lists
- Tables and fenced code blocks

External links (`https://`, `http://`, `mailto:`) open in a new tab with `rel="noreferrer noopener"` and never auto-load resources.

---

## Images and SVG figures

Use standard Markdown image syntax with a relative path:

```md
![A missed heartbeat expires the old lease before the queue dispatches a retry.](retry.svg)
```

### Supported formats & limits

| Extension | MIME type | Local limit | Hosted limit |
| --- | --- | --- | --- |
| `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif` | `image/*` | 16 MiB | 10 MiB |
| `.svg` | `image/svg+xml` | 16 MiB | 5 MiB |

### What Proposal Review adds
- Displays alt text as a figure caption.
- **Zoom / Reset zoom** control for detailed diagrams.
- **Comment on figure** (anchors to the image embed line + asset SHA-256 digest).
- **Comment on element…** (for SVGs up to 512 KiB) — parses the SVG as inert XML and lists its text labels so reviewers can attach notes directly to a named SVG element.
- **Mark region** — drag an ellipse across the image, or enter normalized percentage values (**Center X**, **Center Y**, **Radius X**, **Radius Y**) using the keyboard. Coordinates are stored as `[centerX, centerY, radiusX, radiusY]` fractions in `[0, 1]`.

### SVG security validation
SVGs are rendered strictly inside `<img>` elements (never inline DOM) and served with a sandboxed CSP (`default-src 'none'; sandbox`). Before serving, Proposal Review rejects SVGs containing:
- `<script>` or `<foreignObject>` elements
- Inline event handler attributes (`on*=`)
- `javascript:`, `vbscript:`, or `data:text/html` URIs
- External references (`http://`, `https://`, `//`, `@import`) or XML entities/DOCTYPE/stylesheets (in local validation)

If an SVG fails validation, the surrounding proposal remains readable and the figure displays an unavailable status.

### GitHub fallback
Standard Markdown images render natively in GitHub PRs and file views.

---

## Interactive walkthroughs (`.steps.json`)

Link to a `.steps.json` file with an ordinary Markdown link to turn a static figure into a guided, step-by-step walkthrough:

```md
[Step through the retry](retry.steps.json)
```

### Schema (`version: 1`)

Example from [`examples/retry.steps.json`](../examples/retry.steps.json):

```json
{
  "version": 1,
  "image": "retry.svg",
  "steps": [
    {
      "id": "timeout",
      "label": "Wait for 30 seconds without a heartbeat.",
      "rect": [0.02, 0.20, 0.27, 0.60]
    },
    {
      "id": "lease",
      "label": "Invalidate the original lease before dispatch.",
      "rect": [0.36, 0.20, 0.28, 0.60]
    },
    {
      "id": "retry",
      "label": "Dispatch once with the new lease.",
      "rect": [0.63, 0.20, 0.35, 0.60]
    }
  ]
}
```

### Validation rules
- `version`: must be `1`.
- `image`: relative path to a supported image file (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`). In local mode, the image must be a sibling in the same directory as the `.steps.json` file.
- `steps`: array of **1 to 100** step objects:
  - `id`: unique string matching `/^[\w.-]{1,80}$/`.
  - `label`: non-empty plain-text string up to 300 characters.
  - `rect`: `[left, top, width, height]` as numbers in `[0, 1]`, where `width > 0`, `height > 0`, `left + width <= 1`, and `top + height <= 1`.
- Manifest file size limit: 64 KiB in the reader (128 KiB local / 2 MiB hosted server cap).

### What Proposal Review adds
- Renders the image with a focus highlight ring at the active step's `rect`.
- Provides **Previous**, **Next**, a step slider (`1 / N`), and **Play / Pause** (advances every 1.8 seconds).
- **Comment on step** captures the step `id`, `label`, and manifest digest. Selecting the thread later jumps straight back to that step.

### GitHub fallback
On GitHub, the link opens the JSON file alongside your static figure and prose.

---

## Mermaid diagrams

Write diagrams inline using a fenced `mermaid` code block:

````md
```mermaid
flowchart LR
  WorkerA[Original worker] -->|Missed heartbeat| Queue
  Queue -->|Invalidate old lease| LeaseStore[(Lease store)]
  Queue -->|New lease| WorkerB[Replacement worker]
```
````

Or keep the diagram in a separate relative `.mmd` file and link to it:

```md
[View retry sequence](figures/retry-sequence.mmd)
```

### Supported diagram types

Mermaid is bundled locally (works completely offline) and allows these diagram declarations:
`flowchart`, `graph`, `sequenceDiagram`, `classDiagram`, `stateDiagram`, `stateDiagram-v2`, `erDiagram`, `gantt`, `pie`, `journey`, `mindmap`, `timeline`, `quadrantChart`, `requirementDiagram`, `gitGraph`, `xychart-beta`.

### Security & rendering limits
Mermaid runs with `securityLevel: "stricter"` and enforces:
- Maximum diagram source size: **20,000 characters** (24 KiB read limit for `.mmd` files)
- Maximum edges: **250**
- Render timeout: **5 seconds**
- Disallowed constructs (to prevent XSS, author config overrides, or external loads):
  - `%%{ ... }%%` directives and `---` YAML frontmatter blocks
  - `click` callbacks
  - Raw HTML tags (`<`)
  - `href=`, `src=`, `url(...)`, `icon:`, `img:`

If a diagram fails validation or rendering, Proposal Review shows a fallback message with the raw Mermaid source so nothing is lost.

### Diagram & element notes
Reviewers can click **Comment on diagram** to comment on the whole diagram, or use the **Comment on element…** picker to attach a note to a specific rendered diagram label (parsed safely from the rendered SVG as inert XML, up to 250 labels, with duplicate labels disambiguated as `Label (#N)`). Whole-diagram comments record the source or asset SHA-256 digest; linked `.mmd` element comments also record the asset path and digest.

### GitHub fallback
Fenced `mermaid` blocks render natively on GitHub.com and modern GHES versions; `.mmd` links open the source file on GitHub.

---

## Video and captions

Link to a relative `.mp4` or `.webm` file with an ordinary Markdown link:

```md
[Watch failover demo](media/failover.mp4)
```

### Captions
Place a WebVTT captions file with the **same stem** next to the video (for example `media/failover.vtt` beside `media/failover.mp4`). Proposal Review checks for the `.vtt` file automatically and attaches a `<track kind="captions">` element when present.

### What Proposal Review adds
- Inline HTML5 `<video>` player with byte-range (`Accept-Ranges: bytes` / `206 Partial Content`) support in local mode.
- **Comment at current time** pauses playback and records the exact timestamp in milliseconds (`target.time`). Clicking the resulting thread seeks and pauses the video at that timestamp.
- Size limits: up to 128 MiB snapshot budget in local mode; up to 50 MiB per video in hosted GitHub mode.

### GitHub fallback
Renders as a normal clickable/downloadable repository link on GitHub. Include a short summary or transcript in prose.

---

## Modular Markdown includes

Split long proposals across multiple Markdown files by giving a relative Markdown link the exact title `"include"`:

```md
[Read the rollout checks](sections/rollout.md "include")
```

An ordinary link to another `.md` file *without* the `"include"` title stays a clickable navigation link (in hosted PR mode it opens that file if it's in the PR; in local mode it scrolls to it if already included, or notifies you to open it in its own local session).

### Rules & limits
- **Relative path resolution:** Links and assets inside an included file resolve relative to **that included file's directory** (for example, `../retry.steps.json` inside `examples/sections/rollout.md`).
- **Maximum depth:** 5 nested include levels.
- **Maximum files:** 50 distinct files per document graph.
- **Byte bounds:** 250 KiB per included Markdown file and 1 MB total expanded included Markdown in the reader (4 × 2 MiB total Markdown budget in local snapshots).
- **Cycle protection:** Circular includes on the active chain are detected and displayed as a link with a `"Circular include"` notice rather than looping.
- **Anchoring:** Comments made on text or media inside an included file automatically record the included file's repository-relative path and line numbers.

### GitHub fallback
On GitHub, `[Read the rollout checks](sections/rollout.md "include")` is a standard clickable link to the sub-document.

---

## Intentionally excluded features

To keep the review surface safe for private repositories and credentialed GitHub sessions, Proposal Review intentionally does **not** support:
- Raw HTML execution inside Markdown
- Remote images (`https://...`), external embeds, or iframes
- MDX, inline JavaScript, or repository-supplied interactive widgets
- External fonts or CDN scripts

Blocked or invalid assets render as safe descriptive placeholders without breaking the surrounding document.
