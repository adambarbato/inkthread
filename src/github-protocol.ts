import { createHash } from "node:crypto";
import { formatRegionDescription } from "./region.ts";
import type { Target } from "./types.ts";

export interface HunkRange {
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
  rightLines: Set<number>;
}

export interface AnchorEnvelope {
  v: 1;
  id: string;
  repo: string;
  revision: string;
  target: Target;
}

const MAX_MARKER_BYTES = 8 * 1024; // 8 KiB per protocol.md
const MAX_VISIBLE_QUOTE_CHARS = 500;
const MARKER_PREFIX = "<!-- inkthread:v1:";
const MARKER_SUFFIX = " -->";
const MARKER_RE = /<!--\s*(?:inkthread|proposal-review):v1:([A-Za-z0-9+/=]+)\s*-->/;
const SHA_RE = /^[0-9a-fA-F]{40}$/;

const ASSET_MIME_MAP: Record<string, { mime: string; maxBytes: number }> = {
  ".png": { mime: "image/png", maxBytes: 10 * 1024 * 1024 },
  ".jpg": { mime: "image/jpeg", maxBytes: 10 * 1024 * 1024 },
  ".jpeg": { mime: "image/jpeg", maxBytes: 10 * 1024 * 1024 },
  ".webp": { mime: "image/webp", maxBytes: 10 * 1024 * 1024 },
  ".gif": { mime: "image/gif", maxBytes: 10 * 1024 * 1024 },
  ".svg": { mime: "image/svg+xml", maxBytes: 5 * 1024 * 1024 },
  ".mp4": { mime: "video/mp4", maxBytes: 50 * 1024 * 1024 },
  ".webm": { mime: "video/webm", maxBytes: 50 * 1024 * 1024 },
  ".vtt": { mime: "text/vtt; charset=utf-8", maxBytes: 2 * 1024 * 1024 },
  ".steps.json": { mime: "application/json; charset=utf-8", maxBytes: 2 * 1024 * 1024 },
  ".mmd": { mime: "text/plain; charset=utf-8", maxBytes: 2 * 1024 * 1024 },
  ".md": { mime: "text/markdown; charset=utf-8", maxBytes: 5 * 1024 * 1024 },
  ".markdown": { mime: "text/markdown; charset=utf-8", maxBytes: 5 * 1024 * 1024 },
};

export function isValidSha(value: string | null | undefined): value is string {
  return typeof value === "string" && SHA_RE.test(value);
}

export function validateOwnerOrRepo(
  value: string | null | undefined,
  label: string,
): string | null {
  if (!value || typeof value !== "string") return null;
  if (value === "." || value === ".." || value.includes("..")) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value)) return null;
  void label;
  return value;
}

export function validatePrNumber(value: string | null | undefined): number | null {
  if (!value || typeof value !== "string") return null;
  if (!/^[1-9][0-9]{0,9}$/.test(value)) return null;
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return num;
}

export function normalizeRepoPath(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  // Strip fragment before lookup if present
  const hashIdx = raw.indexOf("#");
  const withoutFragment = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  if (!withoutFragment || withoutFragment.length > 1024) return null;
  if (/[\x00-\x1f\x7f\\]/.test(withoutFragment)) return null;
  if (withoutFragment.startsWith("/")) return null;
  // Reject URL schemes or Windows drive prefixes
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(withoutFragment)) return null;
  // Reject encoded separators, encoded dots, NUL, or ambiguous double encoding
  if (/%(?:2f|5c|2e|00|25)/i.test(withoutFragment)) return null;

  const rawSegments = withoutFragment.split("/");
  const stack: string[] = [];
  for (const seg of rawSegments) {
    if (seg === "" || seg === ".") {
      if (seg === "") return null; // Reject empty segments like a//b or trailing /
      continue;
    }
    if (seg === "..") {
      if (stack.length === 0) return null; // Escapes repository root
      stack.pop();
      continue;
    }
    if (seg.toLowerCase() === ".git") return null; // Reject Git metadata
    stack.push(seg);
  }
  if (stack.length === 0) return null;
  return stack.join("/");
}

export function encodeRepoPath(normalizedPath: string): string {
  return normalizedPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

export function isMarkdownPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

export function getAssetSpec(path: string): { mime: string; maxBytes: number } | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".steps.json")) {
    return ASSET_MIME_MAP[".steps.json"]!;
  }
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx < 0) return null;
  const ext = lower.slice(dotIdx);
  return ASSET_MIME_MAP[ext] ?? null;
}

