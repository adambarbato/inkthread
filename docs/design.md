# Inkthread — Original Design Record

> **Historical design record.** This document captures the original product decision, research notes, and delivery plan that motivated `inkthread` (originally prototyped as `proposal-review`). For current shipped behavior and setup instructions, see the [README](../README.md), [Local review & agent integration](local-and-agents.md), [Rich Markdown authoring](authoring.md), [GitHub server setup](github-server.md), and [Protocol & API reference](protocol.md).

**Decision requested** · Test a shared Markdown reader for local drafting and GitHub / GitHub Enterprise Server (GHES) review. Fund the first three days to prove comment placement and evaluate reuse before building the rest.

An author changes a timeout in a text editor. A reviewer selects **after 30 seconds** in the rendered paragraph, circles the retry step in a diagram, and asks what happens if two workers finish. A teammate replies from GitHub. The author copies both open questions with their exact context into a coding agent. Nobody has to maintain a second copy of the proposal.

Start with the [example proposal](../examples/retries.md). It doubles as the first acceptance test. The [review protocol](protocol.md) specifies what survives an edit, a push, or a missing renderer.

## Product decision

**Reviewers open a link.** The author pastes a **Read interactive proposal** link into the PR description. For example, `https://review.example.corp/engineering/jobs/pull/42?file=docs/retries.md` opens that document at the current PR head. The first visit offers **Sign in with GitHub** and returns to the same document. A reviewer can play a diagram, select a sentence and post a comment under their own name without installing software, cloning a repo, opening a terminal or handling a token. A **View on GitHub** link returns to the native thread.

**Authors work locally.** A Bun executable opens the same reader on loopback with editing enabled. Authors can launch it from an agent or run `inkthread open docs/retries.md`. Save private notes outside the checkout and copy feedback offline. Once a PR exists, paste its URL into the reader and choose **Copy review link**. No build or deployment per proposal.

[View the deployment, sign-in and interactive permission diagrams](auth.html) in a browser.

**One shared deployment.** An administrator runs a Bun/TypeScript service and registers a GitHub App once (on GitHub.com or GHES). The service handles sign-in and reads private files on behalf of each reviewer. GitHub owns posted threads, replies and resolution. A browser extension remains an optional future shortcut for frequent reviewers; the link works without it.

**GHES is a launch requirement.** The [GitHub server deployment and compatibility plan](github-server.md) gates every PR feature on the installed appliance as well as GitHub.com. Bundle all dependencies for internal distribution. No runtime dependency on GitHub.com (when configured for GHES), public CDNs or hosted AI.

## What existing tools cover

