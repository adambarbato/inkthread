# Inkthread Documentation

Welcome to the detailed documentation for `inkthread`. If you are looking for the quick pitch and getting-started steps, start with the top-level [README](../README.md).

## Guides

- **[Local review & agent integration](local-and-agents.md)** — Running `inkthread` locally, giving it to your coding agent via [`skills/inkthread/SKILL.md`](../skills/inkthread/SKILL.md) and `--wait --json`, visual editing with Markdown source fallback, private SQLite storage, and local security boundaries.
- **[Rich Markdown authoring](authoring.md)** — Authoring proposals with GFM, images and SVG figures, `.steps.json` interactive walkthroughs, Mermaid diagrams and element notes, MP4/WebM video with `.vtt` captions, and modular Markdown includes.
- **[GitHub server setup (GitHub.com & GHES)](github-server.md)** — Deploying with Docker Compose + Caddy (`ghcr.io/adambarbato/inkthread`) or `bunx inkthread serve`, registering a GitHub App on GitHub.com or GitHub Enterprise Server, reverse proxy and TLS requirements, OAuth sessions, permission model, and the GHES compatibility checklist.
- **[Protocol & API reference](protocol.md)** — Target and thread schemas, text selection capture and reanchoring, consistent PR snapshots, unified diff hunk eligibility, GitHub comment formatting and `<!-- inkthread:v1:... -->` markers, GraphQL/REST fallbacks, and HTTP API endpoints.
- **[Interactive auth & permission diagrams](auth.html)** — Open locally in a browser to inspect the deployment topology, OAuth sign-in sequence, and interactive `Reviewer ∩ GitHub App` permission matrix.
- **[Original design record](design.md)** — Background product rationale and early architecture notes.

## Example proposal

Try the bundled example in [`examples/retries.md`](../examples/retries.md) (which uses [`retry.svg`](../examples/retry.svg), [`retry.steps.json`](../examples/retry.steps.json), and [`sections/rollout.md`](../examples/sections/rollout.md)) via:

```sh
bunx inkthread --demo
```

## Run from source

Use Bun and Node with npm. The browser test installs the packed tarball in a temporary directory and exercises both the browser and the foreground CLI.

```sh
bun install --frozen-lockfile
bun run check
bun run test
bun run build
bunx playwright install chromium
npm pack
bun run smoke
```