export function validateSvgSafety(bytes: Uint8Array): { ok: boolean; reason?: string } {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (!/<svg[\s>]/i.test(text)) {
    return { ok: false, reason: "Invalid SVG document" };
  }
  if (/<script[\s>]/i.test(text)) {
    return { ok: false, reason: "SVG contains disallowed script element" };
  }
  if (/<foreignObject[\s>]/i.test(text)) {
    return { ok: false, reason: "SVG contains disallowed foreignObject element" };
  }
  if (/\son[a-z]+\s*=/i.test(text)) {
    return { ok: false, reason: "SVG contains disallowed event handler attribute" };
  }
  if (/(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/i.test(text)) {
    return { ok: false, reason: "SVG contains disallowed URI scheme" };
  }
  if (
    /(?:xlink:)?href\s*=\s*["']\s*(?:https?:|\/\/)/i.test(text) ||
    /url\(\s*["']?\s*(?:https?:|\/\/)/i.test(text) ||
    /@import\s+/i.test(text)
  ) {
    return { ok: false, reason: "SVG contains disallowed external reference" };
  }
  return { ok: true };
}

export function parsePatchHunks(patch: string): HunkRange[] {
  const hunks: HunkRange[] = [];
  if (!patch) return hunks;

  const lines = patch.split(/\r?\n/);
  let current: HunkRange | null = null;
  let oldLine = 0;
  let newLine = 0;
  let minNew = Infinity;
  let maxNew = -Infinity;
  let minOld = Infinity;
  let maxOld = -Infinity;

  const finalize = () => {
    if (current) {
      current.oldStart = minOld === Infinity ? 0 : minOld;
      current.oldEnd = maxOld === -Infinity ? 0 : maxOld;
      current.newStart = minNew === Infinity ? 0 : minNew;
      current.newEnd = maxNew === -Infinity ? 0 : maxNew;
      hunks.push(current);
      current = null;
    }
  };

  for (const line of lines) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      finalize();
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
      minNew = Infinity;
      maxNew = -Infinity;
      minOld = Infinity;
      maxOld = -Infinity;
      current = {
        oldStart: 0,
        oldEnd: 0,
        newStart: 0,
        newEnd: 0,
        rightLines: new Set<number>(),
      };
      continue;
    }
    if (!current) continue;
    if (line.startsWith("\\")) {
      // "\ No newline at end of file" - does not advance counters
      continue;
    }
    if (line.startsWith("+")) {
      current.rightLines.add(newLine);
      if (newLine < minNew) minNew = newLine;
      if (newLine > maxNew) maxNew = newLine;
      newLine += 1;
    } else if (line.startsWith("-")) {
      if (oldLine < minOld) minOld = oldLine;
      if (oldLine > maxOld) maxOld = oldLine;
      oldLine += 1;
    } else if (line.startsWith(" ") || line === "") {
      // Context line (empty string can appear if trailing empty context line in split)
      if (line === "" && oldLine === 0 && newLine === 0) continue;
      if (line.startsWith(" ")) {
        current.rightLines.add(newLine);
        if (newLine < minNew) minNew = newLine;
        if (newLine > maxNew) maxNew = newLine;
        if (oldLine < minOld) minOld = oldLine;
        if (oldLine > maxOld) maxOld = oldLine;
        oldLine += 1;
        newLine += 1;
      }
    }
  }
  finalize();
  return hunks;
}

export function isRangeInSingleHunk(
  hunks: HunkRange[],
  startLine: number,
  endLine: number,
): boolean {
  if (
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine
  ) {
    return false;
  }
  for (const hunk of hunks) {
    if (hunk.rightLines.size === 0) continue;
    if (startLine < hunk.newStart || endLine > hunk.newEnd) continue;
    let allPresent = true;
    for (let ln = startLine; ln <= endLine; ln += 1) {
      if (!hunk.rightLines.has(ln)) {
        allPresent = false;
        break;
      }
    }
    if (allPresent) return true;
  }
  return false;
}

export function extractReferencedRelativePaths(
  docPath: string,
  markdownSource: string,
): Set<string> {
  const out = new Set<string>();
  const lastSlash = docPath.lastIndexOf("/");
  const baseDir = lastSlash >= 0 ? docPath.slice(0, lastSlash) : "";

  const linkRe = /!?\[[^\]]*\]\(\s*<?([^)\s>"]+)>?(?:\s+"[^"]*")?\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(markdownSource)) !== null) {
    const rawTarget = m[1];
    if (!rawTarget) continue;
    if (rawTarget.startsWith("#") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(rawTarget)) continue;
    const joined = baseDir ? `${baseDir}/${rawTarget}` : rawTarget;
    const normalized = normalizeRepoPath(joined);
    if (normalized) {
      out.add(normalized);
    }
  }
  return out;
}

export function validateTargetInput(raw: unknown): { target?: Target; error?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "target must be an object" };
  }
  const obj = raw as Record<string, unknown>;
  const path = normalizeRepoPath(typeof obj.path === "string" ? obj.path : null);
  if (!path) {
    return { error: "target.path must be a valid repository-relative path" };
  }
  if (obj.start === -1 && obj.end === -1 && obj.quote === "") { obj.start = 0; obj.end = 0; }
  if (typeof obj.start !== "number" || !Number.isInteger(obj.start) || obj.start < 0) {
    return { error: "target.start must be a non-negative integer" };
  }
  if (typeof obj.end !== "number" || !Number.isInteger(obj.end) || obj.end < obj.start) {
    return { error: "target.end must be an integer >= target.start" };
  }
  if (typeof obj.quote !== "string") {
    return { error: "target.quote must be a string" };
  }
  if (obj.quote.length > 16384) {
    return { error: "target.quote exceeds maximum length" };
  }

  const target: Target = {
    path,
    start: obj.start,
    end: obj.end,
    quote: obj.quote,
  };

  if (obj.prefix !== undefined) {
    if (typeof obj.prefix !== "string" || obj.prefix.length > 256) {
      return { error: "target.prefix must be a string up to 256 characters" };
    }
    target.prefix = obj.prefix;
  }
  if (obj.suffix !== undefined) {
    if (typeof obj.suffix !== "string" || obj.suffix.length > 256) {
      return { error: "target.suffix must be a string up to 256 characters" };
    }
    target.suffix = obj.suffix;
  }
  if (obj.asset !== undefined) {
    const asset = normalizeRepoPath(typeof obj.asset === "string" ? obj.asset : null);
    if (!asset) {
      return { error: "target.asset must be a valid repository-relative path" };
    }
    target.asset = asset;
  }
  if (obj.digest !== undefined) {
    if (typeof obj.digest !== "string" || obj.digest.length > 128) {
      return { error: "target.digest must be a valid digest string" };
    }
    target.digest = obj.digest;
  }
  if (obj.region !== undefined) {
    if (
      !Array.isArray(obj.region) ||
      obj.region.length !== 4 ||
      !obj.region.every(
        (n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1,
      )
    ) {
      return { error: "target.region must be four numbers in [0, 1]" };
    }
    target.region = [obj.region[0], obj.region[1], obj.region[2], obj.region[3]];
  }
  if (obj.time !== undefined) {
    if (typeof obj.time !== "number" || !Number.isFinite(obj.time) || obj.time < 0) {
      return { error: "target.time must be a non-negative finite number" };
    }
    target.time = obj.time;
  }
  if (obj.step !== undefined) {
    if (typeof obj.step !== "string" || !obj.step.trim() || obj.step.length > 128) {
      return { error: "target.step must be a non-empty string up to 128 characters" };
    }
    target.step = obj.step.trim();
  }

  return { target };
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function buildBoundedAnchorMarker(envelope: AnchorEnvelope): string {
  const clone: AnchorEnvelope = {
    v: 1,
    id: envelope.id,
    repo: envelope.repo,
    revision: envelope.revision,
    target: { ...envelope.target },
  };

  const encode = (env: AnchorEnvelope): string => {
    const b64 = Buffer.from(JSON.stringify(env), "utf8").toString("base64");
    return `${MARKER_PREFIX}${b64}${MARKER_SUFFIX}`;
  };

  let marker = encode(clone);
  if (Buffer.byteLength(marker, "utf8") <= MAX_MARKER_BYTES) {
    return marker;
  }

  // Progressively bound quote/prefix/suffix while retaining digest for long selections
  if (clone.target.quote.length > MAX_VISIBLE_QUOTE_CHARS) {
    clone.target.digest = clone.target.digest ?? `sha256:${sha256Hex(clone.target.quote)}`;
    clone.target.quote = `${clone.target.quote.slice(0, MAX_VISIBLE_QUOTE_CHARS)}…`;
  }
  if (clone.target.prefix && clone.target.prefix.length > 48) {
    clone.target.prefix = clone.target.prefix.slice(-48);
  }
  if (clone.target.suffix && clone.target.suffix.length > 48) {
    clone.target.suffix = clone.target.suffix.slice(0, 48);
  }
  marker = encode(clone);
  if (Buffer.byteLength(marker, "utf8") <= MAX_MARKER_BYTES) {
    return marker;
  }

  // Final tight bound if still over 8 KiB
  delete clone.target.prefix;
  delete clone.target.suffix;
  clone.target.quote = clone.target.quote.slice(0, 200);
  marker = encode(clone);
  if (Buffer.byteLength(marker, "utf8") > MAX_MARKER_BYTES) {
    throw new Error("Anchor metadata exceeds 8 KiB limit");
  }
  return marker;
}

export function formatCommentBody(params: {
  owner: string;
  repo: string;
  revision: string;
  target: Target;
  body: string;
  scope: "line" | "file" | "conversation";
  githubWebOrigin: string;
  uuid: string;
}): string {
  const { owner, repo, revision, target, body, scope, githubWebOrigin, uuid } = params;
  const parts: string[] = [];

  const lineLabel =
    target.start >= 1
      ? target.end > target.start
        ? `L${target.start}–L${target.end}`
        : `L${target.start}`
      : "";

  const headerBits: string[] = [];
  if (scope === "conversation") {
    const fileUrl = `${githubWebOrigin}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${revision}/${encodeRepoPath(target.path)}${target.start >= 1 ? `#L${target.start}` : ""}`;
    headerBits.push(`[${target.path}](${fileUrl})`);
  } else {
    headerBits.push(target.path);
  }
  if (lineLabel) headerBits.push(lineLabel);
  if (target.asset) headerBits.push(`asset \`${target.asset}\``);
  if (target.step) headerBits.push(`step \`${target.step}\``);
  if (target.region) {
    headerBits.push(`circled region: ${formatRegionDescription(target.region)}`);
  }
  if (typeof target.time === "number") {
    headerBits.push(`time ${Number((target.time / 1000).toFixed(3))}s`);
  }

  parts.push(`**${headerBits.join(" · ")}**`);

  const trimmedQuote = target.quote.trim();
  if (trimmedQuote) {
    const visibleQuote =
      trimmedQuote.length > MAX_VISIBLE_QUOTE_CHARS
        ? `${trimmedQuote.slice(0, MAX_VISIBLE_QUOTE_CHARS)}…`
        : trimmedQuote;
    const quotedLines = visibleQuote
      .split(/\r?\n/)
      .map((l) => `> ${l}`)
      .join("\n");
    parts.push(quotedLines);
  }

  parts.push(body.trim());

  const marker = buildBoundedAnchorMarker({
    v: 1,
    id: uuid,
    repo: `${owner}/${repo}`.toLowerCase(),
    revision,
    target,
  });

  return `${parts.join("\n\n")}\n\n${marker}`;
}

export interface ParsedCommentResult {
  body: string;
  target: Target;
  anchorId?: string;
  hasValidAnchor: boolean;
}

export function parseCommentBody(params: {
  rawBody: string;
  repoFullName: string;
  nativePath?: string | null;
  nativeStartLine?: number | null;
  nativeEndLine?: number | null;
}): ParsedCommentResult {
  const { rawBody, repoFullName, nativePath, nativeStartLine, nativeEndLine } = params;

  const markerMatch = MARKER_RE.exec(rawBody);
  const visibleBody = rawBody.replace(MARKER_RE, "").trim();

  // Attempt to parse structured envelope from visible body (header + optional quote + note)
  const parsedVisible = parseVisibleEnvelope(visibleBody);

  const fallbackPath = nativePath ? normalizeRepoPath(nativePath) ?? "" : "";
  const fallbackEnd =
    typeof nativeEndLine === "number" && nativeEndLine > 0
      ? nativeEndLine
      : typeof nativeStartLine === "number" && nativeStartLine > 0
        ? nativeStartLine
        : 0;
  const fallbackStart =
    typeof nativeStartLine === "number" && nativeStartLine > 0
      ? nativeStartLine
      : fallbackEnd;

  let validAnchor: AnchorEnvelope | null = null;
  if (markerMatch && Buffer.byteLength(markerMatch[0], "utf8") <= MAX_MARKER_BYTES) {
    validAnchor = decodeAndValidateAnchor(markerMatch[1]!, repoFullName, fallbackPath);
  }

  if (validAnchor) {
    const target: Target = { ...validAnchor.target };

    // A changed visible quote overrides conflicting metadata (per protocol.md)
    if (
      parsedVisible.quote !== null &&
      parsedVisible.quote !== target.quote &&
      !parsedVisible.quote.endsWith("…")
    ) {
      target.quote = parsedVisible.quote;
      delete target.prefix;
      delete target.suffix;
    }

    // If native line numbers exist on GitHub (e.g. GitHub updated line after push),
    // preserve anchor target lines when valid, or fill from native if anchor had 0.
    if (target.start === 0 && fallbackStart > 0) {
      target.start = fallbackStart;
      target.end = Math.max(fallbackStart, fallbackEnd);
    }

    return {
      body: parsedVisible.note ?? visibleBody,
      target,
      anchorId: validAnchor.id,
      hasValidAnchor: true,
    };
  }

  // Fallback when marker is absent, stripped, or invalid
  const target: Target = {
    path: fallbackPath,
    start: fallbackStart,
    end: fallbackEnd,
    quote: parsedVisible.quote ?? "",
  };

  return {
    body: parsedVisible.note ?? visibleBody,
    target,
    hasValidAnchor: false,
  };
}

function decodeAndValidateAnchor(
  b64: string,
  expectedRepoFullName: string,
  enclosingNativePath: string,
): AnchorEnvelope | null {
  try {
    const jsonText = Buffer.from(b64, "base64").toString("utf8");
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (parsed.v !== 1) return null;
    if (typeof parsed.id !== "string" || !parsed.id.trim() || parsed.id.length > 128) return null;
    if (
      typeof parsed.repo !== "string" ||
      parsed.repo.toLowerCase() !== expectedRepoFullName.toLowerCase()
    ) {
      return null;
    }
    if (!isValidSha(parsed.revision as string)) return null;

    const validated = validateTargetInput(parsed.target);
    if (!validated.target) return null;

    // Match enclosing path when this is a native file/line review thread
    if (
      enclosingNativePath &&
      validated.target.path !== enclosingNativePath &&
      validated.target.asset !== enclosingNativePath
    ) {
      return null;
    }

    return {
      v: 1,
      id: parsed.id,
      repo: parsed.repo,
      revision: parsed.revision as string,
      target: validated.target,
    };
  } catch {
    return null;
  }
}

function parseVisibleEnvelope(visibleBody: string): { quote: string | null; note: string | null } {
  // Matches our generated format:
  // **header...**\n\n> quote...\n\nnote
  // or **header...**\n\nnote
  const lines = visibleBody.split(/\r?\n/);
  const firstLine = lines[0]?.trim() ?? "";
  if (lines.length < 2 || !firstLine.startsWith("**") || !firstLine.endsWith("**") || firstLine.length <= 4) {
    return { quote: null, note: null };
  }

  let idx = 1;
  while (idx < lines.length && lines[idx]!.trim() === "") idx += 1;
  if (idx >= lines.length) return { quote: null, note: null };

  let quote: string | null = null;
  if (lines[idx]!.startsWith(">")) {
    const qLines: string[] = [];
    while (idx < lines.length && lines[idx]!.startsWith(">")) {
      qLines.push(lines[idx]!.replace(/^>\s?/, ""));
      idx += 1;
    }
    quote = qLines.join("\n").trim();
    while (idx < lines.length && lines[idx]!.trim() === "") idx += 1;
  }

  const remaining = lines.slice(idx).join("\n").trim();
  if (!remaining) {
    return { quote, note: visibleBody };
  }
  return { quote, note: remaining };
}

export function extractAnchorUuid(rawBody: string): string | null {
  const m = MARKER_RE.exec(rawBody);
  if (!m) return null;
  if (Buffer.byteLength(m[0], "utf8") > MAX_MARKER_BYTES) return null;
  try {
    const parsed = JSON.parse(Buffer.from(m[1]!, "base64").toString("utf8")) as Record<
      string,
      unknown
    >;
    return typeof parsed?.id === "string" ? parsed.id : null;
  } catch {
    return null;
  }
}
