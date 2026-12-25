# Proposal Review

**Write Markdown. Review the rendered proposal. Keep the conversation on GitHub.**

Ask your agent for an architecture proposal with diagrams. Read it in your browser, circle the part of a figure that needs work, and change a sentence yourself. Click **Done** and the agent gets the exact quotes, locations, and discussion it needs for the next draft.

Once the proposal is on a pull request, teammates can do the same review from a link. Their comments appear in the original PR under their own names. They need a browser and their GitHub account.

## Try it locally

With [Bun](https://bun.sh) installed, open an editable example or your own file.

```sh
bunx proposal-review --demo
bunx proposal-review ./docs/proposal.md
```

Run one command at a time. Local notes stay on your machine. Use **Edit** for visual prose changes or **Markdown source** for tables, diagrams and includes. Click **Close** to stop the server.

## Give it to your agent

From a checkout, copy the [bundled skill](skills/proposal-review/SKILL.md) into your agent’s skills directory. For Codex, run

```sh
mkdir -p ~/.agents/skills
cp -R skills/proposal-review ~/.agents/skills/
```

Then start a fresh session and ask for something like this.

> Draft a proposal for retrying stalled exports. Include a sequence diagram, open it for review, and wait for my feedback before revising.

The skill uses Proposal Review for rich, HTML and diagram-based proposals. You can also give any terminal-capable agent this instruction directly.

> Run `bunx proposal-review ./docs/proposal.md --wait --json` in the foreground. Wait for me to click Done, reread the file and address the unresolved feedback from stdout. If I click Close, stop.

See the [local guide](docs/local-and-agents.md) for the feedback format, draft recovery and troubleshooting.

## Review on GitHub.com or GitHub Enterprise Server

Host one reader for your team. Share a link like `https://review.example.org/team/repo/pull/42` in the PR description. Add `?file=docs/proposal.md` to open a specific file. The link follows new commits, and the reader loads relative assets from the same revision.

Reviewers can select prose, choose a named Mermaid or SVG element, mark a figure region or pause a video to comment. When a selection falls outside the diff, reviewers can choose a broader placement. Teammates can reply and resolve threads from GitHub. No extension required.

### Set up the server

1. Pick an HTTPS origin for the reader. Configure a reverse proxy to preserve the original Host header and forward requests to `127.0.0.1:3000`.
2. Register a GitHub App on the GitHub host you use. Set the homepage to your reader origin and callback to `https://review.example.org/auth/callback`. Disable webhooks. Grant **Contents** read and **Pull requests** read and write.
3. Generate a client secret and install the app on selected repositories. If GitHub requires a private key to enable installation, generate one and store it securely. The reader uses the OAuth client secret.
4. Inject `GITHUB_CLIENT_SECRET` through your server’s secret manager. Use the app’s client ID and your actual origins below.

```sh
export REVIEW_ORIGIN=https://review.example.org
export GITHUB_ORIGIN=https://github.com
export GITHUB_CLIENT_ID=your-client-id
bunx proposal-review serve
```

For Enterprise Server, set `GITHUB_ORIGIN` to the appliance origin. Use a single process for the in-memory sessions. Test with a private PR before rolling out to your team.

[Deployment and permissions](docs/github-server.md) · [Authoring examples](docs/authoring.md) · [All guides](docs/README.md)
