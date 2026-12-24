import { afterEach, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localHandler } from '../src/local'
import type { Review } from '../src/types'

const folders: string[] = []
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true })
})

function fixture(source = '# Proposal\n\nRead this.\n') {
  const root = mkdtempSync(join(tmpdir(), 'proposal-local-'))
  folders.push(root)
  const workspace = join(root, 'workspace')
  mkdirSync(join(workspace, '.git'), { recursive: true })
  mkdirSync(join(workspace, 'docs'))
  const file = join(workspace, 'docs', 'proposal.md')
  writeFileSync(file, source)
  return { file, workspace, root, db: join(root, 'notes.sqlite') }
}

function client(handler: ReturnType<typeof localHandler>) {
  let cookie: string | undefined
  async function request(path: string, init?: RequestInit) {
    const headers = new Headers(init?.headers)
    if (cookie) headers.set('cookie', cookie)
    const response = await handler(new Request(`http://localhost${path}`, { ...init, headers }))
    if (!response) throw new Error(`Unhandled route ${path}`)
    return response
  }
  return {
    request,
    async login() {
      const response = await request('/?session=launch')
      expect(response.status).toBe(303)
      expect(response.headers.get('location')).toBe('/')
      expect(response.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Strict')
      cookie = response.headers.get('set-cookie')?.split(';')[0]
      expect(cookie).not.toContain('launch')
    },
    async review(): Promise<Review> {
      const response = await request('/api/review')
      expect(response.status).toBe(200)
      return response.json()
    },
    post(action: string, payload: unknown) {
      return request(`/api/${action}`, {
        method: 'POST', body: JSON.stringify(payload),
        headers: { 'content-type': 'application/json', 'x-review': '1' },
      })
    },
  }
}

test('exchanges a one-time launch link and enforces mutation headers', async () => {
  const { file } = fixture()
  const handler = localHandler(file, 'launch', ':memory:')
  const app = client(handler)
  expect(await handler(new Request('http://localhost/assets/index.js'))).toBeNull()
  expect((await app.request('/api/review')).status).toBe(401)
  expect((await app.request('/?session=wrong')).status).toBe(401)
  await app.login()
  expect((await app.request('/?session=launch')).status).toBe(401)
  expect((await app.request('/api/save', { method: 'POST', body: '{}' })).status).toBe(403)
})

test('persists notes, replies and resolution privately across launches', async () => {
  const { file, db } = fixture()
  const app = client(localHandler(file, 'launch', db))
  await app.login()
  const review = await app.review()
  expect(review.path).toBe('docs/proposal.md')
  const target = { path: review.path, start: 3, end: 3, quote: 'Read this.' }
  expect((await app.post('create', { revision: review.revision, target, body: 'Check the rollout' })).status).toBe(200)
  const [thread] = (await app.review()).threads
  expect((await app.post('reply', { id: thread.id, body: 'Ready' })).status).toBe(200)
  expect((await app.post('resolve', { id: thread.id, resolved: true })).status).toBe(200)
  const reopened = client(localHandler(file, 'launch', db))
  await reopened.login()
  expect((await reopened.review()).threads).toMatchObject([
    { target, resolved: true, replies: [{ author: 'Local', body: 'Ready' }] },
  ])
  expect(statSync(db).mode & 0o777).toBe(0o600)
})

test('keeps CRLF and permissions on save and rejects a stale buffer', async () => {
  const { file } = fixture('# Proposal\r\n\r\nOriginal\r\n')
  chmodSync(file, 0o640)
  const app = client(localHandler(file, 'launch', ':memory:'))
  await app.login()
  const before = await app.review()
  expect((await app.post('save', { revision: before.revision, source: '# Proposal\n\nSaved\n' })).status).toBe(200)
  expect(readFileSync(file, 'utf8')).toBe('# Proposal\r\n\r\nSaved\r\n')
  expect(statSync(file).mode & 0o777).toBe(0o640)
  const saved = await app.review()
  writeFileSync(file, '# Concurrent edit\r\n')
  expect((await app.post('save', { revision: saved.revision, source: 'Stale buffer' })).status).toBe(409)
  expect(readFileSync(file, 'utf8')).toBe('# Concurrent edit\r\n')
})

test('reanchors moved quotes and preserves notes on the whole file', async () => {
  const { file } = fixture('# Proposal\n\nRetry **after 30 seconds** without a heartbeat.\n')
  const app = client(localHandler(file, 'launch', ':memory:'))
  await app.login()
  const { revision, path } = await app.review()
  const passage = { path, start: 3, end: 3, quote: 'after 30 seconds without', prefix: 'Retry ' }
  const fileTarget = { path, start: -1, end: -1, quote: '' }
  expect((await app.post('create', { revision, target: passage, body: 'Retry note' })).status).toBe(200)
  expect((await app.post('create', { revision, target: fileTarget, body: 'Proposal note' })).status).toBe(200)
  writeFileSync(file, '# Proposal\n\nContext here.\n\nRetry **after 30 seconds** without a heartbeat.\n')
  let threads = (await app.review()).threads
  expect(threads[0].target).toMatchObject({ ...passage, start: 5, end: 5 })
  expect(threads[1].target).toEqual(fileTarget)
  expect(threads[1].outdated).toBeUndefined()
  writeFileSync(file, '# Proposal\n\nRetry **after 60 seconds** without a heartbeat.\n')
  threads = (await app.review()).threads
  expect(threads[0]).toMatchObject({ target: passage, outdated: true })
})

test('serves only referenced assets at the requested snapshot', async () => {
  const { workspace, root, file } = fixture([
    '[Include](sections/part.md "include")',
    '![Escape](escape.svg)',
    '![Traversal](../../outside.svg)',
    '![Metadata](../.git/secret.svg)',
    '![Encoded separator](sections%2Fimage.svg)',
  ].join('\n'))
  const safe = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="5" height="5"/></svg>'
  mkdirSync(join(workspace, 'docs', 'sections'))
  mkdirSync(join(workspace, 'media'))
  writeFileSync(join(workspace, 'docs', 'sections', 'part.md'), '![Member](../../media/image%20one.svg)')
  const image = join(workspace, 'media', 'image one.svg')
  writeFileSync(image, safe)
  writeFileSync(join(workspace, 'docs', 'sections', 'image.svg'), safe)
  writeFileSync(join(workspace, 'media', 'unreferenced.svg'), safe)
  writeFileSync(join(workspace, '.git', 'secret.svg'), safe)
  writeFileSync(join(root, 'outside.svg'), safe)
  symlinkSync(join(root, 'outside.svg'), join(workspace, 'docs', 'escape.svg'))
  const app = client(localHandler(file, 'launch', ':memory:'))
  await app.login()
  const review = await app.review()
  const asset = (path: string, revision = review.revision) =>
    app.request(`/api/asset?${new URLSearchParams({ path, revision })}`)
  const response = await asset('media/image one.svg')
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('image/svg+xml')
  expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
  expect(await response.text()).toBe(safe)
  expect((await asset('docs/sections/part.md')).status).toBe(200)
  for (const path of ['media/unreferenced.svg', 'docs/escape.svg', '../outside.svg', '.git/secret.svg', 'docs/sections/image.svg']) {
    expect((await asset(path)).status).toBe(404)
  }
  writeFileSync(image, safe.replace('width="5"', 'width="8"'))
  expect((await asset('media/image one.svg')).status).toBe(409)
  expect((await asset('media/image one.svg', (await app.review()).revision)).status).toBe(200)
})
