import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  extractReferencedRelativePaths,
  formatCommentBody,
  getAssetSpec,
  isRangeInSingleHunk,
  normalizeRepoPath,
  parseCommentBody,
  parsePatchHunks,
  validateSvgSafety,
} from "../src/github-protocol.ts";

const SHA_A = "a".repeat(40);

describe("github-protocol path validation", () => {
  test("normalizes clean relative paths and strips fragments", () => {
    expect(normalizeRepoPath("examples/retries.md")).toBe("examples/retries.md");
    expect(normalizeRepoPath("examples/./sections/../retry.svg#step-1")).toBe("examples/retry.svg");
    expect(normalizeRepoPath("docs/my proposal (v2).md")).toBe("docs/my proposal (v2).md");
  });

  test("rejects traversal, absolute paths, schemes, git metadata, and encoded separators", () => {
    const bad = [
      "",
      "/etc/passwd",
      "../secret.md",
      "a/../../secret.md",
      "docs\\file.md",
      "https://evil.example/file.md",
      "javascript:alert(1)",
      "C:file.md",
      "a//b.md",
      "docs/",
      ".git/config",
      "sub/.GIT/HEAD",
      "docs/%2e%2e/secret.md",
      "docs/%2fsecret.md",
      "docs/%5csecret.md",
      "docs/%252e%252e/secret.md",
      "docs/file\x00.md",
    ];
    for (const p of bad) {
      expect(normalizeRepoPath(p)).toBeNull();
    }
  });

  test("maps allowed asset types and rejects executable/HTML types", () => {
    expect(getAssetSpec("examples/retry.svg")?.mime).toBe("image/svg+xml");
    expect(getAssetSpec("examples/retry.steps.json")?.mime).toBe("application/json; charset=utf-8");
    expect(getAssetSpec("media/demo.mp4")?.mime).toBe("video/mp4");
    expect(getAssetSpec("figures/seq.mmd")?.mime).toBe("text/plain; charset=utf-8");
    expect(getAssetSpec("sections/rollout.md")?.mime).toBe("text/markdown; charset=utf-8");
    expect(getAssetSpec("evil.html")).toBeNull();
    expect(getAssetSpec("evil.js")).toBeNull();
    expect(getAssetSpec("evil.json")).toBeNull();
  });

  test("validates SVG safety on fixture and blocks dangerous constructs", () => {
    const fixtureSvg = readFileSync(join(import.meta.dir, "..", "examples", "retry.svg"));
    expect(validateSvgSafety(new Uint8Array(fixtureSvg)).ok).toBe(true);

    const enc = new TextEncoder();
    expect(validateSvgSafety(enc.encode("<svg><script>alert(1)</script></svg>")).ok).toBe(false);
    expect(validateSvgSafety(enc.encode('<svg onload="alert(1)"></svg>')).ok).toBe(false);
    expect(validateSvgSafety(enc.encode("<svg><foreignObject></foreignObject></svg>")).ok).toBe(false);
    expect(
      validateSvgSafety(enc.encode('<svg><image href="https://evil.example/x.png"/></svg>')).ok,
    ).toBe(false);
    expect(validateSvgSafety(enc.encode("<html><body>not svg</body></html>")).ok).toBe(false);
  });

  test("extracts referenced relative paths from Markdown", () => {
    const md = readFileSync(join(import.meta.dir, "..", "examples", "retries.md"), "utf8");
    const refs = extractReferencedRelativePaths("examples/retries.md", md);
    expect(refs.has("examples/retry.svg")).toBe(true);
    expect(refs.has("examples/retry.steps.json")).toBe(true);
    expect(refs.has("examples/sections/rollout.md")).toBe(true);
  });
});

