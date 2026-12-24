# Shipping inside the company network

**Required target** · One on-premises GitHub Enterprise Server installation. The appliance version, approved sign-in method, internal CA and browser policies are unknown. The first deliverable is a compatibility report from the actual installation. A GitHub.com demo cannot satisfy this gate.

## Day one

1. Obtain the approved HTTPS origin and a synthetic test PR. Configure the origin explicitly in user or administrator settings outside the checkout. Treat the PR URL as input to validate against that setting. Reject lookalike hosts, unexpected ports, credentials in URLs and cross-origin redirects. Never infer a trusted host from proposal content.
2. Secure approval for one internal HTTPS origin and a private GitHub App installed only on pilot repositories. Request Contents read and Pull requests write. Verify the exact access needed for conversation fallback on the appliance. Keep a read-only path for reviewers who cannot post.
3. From the internal Bun service, exercise the [GHES user authorization flow](https://docs.github.com/en/enterprise-server@3.19/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app). Verify the user via GET `/user`, read a private scratch PR, then compare the GraphQL viewer identity. Repeat with an account lacking access and confirm that no content or file names leak.

4. Identify the installed release via [metadata](https://docs.github.com/en/enterprise-server@3.19/rest/meta/meta) or the enterprise version response header. Select matching documentation and record the tested Bun build, appliance release and REST API version separately. [REST versioning](https://docs.github.com/en/enterprise-server@3.21/rest/about-the-rest-api/api-versions) is independent of appliance releases. Use the instance default during discovery, then test and pin a supported header. Recheck on upgrade.
5. Test real thread queries separately from the viewer query. Probe optional fields in small batches so one missing field cannot break the reader. Verify writes only through deliberate actions on the scratch PR. Do not create test comments on ordinary PRs during capability discovery.

## Transport and isolation

The browser receives an opaque Secure, HttpOnly, SameSite=Lax session cookie. Store the validated relative return path and one-time OAuth state server-side. Redirect to the configured GHES authorization endpoint and accept only the registered callback. Verify state, exchange the code server-side, rotate the session and return to the selected file. Keep tokens in a short-lived server session, redact logs and destroy sessions on logout. Reauthenticate on expiry. Never use a shared installation token to bypass user access.

Use Bun fetch against fixed REST routes under `https://HOST/api/v3` and the [GraphQL endpoint](https://docs.github.com/en/enterprise-server@3.19/graphql/guides/forming-calls-with-graphql) at `https://HOST/api/graphql`. Check the signed-in user's repository access on every content request including media. Validate Origin and CSRF tokens on writes. Never let link parameters trigger posting. Restrict outbound requests to the approved host. Send private responses with `Cache-Control: private, no-store`. Keep drafts in session storage scoped by account, repository, PR and revision and clear on logout. Warn before closing with unsent drafts. Keep posted content in GHES alone.

Use managed certificate trust and honor company proxy and VPN policy. An untrusted certificate blocks the connection. Show the failing hostname and ask IT to install the correct CA. Never disable verification. Test with public internet denied, including fonts, Mermaid, syntax themes, media and extension startup. Ship pinned dependencies and signed packages through an internal registry or managed software channel. No external telemetry, cloud preview, URL unfurling or automatic agent submission.

The hosted service exposes no filesystem or agent endpoints. The local app exposes no enterprise credentials. Qualify the shared reader against both adapters in CI. Test a fresh browser profile without extensions, CLI tools or previously stored tokens.

## Compatibility gates

The API links in the [protocol](protocol.md) use GHES 3.19 as a concrete reference, not a minimum supported version. Record pass, degraded or blocked, with evidence and host version, for each row.

| Test on the installed server | Required behavior if unavailable |
| --- | --- |
| Private PR, file list, head blob and referenced SVG with the current user's permissions | Block PR reading with an actionable error. Never fetch from a public mirror. |
| Line comment, reply from native UI, then refresh in a second session | Block full rollout if native round trips fail. Keep read-only access and local export where permitted. |
| Multi-line and file-level comments, edited bodies and HTML comment preservation | Offer a valid single line within the selection or file scope. Last resort is an explicit PR conversation comment. Keep visible quotes usable even if metadata is stripped. |
| GraphQL review threads, outdated status and resolve/unresolve permissions | Group REST replies by parent, show unknown state and link to GHES for resolution. Never count unknown threads as resolved. Require thread state for full feature sign-off. |
| Enterprise browser allows optional extension | Use the normal review link if blocked. The extension must support the configured enterprise origin and never require github.com page access. |
| Public network denied, internal CA, proxy, expired login, VPN loss, two accounts and two hosts with identical repo names | Block release on credential crossover, outside requests, draft loss or duplicate posts. |

For existing viewers, inspect hard-coded hostnames, token storage, external calls and extension match patterns before granting access. A tool that only works on github.com can still inform the design. It cannot be the company solution without a tested enterprise adapter.
