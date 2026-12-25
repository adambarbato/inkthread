import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type PointerEvent,
  type ReactNode,
} from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Element, Root } from "hast";
import type { Review, Target } from "../src/types";
import "./reader.css";

interface ReaderProps {
  review: Review;
  assetUrl: (path: string) => string;
  onTarget: (target: Target) => void;
  onOpen: (path: string) => void;
  onEdit?: (line: number) => void;
  active?: Target;
  theme?: "light" | "dark";
}

const imagePattern = /\.(?:png|jpe?g|webp|gif|svg)$/i;
const videoPattern = /\.(?:mp4|webm)$/i;
const markdownPattern = /\.(?:md|markdown)$/i;
const richLinkPattern = /\.(?:mmd|steps\.json|mp4|webm)$/i;
const blockTags = new Set(
  "p h1 h2 h3 h4 h5 h6 li td th pre blockquote".split(" "),
);
const entityPattern = /^&(?:#[0-9]{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/i;
const decoder =
  typeof document === "undefined" ? null : document.createElement("textarea");

function relativePath(owner: string, reference: string) {
  const raw = reference.split("#", 1)[0];
  if (!raw || /^[\/\\]|^[a-z][a-z\d+.-]*:/i.test(raw) || /%2f|%5c/i.test(raw))
    return;
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return;
  }
  if (
    /[\\\u0000-\u001f\u007f]/.test(path) ||
    /%[\da-f]{2}/i.test(path) ||
    path.includes("?")
  )
    return;
  const parts = owner.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return;
      parts.pop();
    } else {
      if (part.toLowerCase() === ".git") return;
      parts.push(part);
    }
  }
  return parts.join("/") || undefined;
}

function externalUrl(url: string) {
  return /^(?:https?:\/\/|mailto:)/i.test(url) ? url : undefined;
}

function markedTree() {
  return (tree: Root) => {
    function walk(parent: Root | Element, inBlock: boolean) {
      parent.children = parent.children.map((child) => {
        if (child.type === "element") {
          const position = child.position;
          const isBlock = blockTags.has(child.tagName) && !!position;
          if (isBlock) {
            child.properties.dataMdBlock = "";
            child.properties.dataStart = position.start.line;
            child.properties.dataEnd = position.end.line;
          }
          if (child.tagName === "p" && child.children.some(hasRichChild))
            child.tagName = "div";
          walk(child, inBlock || isBlock);
        }
        if (child.type !== "text" || !inBlock || !child.value) return child;
        return {
          type: "element",
          tagName: "span",
          properties: {
            dataMdLeaf: "",
            dataOffset:
              child.position?.start.offset ??
              (parent.type === "element" && parent.tagName === "code"
                ? parent.position?.start.offset
                : undefined) ??
              -1,
            dataLimit:
              child.position?.end.offset ??
              (parent.type === "element" && parent.tagName === "code"
                ? parent.position?.end.offset
                : undefined) ??
              -1,
          },
          children: [child],
        } satisfies Element;
      });
    }
    walk(tree, false);
  };
}

function hasRichChild(node: Element["children"][number]): boolean {
  if (node.type !== "element") return false;
  if (node.tagName === "img") return true;
  if (node.tagName === "a") {
    const href = String(node.properties.href ?? "").split("#", 1)[0];
    if (richLinkPattern.test(href) || node.properties.title === "include")
      return true;
  }
  return node.children.some(hasRichChild);
}

function offsetLines(source: string) {
  const lines = [1];
  let line = 1;
  for (let index = 0; index < source.length; index++) {
    if (
      source[index] === "\n" ||
      (source[index] === "\r" && source[index + 1] !== "\n")
    )
      line++;
    lines.push(line);
  }
  return lines;
}

