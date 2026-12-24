# Proposal Review

**Decision requested** · Test a shared Markdown reader for local drafting and on-premises GitHub Enterprise Server (GHES) review. Fund the first three days to prove comment placement and evaluate reuse before building the rest.

An author changes a timeout in a text editor. A reviewer selects **after 30 seconds** in the rendered paragraph, circles the retry step in a diagram, and asks what happens if two workers finish. A teammate replies from GitHub. The author copies both open questions with their exact context into a coding agent. Nobody has to maintain a second copy of the proposal.

Start with the [example proposal](examples/retries.md). It doubles as the first acceptance test. The [review protocol](protocol.md) specifies what survives an edit, a push, or a missing renderer.

## Product decision

**Reviewers open a link.** The author pastes a **Read interactive proposal** link into the GHES PR description. For example, `https://review.example.corp/engineering/jobs/pull/42?file=docs/retries.md` opens that document at the current PR head. The first visit offers **Sign in with GitHub Enterprise** and returns to the same document. A reviewer can play a diagram, select a sentence and post a comment under their own name without installing software, cloning a repo, opening a terminal or handling a token. A **View on GitHub** link returns to the native thread.

**Authors work locally.** A Bun executable opens the same reader on loopback with editing enabled. Authors can launch it from an agent or run `proposal-review open docs/retries.md`. Save private notes outside the checkout and copy feedback offline. Once a PR exists, paste its URL into the internal reader and choose **Copy review link**. No build or deployment per proposal.

[View the deployment, sign-in and interactive permission diagrams](auth.html) in a browser.

**One shared deployment.** IT runs a Bun/TypeScript service inside the network and registers a GHES GitHub App once. The service handles sign-in and reads private files on behalf of each reviewer. GitHub owns posted threads, replies and resolution. The browser extension is an optional shortcut for frequent reviewers. The link works without it. This document records the original design and roadmap. See the [README](README.md) for shipped behavior.

**GHES is a launch requirement.** The [enterprise deployment and compatibility plan](enterprise.md) gates every PR feature on the installed appliance. Bundle all dependencies for internal distribution. No runtime dependency on GitHub.com, public CDNs or hosted AI.

The main dependency is approval for internal hosting and app registration. Confirm both before building the hosted reader. If either is blocked, keep local authoring usable and report the blocker to zero-install review.

## What existing tools cover

The authoring links below describe GitHub.com. Verify rendering and tool support against the appliance with synthetic data before using any company content.

