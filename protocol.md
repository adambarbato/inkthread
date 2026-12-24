# From a selection to a durable discussion

A comment has two locations. GitHub knows a file and sometimes a line range in a diff. The reader also knows which words, region or point in time the reviewer meant. Keep both so the discussion survives loss of either coordinate system.

## 1. Capture a target

Parse the original file once per revision. Index source offsets and 1-based line numbers, preserving CRLF. Render each text leaf with a key into a side table mapping displayed characters back to Markdown source spans. Track decoded entities, escapes, emphasis delimiters, links, table cells and line breaks during tokenization. Never add the displayed character count to a paragraph start and assume that is the source offset.

Map a browser Range's two endpoints through that table. Use UTF-16 offsets internally to match browser text nodes, half-open ranges, and the last included character for the end line. Keep a canonical visible-text stream with one newline between blocks, normalized whitespace and no reader controls. Preserve case. Record exact visible text and up to 48 characters on each side, inspired by the [W3C text quote selector](https://www.w3.org/TR/annotation-model/#text-quote-selector). If mapping is incomplete, highlight the containing block and label it as such before publishing.

Example local record, with illustrative digest values omitted for readability. The quote crosses Markdown emphasis in the [fixture](examples/retries.md).

```json
{
  "v": 1,
  "id": "74ac7ba8-0680-46fa-86e2-b2967404d7d1",
  "path": "examples/retries.md",
  "revision": "local-content-digest",
  "heading": ["Retry stalled jobs", "Decision"],
  "lines": [5, 5],
  "target": {
    "kind": "text",
    "exact": "after 30 seconds",
    "prefix": "Retry once ",
    "suffix": " without a heartbeat."
  },
  "note": "What stops the first worker from committing late?",
  "state": "open"
}
```

Other targets share the envelope. A section stores heading ancestry and heading source span. A figure stores the Markdown reference span, asset path, byte digest, alt text and optional ellipse as center and radii in fractions of the intrinsic image. Exclude letterboxing when converting pointer positions. A walkthrough adds step ID and manifest digest. A video adds milliseconds and optionally a region. A diagram fence uses its source digest and renderer version. Include a plain-language description of any region for GitHub and agent users.

On refresh, try the unchanged snapshot and offsets first. Then check the server's current lines against the quote, followed by a unique contextual match in the section and then the document. Follow explicit rename records. When multiple candidates remain, the quote changed, or an asset digest differs, keep the old context in **Needs placement**. Offer manual reattachment locally. Never rewrite somebody else's comment or move a native GitHub thread. Keep GitHub's outdated flag even when a likely new location is found.

## Relative files

Use one resolver with two storage adapters. Carry the repository ID, snapshot, source path and inclusion chain with every rendered node.