function matchLeaf(
  source: string,
  value: string,
  offset: number,
  limit: number,
) {
  if (offset < 0 || limit < offset) return;
  const raw = source.slice(offset, limit);
  const offsets: number[] = [];
  let cursor = 0;
  while (offsets.length < value.length && cursor < raw.length) {
    let token = raw[cursor];
    let width = 1;
    if (token === "\\" && /^[!-/:-@\[-`{-~]$/.test(raw[cursor + 1] ?? "")) {
      token = raw[cursor + 1];
      width = 2;
    } else if (token === "&" && decoder) {
      const entity = raw.slice(cursor, cursor + 34).match(entityPattern)?.[0];
      if (entity) {
        decoder.innerHTML = entity;
        token = decoder.value;
        width = entity.length;
      }
    } else if (raw.startsWith("\r\n", cursor)) {
      token = "\n";
      width = 2;
    }
    if (
      value.startsWith(token, offsets.length) ||
      (/\s/.test(token) && /\s/.test(value[offsets.length]))
    ) {
      for (let index = 0; index < token.length; index++)
        offsets.push(offset + cursor + (width === 1 ? index : 0));
    }
    cursor += width;
  }
  return offsets.length === value.length ? offsets : undefined;
}

interface VisibleCharacter {
  value: string;
  node: Text;
  offset: number;
  line: number;
  block: HTMLElement;
  mapped: boolean;
}

function visibleCharacters(owner: HTMLElement, source: string) {
  const sourceLines = offsetLines(source);
  const characters: VisibleCharacter[] = [];
  let whitespace: VisibleCharacter | undefined;
  for (const leaf of owner.querySelectorAll<HTMLElement>(
    "[data-md-leaf], br",
  )) {
    if (
      leaf.closest("[data-source-path]") !== owner ||
      leaf.closest("[data-reader-control]")
    )
      continue;
    if (leaf.tagName === "BR") {
      const previous = characters.at(-1);
      if (previous) whitespace ??= { ...previous, value: " " };
      continue;
    }
    const node = leaf.firstChild;
    const block = leaf.closest<HTMLElement>("[data-md-block]");
    if (node?.nodeType !== Node.TEXT_NODE || !block) continue;
    const text = node as Text;
    const offsets = matchLeaf(
      source,
      text.data,
      Number(leaf.dataset.offset),
      Number(leaf.dataset.limit),
    );
    for (let offset = 0; offset < text.length; offset++) {
      const value = text.data[offset];
      const character = {
        value,
        node: text,
        offset,
        line: offsets
          ? sourceLines[offsets[offset]]
          : Number(block.dataset.start),
        block,
        mapped: !!offsets,
      };
      if (/\s/.test(value)) {
        whitespace ??= character;
        continue;
      }
      const previous = characters.at(-1);
      if (previous && previous.block !== block)
        characters.push({ ...character, value: "\n" });
      else if (previous && whitespace)
        characters.push({ ...whitespace, value: " " });
      whitespace = undefined;
      characters.push(character);
    }
  }
  return characters;
}

function stringOf(characters: VisibleCharacter[]) {
  return characters.map(({ value }) => value).join("");
}

function inRange(range: Range, { node, offset }: VisibleCharacter) {
  return (
    range.intersectsNode(node) &&
    (range.startContainer !== node || offset >= range.startOffset) &&
    (range.endContainer !== node || offset < range.endOffset)
  );
}

function excerpt(source: string, start: number, end: number) {
  return source
    .split(/\r\n?|\n/)
    .slice(start - 1, end)
    .join("\n")
    .slice(0, 800);
}

function graphFor(rootPath: string) {
  return {
    files: new Set([rootPath]),
    requests: new Map<string, Promise<string>>(),
    expandedBytes: 0,
  };
}

type Graph = ReturnType<typeof graphFor>;
type TextResult = { text: string } | { error: string };

async function readText(url: string, maximum: number) {
  const response = await fetch(url, { mode: "same-origin", redirect: "error" });
  if (!response.ok || !response.body)
    throw new Error(`File could not be loaded (${response.status}).`);
  const stream = response.body.getReader();
  const decode = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await stream.read();
      if (done) return text + decode.decode();
      bytes += value.byteLength;
      if (bytes > maximum) throw new Error("File is too large to display.");
      text += decode.decode(value, { stream: true });
    }
  } finally {
    await stream.cancel().catch(() => undefined);
  }
}

function useRemoteText(
  url: string,
  maximum: number,
  options?: { graph: Graph; path: string; depth: number },
) {
  const [result, setResult] = useState<{ url: string; data: TextResult }>();
  const graph = options?.graph;
  const path = options?.path;
  const depth = options?.depth;
  useEffect(() => {
    let current = true;
    let request: Promise<string>;
    if (graph && path) {
      if (!graph.files.has(path) && graph.files.size >= 50) {
        setResult({
          url,
          data: { error: "Document reached its 50-file include limit." },
        });
        return;
      }
      graph.files.add(path);
      request = graph.requests.get(url) ?? readText(url, maximum);
      graph.requests.set(url, request);
    } else {
      request = readText(url, maximum);
    }
    request
      .then((text) => {
        if (!current) return;
        if (graph) {
          const bytes = new TextEncoder().encode(text).byteLength;
          if (graph.expandedBytes + bytes > 1_000_000) {
            setResult({
              url,
              data: { error: "Included Markdown is too large." },
            });
            return;
          }
          graph.expandedBytes += bytes;
        }
        setResult({ url, data: { text } });
      })
      .catch((error: unknown) => {
        if (current)
          setResult({
            url,
            data: {
              error:
                error instanceof Error
                  ? error.message
                  : "File could not be loaded.",
            },
          });
      });
    return () => {
      current = false;
    };
  }, [url, maximum, graph, path, depth]);
  return result?.url === url ? result.data : undefined;
}

async function digestBytes(bytes: ArrayBuffer) {
  if (!globalThis.crypto?.subtle) return;
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function assetDigest(url: string) {
  try {
    const response = await fetch(url, {
      mode: "same-origin",
      redirect: "error",
    });
    if (!response.ok || !response.body) return;
    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBufferLike>[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 32 * 1024 * 1024) return;
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return await digestBytes(bytes.buffer);
  } catch {
    return;
  }
}

interface DocumentProps {
  path: string;
  source: string;
  chain: string[];
  graph: Graph;
  assetUrl: ReaderProps["assetUrl"];
  onOpen: ReaderProps["onOpen"];
  onEdit?: ReaderProps["onEdit"];
  onTarget: ReaderProps["onTarget"];
  active?: Target;
  theme?: "light" | "dark";
}

function mediaTarget(
  path: string,
  position: Element["position"],
  quote: string,
  asset?: string,
): Target {
  return {
    path,
    start: position?.start.line ?? 1,
    end: position?.end.line ?? 1,
    quote,
    asset,
  };
}

function sameTarget(active: Target | undefined, base: Target) {
  return (
    active?.path === base.path &&
    active.asset === base.asset &&
    active.start === base.start &&
    active.end === base.end
  );
}

function TargetButton({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button className="reader-control" type="button" onClick={onClick}>
      {children}
    </button>
  );
}

function targetWithAsset(
  target: Target,
  url: string,
  onTarget: ReaderProps["onTarget"],
) {
  void assetDigest(url).then((digest) => onTarget({ ...target, digest }));
}

function Figure({
  url,
  base,
  onTarget,
  active,
}: {
  url: string;
  base: Target;
  onTarget: ReaderProps["onTarget"];
  active?: Target;
}) {
  const [failed, setFailed] = useState(false);
  const [regionMode, setRegionMode] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [draft, setDraft] = useState<Target["region"]>();
  const point = useRef<[number, number] | null>(null);
  const [keyboardRegion, setKeyboardRegion] = useState<
    [number, number, number, number]
  >([50, 50, 20, 20]);
  const keyboardEllipse = keyboardRegion.map(
    (value) => value / 100,
  ) as NonNullable<Target["region"]>;
  const keyboardValid =
    keyboardRegion[2] > 0 &&
    keyboardRegion[3] > 0 &&
    keyboardRegion[2] <= Math.min(keyboardRegion[0], 100 - keyboardRegion[0]) &&
    keyboardRegion[3] <= Math.min(keyboardRegion[1], 100 - keyboardRegion[1]);
  const annotation = sameTarget(active, base) ? active?.region : undefined;
  const region =
    draft ?? (regionMode && keyboardValid ? keyboardEllipse : annotation);

  function coordinates(event: PointerEvent<HTMLSpanElement>) {
    const { left, top, width, height } =
      event.currentTarget.getBoundingClientRect();
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    return [
      clamp((event.clientX - left) / width),
      clamp((event.clientY - top) / height),
    ] as const;
  }

  function ellipse(event: PointerEvent<HTMLSpanElement>): Target["region"] {
    if (!point.current) return;
    const [x, y] = coordinates(event);
    const [startX, startY] = point.current;
    return [
      (startX + x) / 2,
      (startY + y) / 2,
      Math.abs(startX - x) / 2,
      Math.abs(startY - y) / 2,
    ];
  }

  return (
    <span className="reader-media reader-figure" data-asset={base.asset}>
      {failed ? (
        <span className="reader-media-status">
          Image unavailable. {base.quote}
        </span>
      ) : (
        <span className="reader-figure-scroll">
          <span
            className={`reader-image-surface${regionMode ? " reader-drawing" : ""}${zoom ? " reader-image-zoom" : ""}`}
            onPointerDown={(event) => {
              if (!regionMode || event.button !== 0) return;
              const [x, y] = coordinates(event);
              point.current = [x, y];
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => setDraft(ellipse(event))}
            onPointerUp={(event) => {
              const selected = ellipse(event);
              point.current = null;
              setDraft(undefined);
              if (!selected || selected[2] < 0.004 || selected[3] < 0.004)
                return;
              setRegionMode(false);
              targetWithAsset({ ...base, region: selected }, url, onTarget);
            }}
            onPointerCancel={() => {
              point.current = null;
              setDraft(undefined);
            }}
          >
            <img
              src={url}
              alt={base.quote}
              draggable={false}
              loading="lazy"
              onError={() => setFailed(true)}
            />
            {region && (
              <span
                className="reader-ellipse"
                style={{
                  left: `${(region[0] - region[2]) * 100}%`,
                  top: `${(region[1] - region[3]) * 100}%`,
                  width: `${region[2] * 200}%`,
                  height: `${region[3] * 200}%`,
                }}
              />
            )}
          </span>
        </span>
      )}
      {base.quote && <span className="reader-caption">{base.quote}</span>}
      {!failed && (
        <span className="reader-media-controls" data-reader-control="">
          <TargetButton onClick={() => setZoom(!zoom)}>
            {zoom ? "Reset zoom" : "Zoom"}
          </TargetButton>
          <TargetButton onClick={() => targetWithAsset(base, url, onTarget)}>
            Comment on figure
          </TargetButton>
          {base.asset?.toLowerCase().endsWith(".svg") && (
            <SvgPicker {...{ url, base, onTarget }} />
          )}
          <TargetButton onClick={() => setRegionMode(!regionMode)}>
            {regionMode ? "Cancel region" : "Mark region"}
          </TargetButton>
        </span>
      )}
      {regionMode && (
        <span className="reader-region-controls" data-reader-control="">
          <span className="reader-media-status">
            Drag across the image, or enter the ellipse coordinates as
            percentages.
          </span>
          {["Center X", "Center Y", "Radius X", "Radius Y"].map(
            (label, index) => (
              <label key={label}>
                {label}
                <input
                  type="number"
                  min={index < 2 ? 0 : 1}
                  max={index < 2 ? 100 : 50}
                  value={keyboardRegion[index]}
                  onChange={(event) => {
                    const next = [...keyboardRegion] as typeof keyboardRegion;
                    next[index] = Number(event.currentTarget.value);
                    setKeyboardRegion(next);
                  }}
                />
              </label>
            ),
          )}
          <button
            type="button"
            className="reader-control"
            disabled={!keyboardValid}
            onClick={() => {
              setRegionMode(false);
              targetWithAsset(
                { ...base, region: keyboardEllipse },
                url,
                onTarget,
              );
            }}
          >
            Comment on region
          </button>
        </span>
      )}
    </span>
  );
}

interface WalkthroughStep {
  id: string;
  label: string;
  rect: [number, number, number, number];
}

function validateSteps(text: string, path: string) {
  try {
    const manifest = JSON.parse(text);
    if (
      manifest?.version !== 1 ||
      typeof manifest.image !== "string" ||
      !Array.isArray(manifest.steps) ||
      manifest.steps.length < 1 ||
      manifest.steps.length > 100
    )
      return;
    const file = relativePath(path, manifest.image);
    if (!file || !imagePattern.test(file)) return;
    const seen = new Set<string>();
    const steps: WalkthroughStep[] = [];
    for (const step of manifest.steps) {
      if (
        !step ||
        typeof step.id !== "string" ||
        !/^[\w.-]{1,80}$/.test(step.id) ||
        seen.has(step.id) ||
        typeof step.label !== "string" ||
        !step.label.trim() ||
        step.label.length > 300 ||
        !Array.isArray(step.rect) ||
        step.rect.length !== 4 ||
        step.rect.some(
          (value: unknown) =>
            typeof value !== "number" ||
            !Number.isFinite(value) ||
            value < 0 ||
            value > 1,
        )
      )
        return;
      const [x, y, width, height] = step.rect;
      if (!width || !height || x + width > 1 || y + height > 1) return;
      seen.add(step.id);
      steps.push({
        id: step.id,
        label: step.label,
        rect: [x, y, width, height],
      });
    }
    return { file, steps };
  } catch {
    return;
  }
}

function Walkthrough({
  path,
  label,
  base,
  assetUrl,
  onTarget,
  active,
}: {
  path: string;
  label: ReactNode;
  base: Target;
  assetUrl: ReaderProps["assetUrl"];
  onTarget: ReaderProps["onTarget"];
  active?: Target;
}) {
  const url = assetUrl(path);
  const result = useRemoteText(url, 64 * 1024);
  const manifest = useMemo(
    () =>
      result && "text" in result ? validateSteps(result.text, path) : undefined,
    [path, result],
  );
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    if (!manifest || !sameTarget(active, base)) return;
    const found = manifest.steps.findIndex((step) => step.id === active?.step);
    if (found >= 0) {
      setIndex(found);
      setPlaying(false);
    }
  }, [active, manifest, base.path, base.asset, base.start, base.end]);

  useEffect(() => {
    if (!playing || !manifest || index >= manifest.steps.length - 1) return;
    const timer = window.setTimeout(() => setIndex(index + 1), 1800);
    return () => window.clearTimeout(timer);
  }, [index, manifest, playing]);

  if (!manifest)
    return (
      <span className="reader-media reader-media-status" data-asset={path}>
        <a href={url} download>
          {label}
        </a>{" "}
        ·{" "}
        {result
          ? "error" in result
            ? result.error
            : "Invalid walkthrough manifest."
          : "Loading walkthrough…"}
      </span>
    );
  const step = manifest.steps[Math.min(index, manifest.steps.length - 1)];
  const [x, y, width, height] = step.rect;
  const last = index >= manifest.steps.length - 1;
  return (
    <span className="reader-media reader-walkthrough" data-asset={path}>
      <span className="reader-media-title">{label}</span>
      {imageFailed ? (
        <span className="reader-media-status">
          Walkthrough image unavailable.
        </span>
      ) : (
        <span className="reader-image-surface">
          <img
            src={assetUrl(manifest.file)}
            alt={base.quote}
            loading="lazy"
            onError={() => setImageFailed(true)}
          />
          <span
            className="reader-step-ring"
            style={{
              left: `${x * 100}%`,
              top: `${y * 100}%`,
              width: `${width * 100}%`,
              height: `${height * 100}%`,
            }}
          />
        </span>
      )}
      <span className="reader-caption" aria-live="polite">
        {step.label}
      </span>
      <span className="reader-media-controls" data-reader-control="">
        <button
          type="button"
          className="reader-control"
          disabled={index === 0}
          onClick={() => {
            setPlaying(false);
            setIndex(index - 1);
          }}
        >
          Previous
        </button>
        <label className="reader-step-slider">
          <span>
            {index + 1} / {manifest.steps.length}
          </span>
          <input
            type="range"
            aria-label="Walkthrough step"
            min="0"
            max={manifest.steps.length - 1}
            value={index}
            onChange={(event) => {
              setPlaying(false);
              setIndex(Number(event.currentTarget.value));
            }}
          />
        </label>
        <button
          type="button"
          className="reader-control"
          disabled={last}
          onClick={() => {
            setPlaying(false);
            setIndex(index + 1);
          }}
        >
          Next
        </button>
        <TargetButton
          onClick={() => {
            if (playing && !last) setPlaying(false);
            else {
              if (last) setIndex(0);
              setPlaying(true);
            }
          }}
        >
          {playing && !last ? "Pause" : "Play"}
        </TargetButton>
        <TargetButton
          onClick={() =>
            targetWithAsset(
              { ...base, quote: step.label, step: step.id },
              url,
              onTarget,
            )
          }
        >
          Comment on step
        </TargetButton>
      </span>
    </span>
  );
}

function Video({
  url,
  captions,
  base,
  onTarget,
  active,
}: {
  url: string;
  captions: string;
  base: Target;
  onTarget: ReaderProps["onTarget"];
  active?: Target;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [hasCaptions, setHasCaptions] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(captions, {
      method: "HEAD",
      mode: "same-origin",
      redirect: "error",
      signal: controller.signal,
    })
      .then((response) =>
        setHasCaptions(
          response.ok &&
            !!response.headers.get("Content-Type")?.includes("text/vtt"),
        ),
      )
      .catch(() => undefined);
    return () => controller.abort();
  }, [captions]);
  function seek() {
    const video = ref.current;
    if (
      video &&
      video.readyState > 0 &&
      sameTarget(active, base) &&
      active?.time !== undefined
    ) {
      video.pause();
      video.currentTime = Math.min(active.time / 1000, video.duration);
    }
  }
  useEffect(seek, [active, base.path, base.asset, base.start, base.end]);
  return (
    <span className="reader-media reader-video" data-asset={base.asset}>
      {failed ? (
        <span className="reader-media-status">Video unavailable.</span>
      ) : (
        <video
          ref={ref}
          aria-label={base.quote}
          src={url}
          controls
          playsInline
          preload="metadata"
          onLoadedMetadata={seek}
          onError={() => setFailed(true)}
        >
          {hasCaptions && (
            <track kind="captions" src={captions} label="Captions" />
          )}
        </video>
      )}
      <span className="reader-caption">{base.quote}</span>
      {!failed && (
        <span className="reader-media-controls" data-reader-control="">
          <TargetButton
            onClick={() => {
              if (!ref.current) return;
              ref.current.pause();
              targetWithAsset(
                { ...base, time: Math.round(ref.current.currentTime * 1000) },
                url,
                onTarget,
              );
            }}
          >
            Comment at current time
          </TargetButton>
        </span>
      )}
    </span>
  );
}

let diagramNumber = 0;
let mermaidEngine: Promise<(typeof import("mermaid"))["default"]> | undefined;
let mermaidRenderQueue: Promise<unknown> = Promise.resolve();

// Inspect inert XML only. The untrusted document never enters the page.
function diagramLabels(svg: string) {
  const xml = new DOMParser().parseFromString(svg, "image/svg+xml");
  const labels = Array.from(xml.querySelectorAll("text,foreignObject"))
    .map((node) => node.textContent?.replace(/\s+/g, " ").trim().slice(0, 160))
    .filter((s): s is string => !!s)
    .slice(0, 250);
  return labels.map((label, i) =>
    labels.indexOf(label) === labels.lastIndexOf(label)
      ? label
      : label + " (#" + (i + 1) + ")",
  );
}
function ElementPicker({
  labels,
  base,
  url,
  onTarget,
}: {
  labels: string[];
  base: Target;
  url?: string;
  onTarget: ReaderProps["onTarget"];
}) {
  const { active } = useDocumentContext();
  if (!labels.length) return null;
  const selected = sameTarget(active, base) ? active?.quote : "";
  return (
    <select
      className="reader-control"
      aria-label="Comment on diagram element"
      value=""
      title={selected || "Choose a diagram label"}
      onChange={(e) => {
        const quote = e.target.value;
        if (!quote) return;
        const target = { ...base, quote };
        if (url) targetWithAsset(target, url, onTarget);
        else onTarget(target);
      }}
    >
      <option value="" disabled>
        {selected && labels.includes(selected)
          ? "Element: " + selected
          : "Comment on element…"}
      </option>
      {labels.map((label, i) => (
        <option key={i} value={label}>
          {label}
        </option>
      ))}
    </select>
  );
}
function SvgPicker({
  url,
  base,
  onTarget,
}: {
  url: string;
  base: Target;
  onTarget: ReaderProps["onTarget"];
}) {
  const result = useRemoteText(url, 512 * 1024);
  const labels = useMemo(
    () => (result && "text" in result ? diagramLabels(result.text) : []),
    [result],
  );
  return <ElementPicker {...{ labels, url, base, onTarget }} />;
}

function Diagram({
  source,
  base,
  onTarget,
  url,
  theme = "light",
}: {
  source: string;
  base: Target;
  onTarget: ReaderProps["onTarget"];
  url?: string;
  theme?: "light" | "dark";
}) {
  const [labels, setLabels] = useState<string[]>([]);
  const [image, setImage] = useState<string>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    let objectUrl: string | undefined;
    const diagram = source.trim();
    if (
      diagram.length > 20_000 ||
      !/^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|journey|mindmap|timeline|quadrantChart|requirementDiagram|gitGraph|xychart-beta)\b/.test(
        diagram,
      ) ||
      /%%\s*\{|^\s*(?:---|click\b)|<|(?:href|src)\s*=|(?:icon|img)\s*:|url\s*\(/im.test(
        diagram,
      )
    ) {
      setError(true);
      return;
    }
    mermaidEngine ??= import("mermaid").then(({ default: mermaid }) => mermaid);
    const timer = window.setTimeout(() => {
      if (live) setError(true);
    }, 5000);
    const runRender = async () => {
      const engine = await mermaidEngine!;
      if (!live) return;
      engine.initialize({
        startOnLoad: false,
        securityLevel: "stricter",
        maxTextSize: 20_000,
        maxEdges: 250,
        suppressErrorRendering: true,
        theme: theme === "dark" ? "dark" : "default",
      });
      const result = await engine.render(
        `review-diagram-${diagramNumber++}`,
        diagram,
      );
      if (!live) return;
      objectUrl = URL.createObjectURL(
        new Blob([result.svg], { type: "image/svg+xml" }),
      );
      setLabels(diagramLabels(result.svg));
      setImage(objectUrl);
      setError(false);
    };
    const job = mermaidRenderQueue.then(runRender, runRender);
    mermaidRenderQueue = job.catch(() => undefined);
    void job
      .catch(() => {
        if (live) setError(true);
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      live = false;
      window.clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source, theme]);

  return (
    <span className="reader-media reader-diagram" data-asset={base.asset}>
      {image ? (
        <img src={image} alt={base.quote} />
      ) : (
        <span className="reader-media-status">
          {error
            ? "Diagram unavailable. Source is shown below."
            : "Rendering diagram…"}
        </span>
      )}
      {error && (
        <span className="reader-diagram-source">
          <code>{source}</code>
        </span>
      )}
      <span className="reader-media-controls" data-reader-control="">
        <TargetButton
          onClick={() => {
            if (url) targetWithAsset(base, url, onTarget);
            else {
              const bytes = new TextEncoder().encode(source);
              void digestBytes(bytes.buffer).then((digest) =>
                onTarget({ ...base, digest }),
              );
            }
          }}
        >
          Comment on diagram
        </TargetButton>
        <ElementPicker {...{ labels, url, base, onTarget }} />
      </span>
    </span>
  );
}

function LinkedDiagram({
  url,
  base,
  onTarget,
  label,
  theme,
}: {
  url: string;
  base: Target;
  onTarget: ReaderProps["onTarget"];
  label: ReactNode;
  theme?: "light" | "dark";
}) {
  const result = useRemoteText(url, 24 * 1024);
  return result && "text" in result ? (
    <Diagram
      source={result.text}
      base={base}
      onTarget={onTarget}
      url={url}
      theme={theme}
    />
  ) : (
    <span className="reader-media reader-media-status" data-asset={base.asset}>
      <a href={url} download>
        {label}
      </a>{" "}
      · {result && "error" in result ? result.error : "Loading diagram…"}
    </span>
  );
}

function Include({
  path,
  label,
  props,
}: {
  path: string;
  label: ReactNode;
  props: DocumentProps;
}) {
  const source = useRemoteText(props.assetUrl(path), 250_000, {
    graph: props.graph,
    path,
    depth: props.chain.length,
  });
  if (!source || "error" in source)
    return (
      <span className="reader-media-status">
        <button
          className="reader-link"
          type="button"
          onClick={() => props.onOpen(path)}
        >
          {label}
        </button>
        {" · "}
        {source && "error" in source
          ? source.error
          : "Loading included Markdown…"}
      </span>
    );
  return (
    <div className="reader-include">
      <button
        className="reader-link reader-include-link"
        type="button"
        onClick={() => props.onOpen(path)}
      >
        {label}
      </button>
      <MarkdownDocument
        {...props}
        path={path}
        source={source.text}
        chain={[...props.chain, path]}
      />
    </div>
  );
}

function exactRange(owner: HTMLElement, source: string, target: Target) {
  const characters = visibleCharacters(owner, source);
  const stream = stringOf(characters);
  const quote = target.quote.trim();
  if (!quote) return;
  let index = stream.indexOf(quote);
  const candidates: number[] = [];
  while (index >= 0) {
    const first = characters[index];
    const last = characters[index + quote.length - 1];
    if (first.line >= target.start && last.line <= target.end)
      candidates.push(index);
    index = stream.indexOf(quote, index + 1);
  }
  const match =
    candidates.length === 1
      ? candidates[0]
      : candidates.find(
          (candidate) =>
            (target.prefix || target.suffix) &&
            (!target.prefix ||
              stream.slice(
                Math.max(0, candidate - target.prefix.length),
                candidate,
              ) === target.prefix) &&
            (!target.suffix ||
              stream.slice(
                candidate + quote.length,
                candidate + quote.length + target.suffix.length,
              ) === target.suffix),
        );
  if (match === undefined) return;
  const start = characters[match];
  const end = characters[match + quote.length - 1];
  const range = new Range();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  return { range, block: start.block };
}

function nodeText(node: Element["children"][number]): string {
  if (node.type === "text") return node.value;
  if (node.type === "element") return node.children.map(nodeText).join("");
  return "";
}

const DocumentContext = createContext<DocumentProps | null>(null);

function useDocumentContext() {
  const context = useContext(DocumentContext);
  if (!context)
    throw new Error("Markdown renderer must be inside its document.");
  return context;
}

const components: Components = {
  a({ href, title, node, children }) {
    const props = useDocumentContext();
    const { path, assetUrl, onTarget, onOpen, active, chain } = props;
    if (!href) return <span>{children}</span>;
    if (href.startsWith("#")) return <a href={href}>{children}</a>;
    const external = externalUrl(href);
    if (external)
      return (
        <a href={external} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      );
    const asset = relativePath(path, href);
    if (!asset)
      return <span title="Unsupported link destination">{children}</span>;
    const label = node?.children.map(nodeText).join("").trim() || asset;
    const base = mediaTarget(path, node?.position, label, asset);
    if (markdownPattern.test(asset)) {
      if (title === "include" && !chain.includes(asset) && chain.length <= 5) {
        return <Include path={asset} label={children} props={props} />;
      }
      return (
        <>
          <button
            type="button"
            className="reader-link"
            onClick={() => onOpen(asset)}
          >
            {children}
          </button>
          {title === "include" && (
            <span className="reader-media-status">
              {" "}
              ·{" "}
              {chain.includes(asset)
                ? "Circular include"
                : "Include depth limit reached"}
            </span>
          )}
        </>
      );
    }
    if (videoPattern.test(asset))
      return (
        <Video
          url={assetUrl(asset)}
          captions={assetUrl(asset.replace(videoPattern, ".vtt"))}
          base={base}
          onTarget={onTarget}
          active={active}
        />
      );
    if (/\.steps\.json$/i.test(asset))
      return (
        <Walkthrough
          path={asset}
          label={children}
          base={base}
          assetUrl={assetUrl}
          onTarget={onTarget}
          active={active}
        />
      );
    if (/\.mmd$/i.test(asset))
      return (
        <LinkedDiagram
          url={assetUrl(asset)}
          label={children}
          base={base}
          onTarget={onTarget}
          theme={props.theme}
        />
      );
    return (
      <a href={assetUrl(asset)} download>
        {children}
      </a>
    );
  },
  img({ src, alt, node }) {
    const { path, assetUrl, onTarget, active } = useDocumentContext();
    const asset = typeof src === "string" ? relativePath(path, src) : undefined;
    if (!asset || !imagePattern.test(asset))
      return (
        <span className="reader-media-status">Image unavailable. {alt}</span>
      );
    return (
      <Figure
        url={assetUrl(asset)}
        base={mediaTarget(path, node?.position, alt || asset, asset)}
        onTarget={onTarget}
        active={active}
      />
    );
  },
  pre({ node, children, ...attributes }) {
    const { path, onTarget, theme } = useDocumentContext();
    const code = node?.children.find(
      (child): child is Element =>
        child.type === "element" && child.tagName === "code",
    );
    if (
      Array.isArray(code?.properties.className) &&
      code.properties.className.includes("language-mermaid")
    ) {
      return (
        <div
          data-md-block=""
          data-start={node?.position?.start.line}
          data-end={node?.position?.end.line}
        >
          <Diagram
            source={nodeText(code)}
            base={mediaTarget(path, node?.position, "Mermaid diagram")}
            onTarget={onTarget}
            theme={theme}
          />
        </div>
      );
    }
    return <pre {...attributes}>{children}</pre>;
  },
};

for (const tag of ["h1", "h2", "h3", "h4", "h5", "h6"] as const) {
  components[tag] = ({ node, children, ...attributes }) => {
    const { path, onTarget } = useDocumentContext();
    const heading = node?.children.map(nodeText).join("").trim() ?? "";
    const id = heading
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replace(/\s+/g, "-");
    const Heading = tag;
    return (
      <Heading
        id={id || undefined}
        aria-label={heading || undefined}
        {...attributes}
      >
        {children}
        <button
          type="button"
          className="reader-section-action"
          data-reader-control=""
          aria-label={`Comment on section ${heading}`}
          onClick={() => onTarget(mediaTarget(path, node?.position, heading))}
          title="Comment on section"
        />
      </Heading>
    );
  };
}

components.p = ({ ref: _ref, ...props }) => <CommentBlock tag="p" {...props} />;
components.li = ({ ref: _ref, ...props }) => (
  <CommentBlock tag="li" {...props} />
);

function CommentBlock({
  tag: Block,
  node,
  children,
  ...attributes
}: HTMLAttributes<HTMLElement> & {
  tag: "p" | "li";
  node?: Element;
}) {
  const { path, source, onTarget, onEdit, chain } = useDocumentContext();
  const position = node?.position;
  return (
    <Block {...attributes}>
      {children}
      {position && (
        <button
          type="button"
          className="reader-section-action"
          data-reader-control=""
          aria-label={`Comment on line ${position.start.line}`}
          title="Comment on block"
          onClick={() =>
            onTarget(
              mediaTarget(
                path,
                position,
                node.children.map(nodeText).join("").trim().slice(0, 800) ||
                  excerpt(source, position.start.line, position.end.line),
              ),
            )
          }
        />
      )}
      {position && onEdit && chain.length === 1 && Block === "p" && (
        <button
          type="button"
          className="reader-section-action reader-edit-action"
          data-reader-control=""
          aria-label={`Edit paragraph at line ${position.start.line}`}
          title="Edit paragraph"
          onClick={() => onEdit(position.start.line)}
        />
      )}
    </Block>
  );
}

function MarkdownDocument(props: DocumentProps) {
  const { path, source, onTarget, active, chain } = props;
  const owner = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = owner.current;
    if (!active || !element || active.path !== path) return;
    const blocks = Array.from(
      element.querySelectorAll<HTMLElement>("[data-md-block]"),
    ).filter((block) => block.closest("[data-source-path]") === element);
    const match = active.asset
      ? undefined
      : exactRange(element, source, active);
    const candidates = blocks.filter(
      (block) =>
        Number(block.dataset.start) <= active.end &&
        Number(block.dataset.end) >= active.start,
    );
    const block =
      match?.block ??
      candidates.sort(
        (a, b) =>
          Number(a.dataset.end) -
          Number(a.dataset.start) -
          (Number(b.dataset.end) - Number(b.dataset.start)),
      )[0];
    const media = active.asset
      ? Array.from(
          block?.querySelectorAll<HTMLElement>("[data-asset]") ?? [],
        ).find((item) => item.dataset.asset === active.asset)
      : undefined;
    const target = media ?? block;
    if (!target) return;
    const registry = CSS.highlights;
    const highlightKey = `reader-active-${chain.length}`;
    if (match && registry && typeof Highlight !== "undefined")
      registry.set(highlightKey, new Highlight(match.range));
    else target.classList.add("reader-active-block");
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
    return () => {
      target.classList.remove("reader-active-block");
      registry?.delete(highlightKey);
    };
  }, [active, path, source, chain.length]);

  function captureSelection() {
    const selected = window.getSelection();
    const element = owner.current;
    if (!selected || selected.isCollapsed || !selected.rangeCount || !element)
      return;
    const range = selected.getRangeAt(0);
    const sourceOwner = (node: Node) =>
      (node.nodeType === Node.ELEMENT_NODE
        ? (node as HTMLElement)
        : node.parentElement
      )?.closest("[data-source-path]");
    if (
      sourceOwner(range.startContainer) !== element ||
      sourceOwner(range.endContainer) !== element
    )
      return;
    const characters = visibleCharacters(element, source);
    const start = characters.findIndex(
      (character) => /\S/.test(character.value) && inRange(range, character),
    );
    const end = characters.findLastIndex(
      (character) => /\S/.test(character.value) && inRange(range, character),
    );
    if (start < 0 || end < start) return;
    const first = characters[start];
    const last = characters[end];
    const hasSourceMapping = characters
      .slice(start, end + 1)
      .every((character) => character.mapped);
    const quote = stringOf(characters.slice(start, end + 1)).trim();
    if (!quote) return;
    onTarget({
      path,
      start: hasSourceMapping ? first.line : Number(first.block.dataset.start),
      end: hasSourceMapping ? last.line : Number(last.block.dataset.end),
      quote,
      prefix: stringOf(characters.slice(Math.max(0, start - 48), start)),
      suffix: stringOf(characters.slice(end + 1, end + 49)),
    });
  }

  const markdown = useMemo(
    () => (
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[markedTree]}
        components={components}
      >
        {source}
      </Markdown>
    ),
    [source],
  );
  return (
    <DocumentContext.Provider value={props}>
      <article
        ref={owner}
        className="reader-document"
        data-source-path={path}
        onMouseUp={captureSelection}
        onKeyUp={(event) => {
          if (
            event.key === "Shift" ||
            (event.shiftKey && /^(?:Arrow|Home|End|Page)/.test(event.key))
          )
            captureSelection();
        }}
      >
        {markdown}
      </article>
    </DocumentContext.Provider>
  );
}

export function Reader({
  review,
  assetUrl,
  onTarget,
  onOpen,
  onEdit,
  active,
  theme = "light",
}: ReaderProps) {
  const { path, revision, source } = review;
  const graph = useMemo(() => graphFor(path), [path, revision]);
  return (
    <div className="inkthread-reader" key={`${path}:${revision}`}>
      <MarkdownDocument
        path={path}
        source={source}
        chain={[path]}
        graph={graph}
        assetUrl={assetUrl}
        active={active}
        theme={theme}
        onTarget={onTarget}
        onOpen={onOpen}
        onEdit={onEdit}
      />
    </div>
  );
}
