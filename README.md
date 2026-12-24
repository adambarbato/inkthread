# Proposal Review

Read a Markdown proposal, select a phrase or mark a figure, and turn the discussion into feedback for an agent. Run privately on your laptop or serve a shared reader for GitHub pull requests.

## Open a document

Install [Bun](https://bun.sh). To try the [interactive example](examples/retries.md) without a checkout, run this command. It creates a writable copy in your temporary directory and prints its path.

```sh
bunx proposal-review --demo
```

To review your own proposal, run

```sh
bunx proposal-review ./docs/proposal.md
```

Keep the terminal open while reviewing. Press Ctrl+C to stop. Add `--no-open` to print a single-use local URL without launching a browser. Keep that link private. The reader binds to loopback and saves notes and recovery data in your user application data directory. Use `PROPOSAL_REVIEW_DB` to choose a different private SQLite file.

1. Select a passage or choose a figure or walkthrough step. Save a note, reply or resolve it.
2. Choose **Copy feedback** to preview open notes for an agent. Check the contents before sharing them with another system.
3. Choose **Edit** for source changes. Save writes to the original file. External edits change the revision and can require a reload.

Try the [example](examples/retries.md) from a checkout with `bun run build` after installing dependencies, then `bun bin/cli.js examples/retries.md`.

## Write rich Markdown

Use GitHub Flavored Markdown and keep related files in the repository. Paths are relative to the file containing the reference. Outside Git, keep assets inside the document's directory tree.

```md
![Retry path](retry.svg)

[Step through the retry](retry.steps.json)

[Read the rollout checks](sections/rollout.md "include")
```

The [walkthrough data](examples/retry.steps.json) supplies rectangles in normalized image coordinates. Use a Mermaid fence or a relative link to a `.mmd` diagram. Link MP4 or WebM files for video. Keep an explanation in the prose for readers using GitHub directly. Raw HTML, remote images and executable widgets are intentionally excluded.

## Review a pull request

An administrator hosts one service and [configures a GitHub App](enterprise.md). Reviewers just follow a link in the PR description. Replace the GitHub hostname with the reader hostname and keep the PR path.

```text
https://review.example.corp/team/project/pull/42?file=docs/proposal.md
```

Sign in with the configured GitHub host. Posted comments live on GitHub. A selected passage outside a diff can require file or conversation placement. Local notes stay private. The service does not automatically insert links into PRs.

**Pilot status.** Test on your appliance before rolling out. Automated tests use simulated GitHub responses for OAuth, permissions, thread placement and updates. The optional browser extension, automatic link insertion and blocking agent CLI are future work.

## Build and test

```sh
bun install --frozen-lockfile
bun run check
bun run test
bun run build
bunx playwright install chromium
npm pack
bun run smoke
```

The smoke test installs the tarball in a temporary directory, checks hosted sign-in redirects, and drives a local review in Chromium. The [release workflow](.github/workflows/release.yml) tests pushes and PRs. A matching version tag such as `v0.1.1` publishes the tested tarball using npm trusted publishing.

See the [design](DESIGN.md), [review protocol](protocol.md) and [enterprise rollout checklist](enterprise.md) for architecture and planned capabilities.
