import { createHash } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, posix, relative, sep } from 'node:path'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import type { Target } from './types'

const parser = unified().use(remarkParse).use(remarkGfm)
export const MAX_DOCUMENT = 2 * 1024 * 1024
const MAX_SNAPSHOT = 128 * 1024 * 1024

export const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')

export function workspaceFor(file: string): string {
  let current = dirname(file)
  while (true) {
    if (existsSync(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return dirname(file)
    current = parent
  }
}

export function validPath(path: string): boolean {
  return !isAbsolute(path) && path.split('/').every(
    part => !!part && !part.startsWith('.') && !/[\\:\x00-\x1f]/.test(part),
  )
}

function resolveReference(owner: string, url: string): string | undefined {
  const encoded = url.split(/[?#]/, 1)[0]
  if (!encoded || encoded.startsWith('/') || /%(?:2f|5c)/i.test(encoded)) return
  let decoded: string
  try {
    decoded = decodeURIComponent(encoded)
  } catch {
    return
  }
  if (/%[a-f\d]{2}/i.test(decoded) || /[\\:\x00-\x1f]/.test(decoded)) return
  const path = posix.normalize(posix.join(posix.dirname(owner), decoded))
  return validPath(path) ? path : undefined
}

export function readWorkspaceFile(root: string, path: string, maxSize: number): Buffer {
  if (!validPath(path)) throw new Error('Invalid workspace path')
  const actual = realpathSync(join(root, path))
  if (!validPath(relative(root, actual).split(sep).join('/'))) throw new Error('Invalid workspace path')
  const fd = openSync(actual, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > maxSize) throw new Error('Unsupported file or file too large')
    const confirmed = statSync(actual)
    if (realpathSync(actual) !== actual || confirmed.dev !== info.dev || confirmed.ino !== info.ino) {
      throw new Error('Workspace file changed')
    }
    const bytes = Buffer.allocUnsafe(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (!count) throw new Error('Workspace file changed')
      offset += count
    }
    const after = fstatSync(fd)
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) {
      throw new Error('Workspace file changed')
    }
    return bytes
  } finally {
    closeSync(fd)
  }
}

const mediaTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'],
  ['.mp4', 'video/mp4'], ['.webm', 'video/webm'], ['.vtt', 'text/vtt; charset=utf-8'],
  ['.mmd', 'text/plain; charset=utf-8'],
])

interface Asset {
  bytes: Buffer
  type: string
}

function validateMedia(type: string, bytes: Buffer): boolean {
  switch (type) {
    case 'image/png': return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    case 'image/jpeg': return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    case 'image/gif': return /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))
    case 'image/webp': return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    case 'video/mp4': return bytes.toString('ascii', 4, 8) === 'ftyp'
    case 'video/webm': return bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
    case 'image/svg+xml': {
      const svg = bytes.toString('utf8')
      return /<svg[\s>]/i.test(svg) &&
        !/<!doctype|<!entity|<\?xml-stylesheet|<(?:[\w-]+:)?(?:script|foreignObject)\b|\son[\w:-]+\s*=|@import|\b(?:href|src)\s*=\s*["']\s*[^#"'\s]|url\(\s*["']?\s*[^#"'\s]/i.test(svg)
    }
    default: return true
  }
}

interface MarkdownNode {
  type: string
  url?: string
  title?: string | null
  identifier?: string
  value?: string
  alt?: string | null
  position?: { start: { line: number }; end: { line: number } }
  children?: MarkdownNode[]
}

function* walk(node: MarkdownNode): Iterable<MarkdownNode> {
  yield node
  for (const child of node.children ?? []) yield* walk(child)
}

const normalizeQuote = (value: string) => value.replace(/\s+/g, ' ').trim()
const textBlocks = new Set(['heading', 'paragraph', 'code', 'tableCell'])

function* quoteCandidates(nodes: MarkdownNode[], quote: string) {
  const pieces: string[] = []
  const lines: number[] = []
  let pendingSpace = false
  for (const block of nodes) {
    if (!textBlocks.has(block.type)) continue
    pendingSpace = pieces.length > 0
    for (const leaf of walk(block)) {
      if (!leaf.value || !['text', 'inlineCode', 'code'].includes(leaf.type)) continue
      let line = leaf.position?.start.line ?? block.position?.start.line ?? 1
      if (leaf.type === 'code') line++
      for (const part of leaf.value.split(/(\r\n?|\n|[^\S\r\n]+)/)) {
        if (!part) continue
        if (/^\s+$/.test(part)) {
          pendingSpace = pieces.length > 0
          if (/\r|\n/.test(part)) line++
          continue
        }
        if (pendingSpace) {
          pieces.push(' ')
          lines.push(line)
          pendingSpace = false
        }
        pieces.push(part)
        for (let character = 0; character < part.length; character++) lines.push(line)
      }
    }
  }
  const text = pieces.join('')
  for (let index = text.indexOf(quote); index >= 0; index = text.indexOf(quote, index + 1)) {
    yield {
      start: lines[index],
      end: lines[index + quote.length - 1],
      prefix: text.slice(Math.max(0, index - 48), index),
      suffix: text.slice(index + quote.length, index + quote.length + 48),
    }
  }
}

