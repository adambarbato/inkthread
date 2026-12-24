# Shipping inside the company network

**Required target** · One on-premises GitHub Enterprise Server installation. The appliance version, approved sign-in method, internal CA and browser policies are unknown. The first deliverable is a compatibility report from the actual installation. A GitHub.com demo cannot satisfy this gate.

## Day one

1. Obtain the approved HTTPS origin and a synthetic test PR. Configure the origin explicitly in user or administrator settings outside the checkout. Treat the PR URL as input to validate against that setting. Reject lookalike hosts, unexpected ports, credentials in URLs and cross-origin redirects. Never infer a trusted host from proposal content.
2. Confirm that the organization permits [GitHub CLI](https://cli.github.com/manual/) and the chosen login flow. Use the company-managed sign-in or credential store. Keep secrets out of the browser, command arguments, repo, diagnostics and feedback. Fail setup if the configured credential storage falls back to unapproved plaintext.
3. Run these read-only checks with the approved hostname and test account. The hostname below is illustrative. Inspect only the version, identity and access result in diagnostics.

```sh
host=git.example.corp
gh auth login --hostname "$host"
gh api --hostname "$host" meta --jq '.installed_version'
gh api --hostname "$host" user --jq '.login'
gh api --hostname "$host" repos/OWNER/REPO/pulls/42 --jq '.head.sha'
gh api --hostname "$host" graphql -f query='query { viewer { login } }'
```

4. Identify the installed release via [metadata](https://docs.github.com/en/enterprise-server@3.19/rest/meta/meta) or the enterprise version response header. Select matching documentation and record the tested CLI build, appliance release and REST API version separately. [REST versioning](https://docs.github.com/en/enterprise-server@3.21/rest/about-the-rest-api/api-versions) is independent of appliance releases. Use the instance default during discovery, then test and pin a supported header. Recheck on upgrade.
5. Test real thread queries separately from the viewer query. Probe optional fields in small batches so one missing field cannot break the reader. Verify writes only through deliberate actions on the scratch PR. Do not create test comments on ordinary PRs during capability discovery.

## Transport and isolation

Use [gh api](https://cli.github.com/manual/gh_api) with an explicit hostname **on every request**. Its REST paths are relative to `https://HOST/api/v3` and the [GraphQL endpoint](https://docs.github.com/en/enterprise-server@3.19/graphql/guides/forming-calls-with-graphql) is `https://HOST/api/graphql`. Pass JSON on stdin with fixed argument arrays. Disable CLI update checks and inherited debug logging in the helper. No public API retry. Key caches and drafts by origin, account, repository ID and PR number. Clear private snapshots on logout or account switch.

Use managed certificate trust and honor company proxy and VPN policy. An untrusted certificate blocks the connection. Show the failing hostname and ask IT to install the correct CA. Never disable verification. Test with public internet denied, including fonts, Mermaid, syntax themes, media and extension startup. Ship pinned dependencies and signed packages through an internal registry or managed software channel. No external telemetry, cloud preview, URL unfurling or automatic agent submission.

If CLI use is prohibited, implement the same adapter against approved enterprise HTTPS APIs with credentials supplied by the company credential broker. If workstation installs are prohibited entirely, evaluate the internal deployment described in the [proposal](README.md). Validate data retention and identity delegation before changing transport. Do not ask reviewers to paste a long-lived token into an extension.

## Compatibility gates

The API links in the [protocol](protocol.md) use GHES 3.19 as a concrete reference, not a minimum supported version. Record pass, degraded or blocked, with evidence and host version, for each row.

| Test on the installed server | Required behavior if unavailable |
| --- | --- |
| Private PR, file list, head blob and referenced SVG with the current user's permissions | Block PR reading with an actionable error. Never fetch from a public mirror. |
| Line comment, reply from native UI, then refresh in a second session | Block full rollout if native round trips fail. Keep read-only access and local export where permitted. |
| Multi-line and file-level comments, edited bodies and HTML comment preservation | Offer a valid single line within the selection or file scope. Last resort is an explicit PR conversation comment. Keep visible quotes usable even if metadata is stripped. |
| GraphQL review threads, outdated status and resolve/unresolve permissions | Group REST replies by parent, show unknown state and link to GHES for resolution. Never count unknown threads as resolved. Require thread state for full feature sign-off. |
| Enterprise browser allows extension and native messaging host | Distribute the CLI reader alone if blocked. The extension must support the configured enterprise origin and never require github.com page access. |
| Public network denied, internal CA, proxy, expired login, VPN loss, two accounts and two hosts with identical repo names | Block release on credential crossover, outside requests, draft loss or duplicate posts. |

For existing viewers, inspect hard-coded hostnames, token storage, external calls and extension match patterns before granting access. A tool that only works on github.com can still inform the design. It cannot be the company solution without a tested enterprise adapter.