| Existing option | What to use or test | What still needs proving |
| --- | --- | --- |
| GitHub alone | [Relative image paths](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax), [SVG uploads](https://github.blog/changelog/2022-01-21-allow-to-upload-svg-files-to-markdown/) and [Mermaid fences](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams) cover many figures. | [GitHub sanitizes HTML](https://github.com/github/markup). A referenced SVG image is different from pasting live SVG markup or running a widget. Test each target PR view separately. |
| [Plannotator](https://github.com/backnotprop/plannotator) | Evaluate local annotation, agent feedback and PR mode with a custom hostname. | Can a reviewer select a phrase or a figure region in the rendered proposal and recover it from a native thread on a second machine? |
| [Markdown PR Viewer](https://github.com/FrankLedo/markdown-pr-viewer) | Browser app with a development CLI and a self-hosting option. Its MIT-licensed TypeScript viewer already renders head Markdown, maps lines to blocks and writes GitHub threads. | Test extracting its thread UI and API logic behind the GHES service. Nearest-block placement alone cannot distinguish two phrases on one line. |
| [Markdown PR Comments](https://github.com/chienyuanchang/rich-diff-comments) | Try this MIT-licensed extension for immediate review directly in GitHub Preview. It already handles comments and navigation. | Test whether the team's documents work with GitHub's renderer. Depending on its DOM would couple local and custom media support to a page we don't control. |

Treat these tools as references and potential sources of reusable code. The acceptance test requires a plain browser link, private GHES access, our own rich renderer and an offline authoring mode. Test the viewer’s thread components independently. Preserve license notices for reused modules.

## What people see

The document takes the center. A collapsible outline on the left lists headings and counts of changes. A right rail lists threads in reading order, with filters for open, mine, outdated and unplaced. On narrow screens it becomes a drawer. Selecting a card scrolls to and highlights its target. Selecting a highlight focuses the card. Overlaps open a chooser.

1. **Read or edit locally.** Click a paragraph's pencil to open the source at that paragraph. Preview updates as you type. Save explicitly. External saves refresh a clean buffer while preserving the visible heading. A dirty buffer opens a compare view and preserves both versions.
2. **Point.** Select text across bold, links or paragraphs and choose Comment. A heading menu targets the section. Drag an ellipse over a figure, select a named step, or pause a video and comment at its timestamp. Show the captured quote or figure label before saving. Keyboard users can choose a block, describe a region and adjust coordinates without dragging.
3. **Review.** Open a PR, choose a changed document and read the head revision. Tint changed blocks, offer next/previous change, and expand removed text from the patch in place. Show the raw diff beside ambiguous changes. Deleted-only comments open on the old side. A persistent revision badge warns of new pushes.
4. **Send deliberately.** Local notes auto-save. Copy open feedback, export JSON, or leave it for later. In PR mode, show the account, repository, revision, exact public-to-the-repo body and placement before Post. Each post is immediate. Leave formal approval and request-changes reviews in GitHub. A private local note never becomes a PR comment automatically.

## Authoring contract

Keep one UTF-8 GitHub Flavored Markdown file plus relative assets. No front matter, JSX, build step, or IDs on ordinary paragraphs. Preserve source bytes outside intentional edits. Tell an agent to put every decision, important value and conclusion in prose, then add optional visual detail.

| Author writes | Reader adds | GitHub fallback |
| --- | --- | --- |
| Standard image syntax for PNG, JPEG, WebP, GIF or SVG | Zoom, region comments and a caption from alt text | Same referenced image and nearby prose |
| Mermaid fence | Packaged Mermaid renderer with diagram-level comments | Native Mermaid where supported, otherwise source |
| Ordinary relative link to a supported MP4 or WebM | Inline controls, timestamp notes, optional same-stem WebVTT captions | Playable or downloadable link plus transcript |
| Ordinary link to a small `.steps.json` file after a figure | Step through named regions, animate the focus ring, pause or scrub, comment on a step | Static figure, prose and a link to the data |

The first interactive element is a [diagram walkthrough](examples/retry.steps.json). Version 1 requires a sibling image, unique step IDs, plain-text labels and a rectangle per step. Each rectangle gives left, top, width and height as fractions of the image, measured from the upper left. Reject out-of-bounds rectangles. It exercises animation, interaction and precise feedback with a small data format. Follow with a parameter slider and chart only if a real proposal needs one. Treat other files as links. Arbitrary HTML, MDX execution, remote embeds and repository JavaScript are outside the initial scope. They would let a PR author supply code to a credentialed review surface.

### Keep assets in separate files

The [example](examples/retries.md) already loads its figure and walkthrough from sibling files and links to [rollout checks](examples/sections/rollout.md) in a subdirectory. The following proposed syntax also works across directories, for a document in `docs/proposals/`.

```md
![Retry path](../figures/retry.svg)
[Play the walkthrough](../figures/retry.steps.json)
[Watch the demo](./media/demo.mp4)
[View sequence diagram](../figures/sequence.mmd)
[Include rollout details](./sections/rollout.md "include")
```

The reader renders the referenced files inline. An ordinary Markdown link to another document stays navigable unless its title is exactly `include`. GitHub still gets working links. See [resolution and comment ownership](protocol.md#relative-files) for nested files and revision handling.

## Implementation

Use **Bun and TypeScript** throughout. Organize a Bun workspace into `apps/review` (internal HTTPS service behind the company proxy), `apps/local` (loopback launcher), `packages/document` and `packages/reader`. Both servers use [Bun.serve](https://bun.sh/docs/runtime/http/server). Use [bun:sqlite](https://bun.sh/docs/runtime/sqlite) for local notes, `bun test` for shared fixtures and `tsc --noEmit` for strict type checking. Build the React + TypeScript client with Vite. Use TanStack Router for typed review links and TanStack Query for server data if needed. Keep OAuth and session handling in Bun. Load CodeMirror 6 only for local editing. Parse GitHub Flavored Markdown (GFM) with unified, remark-parse and remark-gfm, preserving [source positions](https://github.com/syntax-tree/unist). Test tables, task lists, autolinks and strikethrough in both modes.

| Boundary | Responsibility |
| --- | --- |
| Document core | Parse immutable snapshots, build text and source indexes, validate media definitions, generate anchors and report match confidence. Pure functions with fixture tests. |
| Reader | Render typed nodes, track browser selections, draw overlays, present diffs and threads. Receives data and explicit actions through a narrow adapter. |
| Local adapter | Watch one document, protect concurrent edits, serve referenced assets, persist private notes and produce agent exports. No GitHub dependency. |
| GHES service | Use server-side fetch with the reviewer's GHES user token. Read pinned blobs and patches, reconcile threads and publish explicit actions. No local file access. |
| Optional extension | On a user gesture, read the current PR URL with [activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) and open the internal review link. |

For a true overlay, prototype a browser side panel with a full-tab fallback for restricted sign-in or narrow layouts. Keep the GitHub page isolated from the reader and its session. No native messaging host or local helper.

## Delivery plan

Allow **22–34 engineering days** for the core and **3–5 additional days** for the optional overlay. This estimate is for one engineer, assuming approved internal hosting, one GHES instance, a same-repository PR and a Chromium pilot. Each phase ends in a usable result. Estimates exclude enterprise approval and store distribution.

| Phase | Effort | Exit test |
| --- | --- | --- |
| 0 · Prove the risky parts | 2–3 days | Verify the GHES host, version and policy. Run the exercise below with compatible tools. Prototype one selection through GitHub and back. Record bodies, API responses and gaps with synthetic data. Decide reuse, adapt or stop. |
| 1 · Browser review | 5–8 days | Deploy the internal Bun service. A nontechnical reviewer opens a link in a clean browser, signs in, sees a private relative SVG and posts a quote under their own account. Test denial and logout. |
| 2 · Local writing | 4–6 days | Open the example offline, edit a sentence without reformatting the file, quote across emphasis, restart, export feedback, then handle an agent save without losing a draft. |
| 3 · GitHub round trip | 5–8 days | Two accounts can read, post, reply and resolve across GitHub and the reader. Cover file fallback, stale head, hidden metadata removal, pagination and read-only access. |
| 4 · Rich review | 6–9 days | Test nested Markdown includes and external Mermaid sources. Ship SVG, Mermaid, video and the walkthrough with region and step notes. Verify zoom, keyboard use, reduced motion, asset replacement and malicious fixtures. |
| 5 · Optional overlay | 3–5 days | Launch from a private PR, navigate between PRs safely, dismiss to the original scroll position and survive denied extension permissions. |

**Pilot exercise.** In an approved GHES scratch repo, commit the example, then change only the timeout paragraph far from an unchanged section. Have a second reviewer select across emphasis, comment on the distant section, and mark the retry arrow. Reply from GitHub, move the paragraph, duplicate the phrase, replace the asset and push. Reopen with empty local state. Also run a local-only pass with networking disabled. Record time to first comment, source-view switches, lost drafts and incorrect placements.

**Release bar.** The installed GHES version must pass the [enterprise gates](enterprise.md). All posted discussions must be recoverable from GitHub alone. No silently misplaced annotations, overwritten edits or unrequested network calls in the fixture suite. Three pilot reviewers, including one who does not use developer tools, must each open a shared link, interact with a figure and comment without setup help or opening source. If they need to switch views, record which operation forced it before investing in the extension.

See the [implementation protocol and test cases](protocol.md) for the first engineering tasks.