export function reanchor(current: ReturnType<typeof snapshot>, target: Target): Target | undefined {
  const document = current.parsed.get(target.path)
  if (!document) return
  if (target.asset) {
    const asset = current.assets.get(target.asset)
    if (!asset || digest(asset.bytes) !== target.digest) return
    const matches = document.references.get(target.asset)
    if (!matches) return
    const present = matches.find(match => match.start === target.start && match.end === target.end)
    if (present) return target
    if (matches.length === 1) return { ...target, ...matches[0] }
    return
  }
  const quote = normalizeQuote(target.quote)
  if (!quote) return
  const prefix = target.prefix && normalizeQuote(target.prefix)
  const suffix = target.suffix && normalizeQuote(target.suffix)
  let candidateCount = 0
  let contextualCount = 0
  let candidate: { start: number; end: number } | undefined
  let contextual: typeof candidate
  for (const match of quoteCandidates(document.nodes, quote)) {
    if (match.start === target.start && match.end === target.end) return target
    candidate = match
    candidateCount++
    if ((prefix || suffix) &&
        (!prefix || normalizeQuote(match.prefix).endsWith(prefix)) &&
        (!suffix || normalizeQuote(match.suffix).startsWith(suffix))) {
      contextual = match
      contextualCount++
    }
  }
  const placement = contextualCount === 1 ? contextual : candidateCount === 1 ? candidate : undefined
  if (placement) return { ...target, start: placement.start, end: placement.end }
}

export function snapshot(root: string, entry: string) {
  const documents = new Map<string, string>()
  const parsed = new Map<string, {
    nodes: MarkdownNode[]
    references: Map<string, { start: number; end: number }[]>
  }>()
  const assets = new Map<string, Asset>()
  const hashes = new Map<string, string>()
  let remaining = MAX_SNAPSHOT
  let remainingMarkdown = 4 * MAX_DOCUMENT

  function read(path: string, limit: number) {
    const bytes = readWorkspaceFile(root, path, Math.min(limit, remaining))
    remaining -= bytes.length
    hashes.set(path, digest(bytes))
    return bytes
  }

  function loadAsset(path: string) {
    if (hashes.has(path) || hashes.size >= 50) return
    const isSteps = path.toLowerCase().endsWith('.steps.json')
    const type = isSteps ? 'application/json' : mediaTypes.get(extname(path).toLowerCase())
    if (!type) return
    try {
      const bytes = read(path, isSteps ? 128 * 1024 : type.startsWith('video/') ? MAX_SNAPSHOT : 16 * 1024 * 1024)
      if (!validateMedia(type, bytes)) return
      if (isSteps) {
        const data = JSON.parse(bytes.toString('utf8'))
        if (data?.version !== 1 || typeof data.image !== 'string') return
        const image = resolveReference(path, data.image)
        if (!image || posix.dirname(image) !== posix.dirname(path) || !mediaTypes.get(extname(image).toLowerCase())?.startsWith('image/')) return
        loadAsset(image)
      }
      assets.set(path, { bytes, type })
      if (type.startsWith('video/')) loadAsset(path.slice(0, -extname(path).length) + '.vtt')
    } catch {
      // An unavailable dependency should leave the enclosing proposal readable.
    }
  }

  function loadDocument(path: string, depth: number) {
    if (documents.has(path) || depth > 5 || hashes.size >= 50) return
    const bytes = read(path, Math.min(MAX_DOCUMENT, remainingMarkdown))
    remainingMarkdown -= bytes.length
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    documents.set(path, source)
    if (depth > 0) assets.set(path, { bytes, type: 'text/plain; charset=utf-8' })

    const nodes = [...walk(parser.parse(source))]
    const references = new Map<string, { start: number; end: number }[]>()
    parsed.set(path, { nodes, references })
    const definitions = new Map<string, MarkdownNode>()
    for (const node of nodes) {
      if (node.type === 'definition' && node.identifier && !definitions.has(node.identifier)) {
        definitions.set(node.identifier, node)
      }
    }
    for (const node of nodes) {
      const reference = node.identifier ? definitions.get(node.identifier) : node
      if (!reference?.url || !['image', 'link', 'imageReference', 'linkReference'].includes(node.type)) continue
      const target = resolveReference(path, reference.url)
      if (!target) continue
      if (node.position) {
        const spans = references.get(target) ?? []
        spans.push({ start: node.position.start.line, end: node.position.end.line })
        references.set(target, spans)
      }
      if (reference.title === 'include' && /\.(?:md|markdown)$/i.test(target)) {
        try {
          loadDocument(target, depth + 1)
        } catch {
          // Broken includes remain visible as links in the source document.
        }
      } else {
        loadAsset(target)
      }
    }
  }

  loadDocument(entry, 0)
  const revision = digest(JSON.stringify([...hashes].sort(([left], [right]) => left.localeCompare(right, 'en'))))
  return { revision, documents, parsed, assets, source: documents.get(entry)!, fileDigest: hashes.get(entry)! }
}