| Existing option | What to use or test | What still needs proving |
| --- | --- | --- |
| GitHub alone | [Relative image paths](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax), [SVG uploads](https://github.blog/changelog/2022-01-21-allow-to-upload-svg-files-to-markdown/) and [Mermaid fences](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams) cover many figures. | [GitHub sanitizes HTML](https://github.com/github/markup). A referenced SVG image is different from pasting live SVG markup or running a widget. Test each target PR view separately. |
| [Plannotator](https://github.com/backnotprop/plannotator) | Evaluate local annotation, agent feedback and PR mode with a custom hostname. | Can a reviewer select a phrase or a figure region in the rendered proposal and recover it from a native thread on a second machine? |
| [Markdown PR Viewer](https://github.com/FrankLedo/markdown-pr-viewer) | Browser app with a development CLI and a self-hosting option. Its MIT-licensed TypeScript viewer already renders head Markdown, maps lines to blocks and writes GitHub threads. | Test extracting its thread UI and API logic behind the GHES service. Nearest-block placement alone cannot distinguish two phrases on one line. |
| [Markdown PR Comments](https://github.com/chienyuanchang/rich-diff-comments) | Try this MIT-licensed extension for immediate review directly in GitHub Preview. It already handles comments and navigation. | Test whether the team's documents work with GitHub's renderer. Depending on its DOM would couple local and custom media support to a page we don't control. |

Treat these tools as references and potential sources of reusable code. The acceptance test requires a plain browser link, private GitHub/GHES access, our own rich renderer and an offline authoring mode.

## What people see

The document takes the center. A collapsible outline on the left lists headings and files. A right rail lists threads in reading order, with filters for open, mine, outdated and needs placement. On narrow screens it collapses into a drawer. Selecting a card scrolls to and highlights its target.

1. **Read or edit locally.** Edit prose visually or switch to Markdown source. Save explicitly. External saves refresh a clean buffer while preserving the visible heading. A dirty buffer displays the current disk version and preserves both versions for explicit merge.
2. **Point.** Select text across bold, links or paragraphs, comment on a heading or block, drag an ellipse over a figure (or adjust coordinates by keyboard), select a walkthrough step, note a Mermaid diagram/element, or pause a video and comment at its timestamp.
3. **Review.** Open a PR, choose a changed document and read the head revision. Navigate changed hunks and inspect the raw diff patch. A revision notice warns of new pushes.
4. **Send deliberately.** Local notes persist privately in SQLite; hand off to an agent via `--wait --json`, **Copy feedback**, or **Export JSON**. In PR mode, show the account, repository, revision, and placement before **Post to GitHub**. Each post is immediate. Leave formal approval and request-changes reviews in GitHub. A private local note never becomes a PR comment automatically.

## Authoring contract

Keep one UTF-8 GitHub Flavored Markdown file plus relative assets. No front matter, JSX, build step, or IDs on ordinary paragraphs. Preserve source bytes outside intentional edits. Tell an agent to put every decision, important value and conclusion in prose, then add optional visual detail.

| Author writes | Reader adds | GitHub fallback |
| --- | --- | --- |
| Standard image syntax for PNG, JPEG, WebP, GIF or SVG | Zoom, region comments and a caption from alt text | Same referenced image and nearby prose |
| Mermaid fence or `.mmd` link | Bundled Mermaid renderer with diagram and element comments | Native Mermaid where supported, otherwise source |
| Ordinary relative link to a supported MP4 or WebM | Inline controls, timestamp notes, optional same-stem WebVTT captions | Playable or downloadable link plus transcript |
| Ordinary link to a small `.steps.json` file | Step through named regions, animate the focus ring, pause or scrub, comment on a step | Static figure, prose and a link to the data |
| Relative `.md` link with title `"include"` | Inline expansion with path-accurate comments | Working link to the referenced Markdown file |

Arbitrary HTML, MDX execution, remote embeds and repository JavaScript are intentionally outside scope because they would let a PR author supply code to a credentialed review surface. See [Rich Markdown authoring](authoring.md) for current details and limits.

## Implementation boundaries

Use **Bun and TypeScript** throughout (`Bun.serve`, `bun:sqlite`, `bun test`, `tsc --noEmit`), React + Vite for the client, `unified` + `remark-parse` + `remark-gfm` for GFM parsing, Tiptap for visual prose editing, and CodeMirror 6 for Markdown source editing.

| Boundary | Responsibility |
| --- | --- |
| Local files & snapshot core (`src/local-files.ts`) | Parse snapshots, validate paths/media, compute snapshot digests, and reanchor moved targets. |
| Reader (`web/Reader.tsx`, `web/main.tsx`, `web/uiEditor.tsx`) | Render GFM and rich media, track selections, draw overlays, edit locally, and drive threads. |
| Local adapter (`src/local.ts`) | Protect concurrent edits, serve referenced assets, persist private notes in SQLite, and support local session finish (`--wait --json`). No GitHub dependency. |
| GitHub service (`src/github*.ts`) | Server-side OAuth and fetch with the reviewer's user token for GitHub.com or GHES. Read pinned blobs and patches, reconcile threads and publish explicit actions. No local file access. |

## Original delivery plan

| Phase | Effort | Exit test |
| --- | --- | --- |
| 0 · Prove the risky parts | 2–3 days | Verify the target host, version and policy. Prototype one selection through GitHub and back. |
| 1 · Browser review | 5–8 days | Deploy the Bun service. A nontechnical reviewer opens a link in a clean browser, signs in, sees a private relative SVG and posts a quote under their own account. |
| 2 · Local writing | 4–6 days | Open the example offline, edit without reformatting, quote across emphasis, restart, export feedback, then handle an agent save without losing a draft. |
| 3 · GitHub round trip | 5–8 days | Two accounts read, post, reply and resolve across GitHub and the reader. Cover file fallback, stale head, hidden metadata removal, pagination and read-only access. |
| 4 · Rich review | 6–9 days | Ship nested Markdown includes, SVG, Mermaid, video and `.steps.json` walkthroughs with region and step notes. |
| 5 · Optional overlay *(future)* | 3–5 days | Optional browser extension launching the review link from a PR page. |
