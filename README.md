# Proposal Review

**Decision requested** · Test a shared Markdown reader for local drafting and on-premises GitHub Enterprise Server (GHES) review. Fund the first three days to prove comment placement and evaluate reuse before building the rest.

An author changes a timeout in a text editor. A reviewer selects **after 30 seconds** in the rendered paragraph, circles the retry step in a diagram, and asks what happens if two workers finish. A teammate replies from GitHub. The author copies both open questions with their exact context into a coding agent. Nobody has to maintain a second copy of the proposal.

Start with the [example proposal](examples/retries.md). It doubles as the first acceptance test. The [review protocol](protocol.md) specifies what survives an edit, a push, or a missing renderer.

## Product decision

Build a local web app launched by a CLI. Give it two ways to open the same reader. The commands below describe the proposed interface. This repository contains the design and fixtures only.

```sh
proposal open docs/retries.md
proposal review https://git.example.corp/OWNER/REPO/pull/42
```

**Local** works offline. The file on disk is authoritative. Edit Markdown in a split source pane or an external editor. Save comments privately outside the checkout. Export selected feedback on demand.

**PR** requires access to the configured GHES host but no checkout. Read the exact revision under review, show changed passages in the full document, and publish selected comments as the signed-in reviewer. GitHub owns posted threads, replies and resolution. No bot, database service, Actions workflow or preview deployment is required.

**GitHub overlay** comes after the reader works. A Chromium toolbar action opens the same reader over a GitHub PR. Reviewers without the extension can use the CLI. Reviewers without either can still read the proposal, see the quoted context and participate in GitHub.

**GHES is a launch requirement.** The [enterprise deployment and compatibility plan](enterprise.md) gates every PR feature on the installed appliance. Bundle all dependencies for internal distribution. No runtime dependency on GitHub.com, public CDNs or hosted AI.

This assumes pilot reviewers can install a CLI and sign in with GitHub CLI. Test that assumption in the first three days. If company policy prevents it, prioritize an approved internal web deployment with per-user GHES GitHub App authorization for PR mode. That adds a service handling private content and needs a separate security decision. Local drafting remains independent.

## What existing tools cover

The authoring links below describe GitHub.com. Verify rendering and tool support against the appliance with synthetic data before using any company content.

