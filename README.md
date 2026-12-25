<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/inkthread-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/inkthread-wordmark.svg" />
    <img alt="Inkthread" src="docs/assets/inkthread-wordmark.svg" width="440" />
  </picture>
</p>

**Write Markdown. Review the rendered proposal. Keep the conversation on GitHub.**

Ask your agent for an architecture proposal with diagrams. Read it in your browser (in light or dark mode), circle the part of a figure that needs work, and change a sentence yourself. Click **Send Feedback** and the agent gets the exact quotes, locations, and discussion it needs for the next draft.

Once the proposal is on a pull request, teammates can do the same review from a link. Their comments appear in the original PR under their own names. They need a browser and their GitHub account.

## Try it locally

With [Bun](https://bun.sh) installed, open an editable example or your own file.

```sh
bunx inkthread --demo
bunx inkthread ./docs/proposal.md
```

Run one command at a time. Local notes stay on your machine. Use **Edit** for visual prose changes or **Markdown source** for tables, diagrams and includes. Click **Exit** to stop the server without requesting revisions.

## Give it to your agent

From a checkout, copy the [bundled skill](skills/inkthread/SKILL.md) into your agent’s skills directory. For Codex, run

```sh
mkdir -p ~/.agents/skills
cp -R skills/inkthread ~/.agents/skills/
```

Then start a fresh session and ask for something like this.

> Draft a proposal for retrying stalled exports. Include a sequence diagram, open it for review, and wait for my feedback before revising.

The skill uses Inkthread for rich, HTML and diagram-based proposals. You can also give any terminal-capable agent this instruction directly.

> Run `bunx inkthread ./docs/proposal.md --wait --json` in the foreground. Wait for me to click Send Feedback, reread the file and address the unresolved feedback from stdout. If I click Exit, stop.

See the [local guide](docs/local-and-agents.md) for the feedback format, draft recovery and troubleshooting.

## Review on GitHub.com or GitHub Enterprise Server

Host one reader for your team—either with the pre-built [Docker Compose + Caddy example](deploy/docker-compose.yaml) (`ghcr.io/adambarbato/inkthread`) or directly with `bunx inkthread serve`. Share a link like `https://review.example.org/team/repo/pull/42` in the PR description, or add `?file=docs/proposal.md` to open a specific file. The link follows new commits and loads relative assets from the same revision.

Reviewers can select prose, choose a named Mermaid or SVG element, mark a figure region or pause a video to comment. When a selection falls outside the diff, reviewers can choose a broader placement. Teammates can reply and resolve threads from GitHub. No extension required.

For full GitHub App registration, Docker Compose + Caddy deployment, environment variables, and GHES compatibility steps, see the **[GitHub server setup guide](docs/github-server.md)**.

---

[GitHub server setup](docs/github-server.md) · [Local & agent guide](docs/local-and-agents.md) · [Authoring examples](docs/authoring.md) · [All guides](docs/README.md)