1. Resolve each relative path from the directory of the file that contains it. For example, the walkthrough's image is relative to its JSON file. Separate fragments before lookup, decode once, normalize dot segments and reject paths escaping the root, absolute URLs, encoded separators and ambiguous double encoding. External links require deliberate navigation and never auto-load.
2. Locally, use the selected workspace root (default to the Git root or the opened file's directory outside Git). Reject symlink escapes and sensitive paths such as Git metadata. Watch the dependency graph. In PR mode read every dependency from the same head repository and SHA with the current user's permissions. Never silently substitute a default branch or local file.
3. Render linked `.mmd` files like fenced Mermaid and validate walkthrough JSON as data. Expand Markdown only for the explicit `"include"` title. Allow at most five include levels and 50 distinct files, bound total expanded bytes and detect cycles on the active inclusion stack. On failure show the link and reason without hiding surrounding prose. Restrict supported media types and stream large videos within deployment limits.
4. A quote inside included Markdown targets the included source path and lines. Keep the inclusion chain to distinguish repeated appearances. A figure targets its embed in the owning Markdown file and stores the resolved asset path and digest. If only the asset changed, offer a file comment on that changed asset with the embedding location quoted. Otherwise use the fallback table below. An asset-only PR can open an unchanged entry document by explicit review link.
5. Test nested sibling references, spaces, duplicate filenames in different folders, repeated includes, cycles, escaping symlinks, missing assets and a push that changes only a referenced file. Verify that a session pinned to the old revision never mixes in the replacement.

## 2. Read a consistent PR snapshot

Follow the [enterprise setup](enterprise.md). All REST paths below are relative to the configured enterprise API, under `repos/{owner}/{repo}`.

- Read [PR metadata and paginated files](https://docs.github.com/en/enterprise-server@3.19/rest/pulls/pulls) from `pulls/{n}` and `pulls/{n}/files`. Retain head repository, head SHA, base SHA, previous paths and patch hunks. Check the head again after pagination. Refresh if it moved. Flag incomplete lists using the changed-file count. Never interpret missing patches as unchanged files.
- Load [document and assets](https://docs.github.com/en/enterprise-server@3.19/rest/repos/contents) from the head repository at `contents/{path}?ref={headSHA}`. Resolve paths relative to the document. For a fork, require permission to the actual head repository on the same instance. If inaccessible, report that explicitly. Use PR hunks for deletions. For full old text obtain the merge base, since the current base tip may have advanced.
- Read [reviewThreads](https://docs.github.com/en/enterprise-server@3.19/graphql/reference/pulls), paging both threads and nested comments. Include path, current and original line ranges, side, outdated and resolved flags, viewer permissions, IDs, author, body and permalink where supported. Read [conversation comments](https://docs.github.com/en/enterprise-server@3.19/rest/issues/comments) separately. Keep ordinary PR discussion in a general tab. Without custom metadata, map native comments to the smallest containing block or list them at file scope.
- Refresh on focus, manual request and after mutations. Back off on rate limits. Show a stale indicator when offline. Store unsent drafts privately. Do not automatically flush them on reconnect.

## 3. Publish one deliberate action

Parse unified hunk headers and advance old/new counters independently for removals/additions and together for context. Build legal candidate ranges from contiguous lines in one hunk. A line number in the full document alone does not establish eligibility.

| Selection | Proposed GitHub operation |
| --- | --- |
| One eligible head line | POST `pulls/{n}/comments` with body, path, commit_id set to the reviewed head SHA, line and side RIGHT |
| Several eligible head lines in one hunk | Add start_line and start_side RIGHT. The last line is line. |
| Figure or time | Target the Markdown embed or link, with the visible label and coordinates or time in the body |
| Outside supplied hunks, spanning hunks or missing patch | Offer the changed file with subject_type set to file and omit line fields |
| File targeting unsupported or document unchanged in an asset-only PR | Offer POST `issues/{n}/comments` with path, heading, revision link and quote. Explain that this has no native review-thread resolution. |
| Deleted text | Display existing LEFT threads with their original patch. Link to native review for new old-side comments in v1. |

Use the [review comments API](https://docs.github.com/en/enterprise-server@3.19/rest/pulls/comments) for roots and replies. Post replies to the root comment's REST ID using `pulls/{n}/comments/{id}/replies`. Use GraphQL thread IDs for resolve and unresolve only when authorized. Keep those ID types distinct.

A native reader should see the following even if all enhanced data disappears.

> **examples/retries.md · Decision**
>
> “after 30 seconds”
>
> What stops the first worker from committing late?

Append a hidden Markdown comment containing a versioned anchor, including the client UUID, revision and selector, encoded as standard base64 JSON. Exclude private notes, local paths and credentials. This is public to anyone who can read the PR. Limit metadata to 8 KiB, bound long selections with a visible excerpt and digest, validate schema and match the enclosing repository, revision and path before use. Treat it as untrusted display data. A changed visible quote overrides conflicting metadata. If the server strips the marker, fall back to visible text and native position. Do not promise exact region recovery on that host without a visible coordinate fallback.

Recheck the head immediately before sending. On drift, keep the draft and show the new placement for confirmation. Check the returned placement too, since a push can race the write. On 422, refresh and explain validation errors before offering a different scope. On 401/403, retain the draft and distinguish login, permissions and rate limiting. On timeout, reconcile by UUID, author and returned thread data before offering a manual retry. Never blindly repeat a write.

## 4. Local editing and agent handoff

Keep a private SQLite database in the OS application data directory keyed by canonical workspace and relative path. Store draft text, snapshot digest, target, status and timestamps transactionally. Track open, addressed and dismissed locally. Allow reopening, deletion and export. Keep PR drafts separate from local notes. No repository sidecars by default.

Watch the parent directory for atomic replacements. Compare the original file digest before saving, serialize writes, preserve permissions and newline style, and use a temporary sibling plus atomic rename. Retain the prior version for recovery because another editor can still race the final check. On conflict, preserve the unsaved buffer, show both versions and require an explicit merge. A clean reload reanchors comments without marking them addressed.

**Copy for agent** previews selected open notes as text. **Export JSON** writes the same records with revision, target and state to a chosen location. A future `proposal feedback FILE --json` command can read them without opening a browser. Export PR text as quoted untrusted input, never executable instructions. Do not send data to a model automatically.

```text
Review examples/retries.md at the recorded revision. Check each quote
against the current file. Flag ambiguous targets. Preserve unrelated edits.

1. Decision · line 5 · “after 30 seconds”
   Reviewer asks “What stops the first worker from committing late?”
2. Retry path · retry.svg · step retry · right-hand arrow
   Reviewer asks “Show where the old lease is invalidated.”
```

## 5. Guardrails and automated tests

- In local mode, bind to loopback only. Use a one-time launch secret exchanged for a session, require exact Host and Origin checks and CSRF protection for mutations. Expose typed actions for the open document and read-only access to its validated dependencies. Validate resolved paths against the chosen root, including symlinks. Never expose a general file server or shell.
- Escape raw HTML. Render [SVG in an image context](https://developer.mozilla.org/en-US/docs/Web/SVG/Guides/SVG_as_an_image), never as a live document. Isolate [Mermaid](https://mermaid.js.org/config/usage.html) with strict settings, no author overrides, a restrictive sandbox and resource limits. Bundle renderer code. Block external loads with CSP, validate MIME types and bound bytes, decoded dimensions and render time. Reject traversal, scripts, external references and arbitrary widget properties. Keep blocked assets as descriptive placeholders.
- Unit fixtures cover curly punctuation, emoji, CRLF, entities, links, repeated phrases, multi-block selection, changed asset bytes, zoom, renamed files and truncated patches. Assert both quote and line numbers.
- Browser tests cover keyboard selection, overlapping threads, focus return, stale revisions, simultaneous agent edits, restart recovery and zero network egress offline. Use synthetic GHES responses for missing fields, nested pagination, 403, 422 and a timeout after a successful post. Run the real two-account exercise at each supported appliance upgrade.