describe("github-protocol unified diff hunk parser", () => {
  const samplePatch = [
    "@@ -3,5 +3,6 @@ ## Decision",
    " ## Decision",
    " ",
    "-Retry once **after 60 seconds** without a heartbeat.",
    "+Retry once **after 30 seconds** without a heartbeat.",
    "+Only the holder of the current lease may publish a result.",
    " ",
    " ## Retry path",
    "\\ No newline at end of file",
    "@@ -20,3 +21,4 @@ ## Rollback",
    " ## Rollback",
    "+Keep lease validation enabled.",
    " Disable new retries.",
    "@@ -30,2 +32,0 @@ ## Removed",
    "-Old line 1",
    "-Old line 2",
  ].join("\n");

  test("computes exact RIGHT-side line eligibility per hunk", () => {
    const hunks = parsePatchHunks(samplePatch);
    expect(hunks).toHaveLength(3);

    // Hunk 1 covers new lines 3..8
    expect(isRangeInSingleHunk(hunks, 3, 3)).toBe(true);
    expect(isRangeInSingleHunk(hunks, 5, 6)).toBe(true);
    expect(isRangeInSingleHunk(hunks, 3, 8)).toBe(true);

    // Outside hunk (line 12)
    expect(isRangeInSingleHunk(hunks, 12, 12)).toBe(false);

    // Spanning hunk 1 and hunk 2
    expect(isRangeInSingleHunk(hunks, 6, 22)).toBe(false);

    // Hunk 2 covers new lines 21..23
    expect(isRangeInSingleHunk(hunks, 21, 23)).toBe(true);
    expect(isRangeInSingleHunk(hunks, 24, 24)).toBe(false);

    // Hunk 3 is deletion-only: no RIGHT lines
    expect(hunks[2]!.rightLines.size).toBe(0);
    expect(isRangeInSingleHunk(hunks, 32, 32)).toBe(false);
  });
});

