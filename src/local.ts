import { Database } from 'bun:sqlite'
import {
  chmodSync, closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync,
  realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { MAX_DOCUMENT, digest, readWorkspaceFile, reanchor, snapshot, validPath, workspaceFor } from './local-files'
import type { Review, Target, Thread } from './types'

const MAX_BODY = 8 * 1024 * 1024

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

function databasePath() {
  const appData = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  const folder = join(appData, 'proposal-review')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (!lstatSync(folder).isDirectory()) throw new Error('Local application data must be a directory')
  chmodSync(folder, 0o700)
  return join(folder, 'reviews.sqlite3')
}

function openDatabase(path: string) {
  if (path !== ':memory:') {
    const fd = openSync(path, constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
    closeSync(fd)
    chmodSync(path, 0o600)
  }
  const db = new Database(path, { strict: true })
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS local_threads (
      workspace TEXT, entry TEXT, id TEXT, revision TEXT,
      thread TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY (workspace, entry, id)
    );
    CREATE TABLE IF NOT EXISTS local_recovery (
      workspace TEXT, entry TEXT, revision TEXT, source BLOB NOT NULL, saved INTEGER NOT NULL,
      PRIMARY KEY (workspace, entry)
    );
  `)
  return db
}

const json = (value: unknown, status = 200) => Response.json(value, {
  status, headers: { 'Cache-Control': 'no-store' },
})

async function readPayload(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get('x-review') !== '1') throw new HttpError(403, 'Missing review request header')
  if (request.headers.get('content-type')?.split(';', 1)[0].trim() !== 'application/json') {
    throw new HttpError(415, 'Expected application/json')
  }
  const reader = request.body?.getReader()
  if (!reader) throw new HttpError(400, 'Expected a JSON body')
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_BODY) {
      await reader.cancel()
      throw new HttpError(413, 'Request is too large')
    }
    chunks.push(value)
  }
  try {
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>
  } catch {
    // Report malformed JSON as a client error below.
  }
  throw new HttpError(400, 'Expected a JSON object')
}

function note(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 65536) {
    throw new HttpError(400, 'Enter a note of up to 65536 characters')
  }
  return value
}

type Snapshot = ReturnType<typeof snapshot>
type StoredThread = Thread & { documentDigest?: string }

function targetFor(value: unknown, current: Snapshot): Target {
  if (!value || typeof value !== 'object') throw new HttpError(400, 'A comment target is required')
  const target = value as Target
  if (typeof target.path !== 'string' || typeof target.quote !== 'string' || target.quote.length > 65536 ||
      !Number.isInteger(target.start) || !Number.isInteger(target.end)) {
    throw new HttpError(400, 'Invalid comment target')
  }
  const document = current.documents.get(target.path)
  if (document !== undefined && target.start === -1 && target.end === -1 && !target.asset) {
    return { path: target.path, start: -1, end: -1, quote: target.quote }
  }
  if (document === undefined || target.start < 1 || target.end < target.start || target.end > document.split(/\r\n?|\n/).length) {
    throw new HttpError(409, 'The selected lines are unavailable')
  }
  const result: Target = { path: target.path, start: target.start, end: target.end, quote: target.quote }
  if (typeof target.prefix === 'string') result.prefix = target.prefix.slice(-48)
  if (typeof target.suffix === 'string') result.suffix = target.suffix.slice(0, 48)
  if (target.asset !== undefined) {
    const asset = typeof target.asset === 'string' ? current.assets.get(target.asset) : undefined
    if (!asset) throw new HttpError(409, 'The selected asset is unavailable')
    result.asset = target.asset
    result.digest = digest(asset.bytes)
    if (target.digest && target.digest !== result.digest) throw new HttpError(409, 'The selected asset changed')
  }
  if (target.region !== undefined) {
    if (!Array.isArray(target.region) || target.region.length !== 4 ||
        target.region.some(coordinate => !Number.isFinite(coordinate) || coordinate < 0 || coordinate > 1)) {
      throw new HttpError(400, 'Invalid comment region')
    }
    result.region = target.region
  }
  if (target.time !== undefined) {
    if (!Number.isFinite(target.time) || target.time < 0) throw new HttpError(400, 'Invalid comment time')
    result.time = target.time
  }
  if (typeof target.step === 'string') result.step = target.step.slice(0, 256)
  return result
}

function assetResponse(request: Request, asset: { bytes: Buffer; type: string }) {
  const headers: Record<string, string> = {
    'Content-Type': asset.type,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'Cache-Control': 'no-store',
  }
  const { bytes } = asset
  if (asset.type.startsWith('video/')) {
    headers['Accept-Ranges'] = 'bytes'
    const range = request.headers.get('range')
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range)
      const start = match?.[1] ? Number(match[1]) : Math.max(0, bytes.length - Number(match?.[2]))
      const end = match?.[1] && match[2] ? Math.min(bytes.length - 1, Number(match[2])) : bytes.length - 1
      if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || start > end) {
        return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${bytes.length}` } })
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${bytes.length}`
      headers['Content-Length'] = String(end - start + 1)
      return new Response(new Uint8Array(bytes.subarray(start, end + 1)), { status: 206, headers })
    }
  }
  headers['Content-Length'] = String(bytes.length)
  return new Response(new Uint8Array(bytes), { headers })
}

export function localHandler(file: string, secret: string, dbPath?: string) {
  const canonical = realpathSync(file)
  if (!lstatSync(canonical).isFile()) throw new Error('Open a Markdown file')
  const workspace = workspaceFor(canonical)
  const entry = relative(workspace, canonical).split(sep).join('/')
  if (!validPath(entry)) throw new Error('Invalid document path')
  const db = openDatabase(dbPath ?? databasePath())
  const session = crypto.randomUUID()
  const sessionCookie = `proposal_review_session_${crypto.randomUUID()}`
  let launchUsed = false

  const queryThreads = db.query<{ revision: string; thread: string }, [string, string]>(
    'SELECT revision, thread FROM local_threads WHERE workspace = ? AND entry = ? ORDER BY created, rowid',
  )
  const queryThread = db.query<{ thread: string }, [string, string, string]>(
    'SELECT thread FROM local_threads WHERE workspace = ? AND entry = ? AND id = ?',
  )
  const updateThread = db.transaction((id: string, update: (thread: Thread) => void) => {
    const row = queryThread.get(workspace, entry, id)
    if (!row) throw new HttpError(404, 'Comment not found')
    const thread: Thread = JSON.parse(row.thread)
    update(thread)
    db.run('UPDATE local_threads SET thread = ?, updated = ? WHERE workspace = ? AND entry = ? AND id = ?',
      [JSON.stringify(thread), Date.now(), workspace, entry, id])
  })

  function currentSnapshot() {
    try {
      return snapshot(workspace, entry)
    } catch {
      throw new HttpError(409, 'The open document is unavailable')
    }
  }

  function verifySave(current: Snapshot) {
    let previous: Buffer
    try {
      previous = readWorkspaceFile(workspace, entry, MAX_DOCUMENT)
      if (realpathSync(canonical) === canonical && digest(previous) === current.fileDigest) return previous
    } catch {
      // Removal, replacement or an in-progress write all require a reload.
    }
    throw new HttpError(409, 'The file changed on disk. Reload it before saving.')
  }

  const replaceDocument = db.transaction((temp: string, current: Snapshot) => {
    verifySave(current)
    renameSync(temp, canonical)
  })

  function save(source: string, current: Snapshot) {
    if (current.source.startsWith('\uFEFF') && !source.startsWith('\uFEFF')) source = '\uFEFF' + source
    if (current.source.includes('\r\n') && !/(?<!\r)\n/.test(current.source) && !source.includes('\r\n')) {
      source = source.replaceAll('\n', '\r\n')
    }
    if (Buffer.byteLength(source) > MAX_DOCUMENT) throw new HttpError(413, 'Markdown file is too large')
    if (source === current.source) return

    const temp = join(dirname(canonical), `.${basename(canonical)}.${crypto.randomUUID()}.tmp`)
    const mode = lstatSync(canonical).mode & 0o777
    const fd = openSync(temp, 'wx', mode)
    try {
      try {
        writeFileSync(fd, source, 'utf8')
        chmodSync(temp, mode)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      db.transaction(() => {
        const previous = verifySave(current)
        db.run('INSERT OR REPLACE INTO local_recovery VALUES (?, ?, ?, ?, ?)',
          [workspace, entry, current.revision, previous, Date.now()])
      }).immediate()
      replaceDocument.immediate(temp, current)
    } finally {
      rmSync(temp, { force: true })
    }
  }

  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/' && url.searchParams.has('session')) {
      if (launchUsed || !secret || url.searchParams.get('session') !== secret) {
        return json({ error: 'Launch link is invalid or has already been used' }, 401)
      }
      launchUsed = true
      return new Response(null, {
        status: 303,
        headers: {
          Location: '/',
          'Set-Cookie': `${sessionCookie}=${session}; Path=/; HttpOnly; SameSite=Strict`,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        },
      })
    }
    if (!url.pathname.startsWith('/api/')) return null
    const cookies = request.headers.get('cookie')?.split(';').map(cookie => cookie.trim()) ?? []
    if (!cookies.includes(`${sessionCookie}=${session}`)) return json({ error: 'Local session required' }, 401)
    try {
      const action = url.pathname.slice('/api/'.length)
      const requested = url.searchParams.get('file')
      if (requested && requested !== entry) throw new HttpError(404, 'Document not found')

      if (request.method === 'GET') {
        if (action === 'review') {
          const current = currentSnapshot()
          const threads = queryThreads.all(workspace, entry).map(row => {
            const { documentDigest, ...thread }: StoredThread = JSON.parse(row.thread)
            if (row.revision !== current.revision) {
              const document = current.documents.get(thread.target.path)
              const asset = thread.target.asset ? current.assets.get(thread.target.asset) : undefined
              const assetMatches = !thread.target.asset || (!!asset && thread.target.digest === digest(asset.bytes))
              if (assetMatches && document !== undefined) {
                if (thread.target.start === -1 || documentDigest === digest(document)) return thread
                const placed = reanchor(current, thread.target)
                if (placed) return { ...thread, target: placed }
              }
              thread.outdated = true
            }
            return thread
          })
          const review: Review = {
            mode: 'local', path: entry, files: [entry], revision: current.revision,
            source: current.source, threads, user: 'Local', canPost: true,
          }
          return json(review)
        }
        if (action === 'asset') {
          const current = currentSnapshot()
          if (url.searchParams.get('revision') !== current.revision) throw new HttpError(409, 'The document or its assets changed')
          const asset = current.assets.get(url.searchParams.get('path') ?? '')
          if (!asset) throw new HttpError(404, 'Referenced asset not found')
          return assetResponse(request, asset)
        }
        throw new HttpError(404, 'Action not found')
      }

      if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed')
      if (!['create', 'save', 'reply', 'resolve'].includes(action)) throw new HttpError(404, 'Action not found')
      const data = await readPayload(request)
      if (action === 'create' || action === 'save') {
        const current = currentSnapshot()
        if (data.revision !== current.revision) throw new HttpError(409, 'The document or its assets changed')
        if (action === 'save') {
          if (typeof data.source !== 'string') throw new HttpError(400, 'Expected Markdown source')
          save(data.source, current)
        } else {
          const target = targetFor(data.target, current)
          const thread: StoredThread = {
            id: crypto.randomUUID(), target, body: note(data.body), author: 'Local',
            documentDigest: digest(current.documents.get(target.path)!),
            resolved: false, replies: [], canReply: true, canResolve: true,
          }
          const now = Date.now()
          db.run('INSERT INTO local_threads VALUES (?, ?, ?, ?, ?, ?, ?)',
            [workspace, entry, thread.id, current.revision, JSON.stringify(thread), now, now])
        }
      } else {
        if (typeof data.id !== 'string') throw new HttpError(400, 'Comment ID required')
        updateThread.immediate(data.id, thread => {
          if (action === 'reply') {
            thread.replies.push({ author: 'Local', body: note(data.body) })
          } else {
            if (typeof data.resolved !== 'boolean') throw new HttpError(400, 'A resolution status is required')
            thread.resolved = data.resolved
          }
        })
      }
      return json({ ok: true })
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status)
      return json({ error: 'The local action could not be completed' }, 500)
    }
  }
}