| Existing option | What to use or test | What still needs proving |
| --- | --- | --- |
| GitHub alone | [Relative image paths](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax), [SVG uploads](https://github.blog/changelog/2022-01-21-allow-to-upload-svg-files-to-markdown/) and [Mermaid fences](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams) cover many figures. | [GitHub sanitizes HTML](https://github.com/github/markup). A referenced SVG image is different from pasting live SVG markup or running a widget. Test each target PR view separately. |
| [Plannotator](https://github.com/backnotprop/plannotator) | Evaluate local annotation, agent feedback and PR mode with a custom hostname. | Can a reviewer select a phrase or a figure region in the rendered proposal and recover it from a native thread on a second machine? |
| [Markdown PR Viewer](https://github.com/FrankLedo/markdown-pr-viewer) | First reuse candidate. Its MIT-licensed TypeScript viewer already renders head Markdown, maps lines to blocks and writes GitHub threads. | Test extracting its thread UI and API logic behind a local transport. Nearest-block placement alone cannot distinguish two phrases on one line. |
| [Markdown PR Comments](https://github.com/chienyuanchang/rich-diff-comments) | Try this MIT-licensed extension for immediate review directly in GitHub Preview. It already handles comments and navigation. | Test whether the team's documents work with GitHub's renderer. Depending on its DOM would couple local and custom media support to a page we don't control. |

These are findings from published documentation, with hands-on comparisons scheduled below. **Stop early** if Plannotator and an existing viewer together pass the team's review exercise. Ship a writing guide and a small feedback converter if that is the only gap. If custom work is necessary, reuse separable viewer modules after license and dependency review, preserve notices, and keep credentials out of the page.

## What people see

The document takes the center. A collapsible outline on the left lists headings and counts of changes. A right rail lists threads in reading order, with filters for open, mine, outdated and unplaced. On narrow screens it becomes a drawer. Selecting a card scrolls to and highlights its target. Selecting a highlight focuses the card. Overlaps open a chooser.

1. **Read or edit.** Click a paragraph's pencil to open the source at that paragraph. Preview updates as you type. Save explicitly. External saves refresh a clean buffer while preserving the visible heading. A dirty buffer opens a compare view and preserves both versions.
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

## Implementation

Use TypeScript with a Node CLI, React reader, CodeMirror 6 source editor and a shared Markdown parser. Prefer unified with remark-parse and remark-gfm for [source positions](https://github.com/syntax-tree/unist) unless the viewer spike demonstrates equivalent precision with markdown-it. Build the reader once for the loopback app and extension.

| Boundary | Responsibility |
| --- | --- |
| Document core | Parse immutable snapshots, build text and source indexes, validate media definitions, generate anchors and report match confidence. Pure functions with fixture tests. |
| Reader | Render typed nodes, track browser selections, draw overlays, present diffs and threads. Receives data and explicit actions through a narrow adapter. |
| Local adapter | Watch one document, protect concurrent edits, serve referenced assets, persist private notes and produce agent exports. No GitHub dependency. |
| GitHub adapter | Read pinned blobs and patches, reconcile thread IDs, validate proposed placement, post and refresh through authenticated GitHub CLI. No checkout or execution of PR files. |
| Extension | Use a user gesture and [activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) to recognize a PR URL. Inject only a full-window extension frame with a close action. An extension service worker talks to the CLI via [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). |

For the overlay, allow only the installed extension ID in the native host manifest. Validate the top-level tab and PR identity independently. Never accept arbitrary API routes, file paths or shell commands from page messages. Confirm writes in extension-controlled UI. If framing fails or GitHub navigation replaces the page, offer the same reader in an extension tab. Test media chunking over native messaging before promising large video playback there.

## Delivery plan

Planning estimate for one engineer, assuming one GHES instance, a same-repository PR and a Chromium pilot. Each phase ends in a usable result. Estimates exclude enterprise approval and store distribution.

| Phase | Effort | Exit test |
| --- | --- | --- |
| 0 · Prove the risky parts | 2–3 days | Verify the GHES host, version and policy. Run the exercise below with compatible tools. Prototype one selection through GitHub and back. Record bodies, API responses and gaps with synthetic data. Decide reuse, adapt or stop. |
| 1 · Local writing | 4–6 days | Open the example offline, edit a sentence without reformatting the file, quote across emphasis, restart, export feedback, then handle an agent save without losing a draft. |
| 2 · GitHub round trip | 5–8 days | Two accounts can read, post, reply and resolve across GitHub and the reader. Cover file fallback, stale head, hidden metadata removal, pagination and read-only access. |
| 3 · Rich review | 4–6 days | Ship SVG, Mermaid, video and the walkthrough with region and step notes. Verify zoom, keyboard use, reduced motion, asset replacement and malicious fixtures. |
| 4 · Optional overlay | 3–5 days | Launch from a private PR, navigate between PRs safely, dismiss to the original scroll position and survive a missing helper or denied permission. |

**Pilot exercise.** In an approved GHES scratch repo, commit the example, then change only the timeout paragraph far from an unchanged section. Have a second reviewer select across emphasis, comment on the distant section, and mark the retry arrow. Reply from GitHub, move the paragraph, duplicate the phrase, replace the asset and push. Reopen with empty local state. Also run a local-only pass with networking disabled. Record time to first comment, source-view switches, lost drafts and incorrect placements.

**Release bar.** The installed GHES version must pass the [enterprise gates](enterprise.md). All posted discussions must be recoverable from GitHub alone. No silently misplaced annotations, overwritten edits or unrequested network calls in the fixture suite. Three pilot reviewers should each finish ordinary phrase review without opening source. If they need to switch views, record which operation forced it before investing in the extension.

See the [implementation protocol and test cases](protocol.md) for the first engineering tasks.