describe("github-protocol comment body formatting and anchor parsing", () => {
  test("round-trips text, figure region, and step anchors cleanly", () => {
    const formatted = formatCommentBody({
      owner: "engineering",
      repo: "jobs",
      revision: SHA_A,
      target: {
        path: "examples/retries.md",
        start: 9,
        end: 9,
        quote: "A missed heartbeat expires the old lease",
        prefix: "![",
        suffix: "](retry.svg)",
        asset: "examples/retry.svg",
        region: [0.63, 0.2, 0.35, 0.6],
        step: "retry",
      },
      body: "Show where the old lease is invalidated.",
      scope: "line",
      githubWebOrigin: "https://ghes.example.corp",
      uuid: "74ac7ba8-0680-46fa-86e2-b2967404d7d1",
    });

    expect(formatted).toContain("<!-- inkthread:v1:");
    expect(formatted).toContain("step `retry`");
    expect(formatted).toContain(
      "circled region: top-center (x 28%–98% from left, y 0%–80% from top)",
    );

    const parsed = parseCommentBody({
      rawBody: formatted,
      repoFullName: "engineering/jobs",
      nativePath: "examples/retries.md",
      nativeStartLine: 9,
      nativeEndLine: 9,
    });

    expect(parsed.hasValidAnchor).toBe(true);
    expect(parsed.anchorId).toBe("74ac7ba8-0680-46fa-86e2-b2967404d7d1");
    expect(parsed.body).toBe("Show where the old lease is invalidated.");
    expect(parsed.target.quote).toBe("A missed heartbeat expires the old lease");
    expect(parsed.target.asset).toBe("examples/retry.svg");
    expect(parsed.target.region).toEqual([0.63, 0.2, 0.35, 0.6]);
    expect(parsed.target.step).toBe("retry");

    // Legacy proposal-review:v1 markers remain readable for existing PR threads
    const legacyFormatted = formatted.replace("<!-- inkthread:v1:", "<!-- proposal-review:v1:");
    const legacyParsed = parseCommentBody({
      rawBody: legacyFormatted,
      repoFullName: "engineering/jobs",
      nativePath: "examples/retries.md",
      nativeStartLine: 9,
      nativeEndLine: 9,
    });
    expect(legacyParsed.hasValidAnchor).toBe(true);
    expect(legacyParsed.target.region).toEqual([0.63, 0.2, 0.35, 0.6]);
  });

  test("formats figure regions with human-readable position and percentage spans", () => {
    const formatted = formatCommentBody({
      owner: "engineering",
      repo: "jobs",
      revision: SHA_A,
      target: {
        path: "examples/export-policy.md",
        start: 13,
        end: 13,
        quote: "A missed heartbeat leads to lease replacement and one retry",
        asset: "examples/retry.svg",
        region: [0.8734, 0.5164, 0.1051, 0.3822],
      },
      body: "Check the retry box.",
      scope: "line",
      githubWebOrigin: "https://github.com",
      uuid: "44444444-4444-4444-8444-444444444444",
    });
    expect(formatted).toContain(
      "circled region: middle-right (x 77%–98% from left, y 13%–90% from top)",
    );
  });

  test("bounds oversized selection metadata to <= 8 KiB with sha256 digest", () => {
    const hugeQuote = "word ".repeat(3000);
    const formatted = formatCommentBody({
      owner: "engineering",
      repo: "jobs",
      revision: SHA_A,
      target: {
        path: "examples/retries.md",
        start: 5,
        end: 5,
        quote: hugeQuote,
      },
      body: "Please tighten this paragraph.",
      scope: "line",
      githubWebOrigin: "https://ghes.example.corp",
      uuid: "11111111-1111-4111-8111-111111111111",
    });

    const marker = /<!--\s*inkthread:v1:[A-Za-z0-9+/=]+\s*-->/.exec(formatted);
    expect(marker).not.toBeNull();
    expect(Buffer.byteLength(marker![0], "utf8")).toBeLessThanOrEqual(8192);

    const parsed = parseCommentBody({
      rawBody: formatted,
      repoFullName: "engineering/jobs",
      nativePath: "examples/retries.md",
      nativeStartLine: 5,
      nativeEndLine: 5,
    });
    expect(parsed.hasValidAnchor).toBe(true);
    expect(parsed.target.digest?.startsWith("sha256:")).toBe(true);
  });

  test("edited visible quote overrides conflicting hidden metadata", () => {
    const formatted = formatCommentBody({
      owner: "engineering",
      repo: "jobs",
      revision: SHA_A,
      target: {
        path: "examples/retries.md",
        start: 5,
        end: 5,
        quote: "after 30 seconds",
        prefix: "Retry once ",
        suffix: " without a heartbeat.",
      },
      body: "What stops the first worker?",
      scope: "line",
      githubWebOrigin: "https://ghes.example.corp",
      uuid: "22222222-2222-4222-8222-222222222222",
    });

    const editedOnGithub = formatted.replace("> after 30 seconds", "> after 45 seconds");
    const parsed = parseCommentBody({
      rawBody: editedOnGithub,
      repoFullName: "engineering/jobs",
      nativePath: "examples/retries.md",
      nativeStartLine: 5,
      nativeEndLine: 5,
    });

    expect(parsed.hasValidAnchor).toBe(true);
    expect(parsed.target.quote).toBe("after 45 seconds");
    expect(parsed.target.prefix).toBeUndefined();
    expect(parsed.target.suffix).toBeUndefined();
  });

  test("falls back cleanly when hidden marker is stripped or targets another repo/file", () => {
    const formatted = formatCommentBody({
      owner: "other-org",
      repo: "other-repo",
      revision: SHA_A,
      target: {
        path: "examples/retries.md",
        start: 5,
        end: 5,
        quote: "after 30 seconds",
      },
      body: "Cross-repo spoofed anchor",
      scope: "line",
      githubWebOrigin: "https://ghes.example.corp",
      uuid: "33333333-3333-4333-8333-333333333333",
    });

    // Wrong repo -> anchor rejected, falls back to visible quote + native position
    const mismatched = parseCommentBody({
      rawBody: formatted,
      repoFullName: "engineering/jobs",
      nativePath: "examples/retries.md",
      nativeStartLine: 5,
      nativeEndLine: 5,
    });
    expect(mismatched.hasValidAnchor).toBe(false);
    expect(mismatched.target).toEqual({
      path: "examples/retries.md",
      start: 5,
      end: 5,
      quote: "after 30 seconds",
    });
    expect(mismatched.body).toBe("Cross-repo spoofed anchor");

    // Plain native GitHub comment without marker
    const native = parseCommentBody({
      rawBody: "Looks good from GitHub UI!",
      repoFullName: "engineering/jobs",
      nativePath: "examples/retries.md",
      nativeStartLine: 10,
      nativeEndLine: 12,
    });
    expect(native.hasValidAnchor).toBe(false);
    expect(native.body).toBe("Looks good from GitHub UI!");
    expect(native.target).toEqual({
      path: "examples/retries.md",
      start: 10,
      end: 12,
      quote: "",
    });
  });
});
