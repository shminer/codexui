import { createServer as createHttpServer, type Server } from 'node:http'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeLocalPathForUrl } from '../pathUtils'
import { createServer } from './httpServer'
import { decodeBrowsePath, normalizeLocalPath, toDownloadHref } from './localBrowseUi'
import { buildSafeSecurityPolicy, type ServerSecurityPolicy } from './securityPolicy'
import { loadSafeRuntimeConfig } from '../safe/runtimePolicy'

vi.mock('./codexAppServerBridge.js', () => ({
  createCodexBridgeMiddleware: () => Object.assign(
    (_req: unknown, _res: unknown, next: () => void) => next(),
    { dispose: () => {}, subscribeNotifications: () => () => {} },
  ),
}))

describe('local filesystem HTTP routes', () => {
  let root: string
  let server: Server | undefined
  let dispose: (() => void) | undefined
  let base: string
  const browse = (path: string) => `/codex-local-browse${encodeLocalPathForUrl(path)}`
  const edit = (path: string) => `/codex-local-edit${encodeLocalPathForUrl(path)}`
  const open = (path: string) => `/codex-local-open?path=${encodeURIComponent(path)}`

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'codex-local-paths-')))
  })
  afterEach(async () => {
    dispose?.()
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()))
    server = undefined
    await rm(root, { recursive: true, force: true })
  })
  async function start(securityPolicy?: ServerSecurityPolicy) {
    const instance = createServer({ securityPolicy })
    dispose = instance.dispose
    server = createHttpServer(instance.app)
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener')
    base = `http://127.0.0.1:${address.port}`
  }

  it.each([false, true])('opens Markdown in preview or source without bypassing editing=%s', async (editing) => {
    await start(buildSafeSecurityPolicy({ ...loadSafeRuntimeConfig({}), allowedRoots: [root], fileEditingEnabled: editing }))
    const content = '# 文档\n</script><script>alert(1)</script>\n'
    for (const extension of ['MD', 'markdown']) {
      const path = join(root, '文件 # %20.' + extension)
      await writeFile(path, content)
      for (const url of [open(path), edit(path)]) {
        const response = await fetch(base + url)
        expect(response.headers.get('cache-control')).toContain('no-store')
        const html = await response.text()
        expect(html).toContain('/assets/markdown.js')
        expect(html).not.toContain('<script>alert')
        const json = html.match(/id="markdown-data">([^<]+)<\/script>/u)?.[1] ?? ''
        expect(JSON.parse(json)).toMatchObject({
          readOnly: !editing, sourceMode: url === edit(path), content, cwd: root,
          saveUrl: edit(path), rawUrl: browse(path), downloadUrl: toDownloadHref(path),
        })
      }
      const result = await fetch(base + edit(path), { method: 'PUT', body: '## 已修改\n' })
      expect(result.status).toBe(editing ? 200 : 403)
      expect(await readFile(path, 'utf8')).toBe(editing ? '## 已修改\n' : content)
    }
  })

  it('round-trips directory navigation, literal percent names and editing', async () => {
    const folder = join(root, '\u6d4b\u8bd5 # %20')
    const file = join(folder, 'notes # %20.txt')
    await mkdir(folder)
    await writeFile(file, 'original')
    await start()

    expect(decodeBrowsePath(encodeLocalPathForUrl(file))).toBe(file)
    expect(normalizeLocalPath(pathToFileURL(file).href)).toBe(file)
    const listing = await fetch(`${base}/codex-local-directories?${new URLSearchParams({ path: root })}`).then((r) => r.json()) as { data: unknown }
    expect(listing.data).toMatchObject({ path: root, parentPath: dirname(root), entries: [{ path: folder }] })
    const directoryHtml = await fetch(base + browse(folder)).then((r) => r.text())
    expect(directoryHtml).toContain(`href="${open(file)}"`)
    expect(directoryHtml).toContain(`href="${browse(root)}"`)
    expect(directoryHtml).toContain(`href="${edit(file)}"`)
    expect(await fetch(base + browse(file)).then((r) => r.text())).toBe('original')
    const editor = await fetch(base + edit(file))
    expect(editor.status).toBe(200)
    expect(await editor.text()).toContain('original')
    const saved = await fetch(base + edit(file), { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'updated' })
    expect(saved.status).toBe(200)
    expect(await readFile(file, 'utf8')).toBe('updated')
    expect((await fetch(base + browse(join(folder, 'missing.txt')))).status).toBe(404)
    if (process.platform !== 'win32') {
      const unusual = join(folder, 'a?b\\c.txt')
      await writeFile(unusual, 'linux filename')
      expect(await fetch(base + browse(unusual)).then((r) => r.text())).toBe('linux filename')
      expect((await fetch(base + browse('/'))).status).toBe(200)
    } else {
      expect((await fetch(base + browse(parse(root).root))).status).toBe(200)
    }
  })

  it('downloads original bytes and names without changing inline responses', async () => {
    const name = '下载 # %20 &.bin'
    const file = join(root, name)
    const folder = join(root, 'child')
    const bytes = Buffer.from([0, 10, 128, 255])
    await mkdir(folder)
    await writeFile(file, bytes)
    await start()
    const listing = await fetch(base + browse(root)).then((r) => r.text())
    const href = toDownloadHref(file)
    expect(listing).toContain(`href="${href.replace('&', '&amp;')}"`)
    expect(listing).not.toContain('aria-label="Download child"')
    const head = await fetch(base + href, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(bytes.length))
    expect(await head.text()).toBe('')
    const response = await fetch(base + href)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toMatch(/^attachment;/u)
    expect(response.headers.get('content-disposition')).toContain(`filename*=UTF-8''${encodeURIComponent(name)}`)
    expect(response.headers.get('content-disposition')).toBe(head.headers.get('content-disposition'))
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
    const inline = await fetch(`${base}/codex-local-file?path=${encodeURIComponent(file)}`)
    expect(inline.headers.get('content-disposition')).toBe('inline')
    expect(Buffer.from(await inline.arrayBuffer())).toEqual(bytes)
    expect((await fetch(base + toDownloadHref(folder))).ok).toBe(false)
    expect((await fetch(base + toDownloadHref(join(root, 'missing')))).status).toBe(404)
  })

  it('serves file URLs, images and HTML relative assets', async () => {
    const page = join(root, 'index.html')
    const image = join(root, 'image # %20.png')
    await writeFile(page, '<img src="asset.txt">')
    await writeFile(join(root, 'asset.txt'), 'relative asset')
    await writeFile(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64'))
    await start()
    expect(await fetch(`${base}/codex-local-file?${new URLSearchParams({ path: pathToFileURL(page).href })}`).then((r) => r.text())).toContain('<img')
    const response = await fetch(`${base}/codex-local-image?${new URLSearchParams({ path: pathToFileURL(image).href })}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(await readFile(image))
    const assetUrl = new URL('asset.txt', base + browse(page))
    expect(await fetch(assetUrl).then((r) => r.text())).toBe('relative asset')
  })

  it.skipIf(process.platform !== 'win32')('reads native and URL-style paths on the workspace drive', async () => {
    const workspaceRoot = await mkdtemp(join(process.cwd(), '.local-paths-test-'))
    try {
      const file = join(workspaceRoot, 'notes # %20.txt')
      await writeFile(file, 'workspace drive content')
      await start()
      const slashPath = file.replace(/\\/gu, '/')
      for (const path of [file, slashPath, `/${slashPath}`, pathToFileURL(file).href]) {
        expect(await fetch(`${base}/codex-local-file?${new URLSearchParams({ path })}`).then((r) => r.text())).toBe('workspace drive content')
        const editor = await fetch(base + open(path))
        expect(editor.status).toBe(200)
        expect(await editor.text()).toContain('workspace drive content')
      }
      expect(await fetch(base + browse(file)).then((r) => r.text())).toBe('workspace drive content')
      const listing = await fetch(`${base}/codex-local-directories?${new URLSearchParams({ path: `/${workspaceRoot.replace(/\\/gu, '/')}` })}`)
      expect(listing.status).toBe(200)

      dispose?.()
      await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()))
      await start(buildSafeSecurityPolicy({ ...loadSafeRuntimeConfig({}), allowedRoots: [workspaceRoot] }))
      expect((await fetch(base + open(`/${slashPath}`))).status).toBe(200)
      expect((await fetch(base + open(`/${root.replace(/\\/gu, '/')}`))).status).toBe(403)
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('keeps whitespace filenames distinct when browsing and saving', async () => {
    const plain = join(root, 'report.txt')
    const spaced = `${plain} `
    const folder = join(root, 'folder ')
    await writeFile(plain, 'plain sibling')
    await writeFile(spaced, 'spaced target')
    await mkdir(folder)
    await start()

    const browseHref = `${browse(plain)}%20`
    const editHref = `${edit(plain)}%20`
    const html = await fetch(base + browse(root)).then((r) => r.text())
    expect(html).toContain(`href="${open(spaced)}"`)
    expect(html).toContain(`href="${editHref}"`)
    expect(await fetch(base + browseHref).then((r) => r.text())).toBe('spaced target')
    expect(await fetch(base + editHref).then((r) => r.text())).toContain('spaced target')
    const saved = await fetch(base + editHref, { method: 'PUT', body: 'saved spaced target' })
    expect(saved.status).toBe(200)
    expect(await readFile(spaced, 'utf8')).toBe('saved spaced target')
    expect(await readFile(plain, 'utf8')).toBe('plain sibling')
    expect((await fetch(base + browse(folder))).status).toBe(200)
    expect(await fetch(`${base}/codex-local-file?${new URLSearchParams({ path: spaced })}`).then((r) => r.text())).toBe('saved spaced target')

    dispose?.()
    await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()))
    const policy = buildSafeSecurityPolicy({ ...loadSafeRuntimeConfig({}), allowedRoots: [root] })
    await start(policy)
    expect(await fetch(base + browseHref).then((r) => r.text())).toBe('saved spaced target')
    expect((await fetch(base + editHref, { method: 'PUT', body: 'rejected' })).status).toBe(403)
    expect(await readFile(plain, 'utf8')).toBe('plain sibling')
    expect(await readFile(spaced, 'utf8')).toBe('saved spaced target')
  })

  it('preserves safe allowed-root checks and disabled editing', async () => {
    const allowed = join(root, 'allowed')
    const outside = join(root, 'outside')
    await mkdir(allowed)
    await mkdir(outside)
    const file = join(allowed, 'notes.txt')
    const secret = join(outside, 'secret.txt')
    await writeFile(file, 'allowed')
    await writeFile(secret, 'secret')
    await symlink(outside, join(allowed, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    const policy = buildSafeSecurityPolicy({ ...loadSafeRuntimeConfig({}), allowedRoots: [allowed] })
    await start(policy)
    expect((await fetch(base + browse(file))).status).toBe(200)
    expect((await fetch(base + browse(secret))).status).toBe(403)
    expect((await fetch(base + browse(join(allowed, 'escape', 'secret.txt')))).status).toBe(403)
    expect((await fetch(base + toDownloadHref(secret))).status).toBe(403)
    expect((await fetch(base + toDownloadHref(join(allowed, 'escape', 'secret.txt')))).status).toBe(403)
    expect(await fetch(base + toDownloadHref(file)).then((r) => r.text())).toBe('allowed')
    const readonlyEditor = await fetch(base + edit(file))
    expect(readonlyEditor.status).toBe(200)
    const html = await readonlyEditor.text()
    expect(html).toContain('editor.setReadOnly(true)')
    expect(html).toContain(`href="${toDownloadHref(file).replace('&', '&amp;')}"`)
    expect((await fetch(base + edit(file), { method: 'PUT', body: 'rejected' })).status).toBe(403)
    expect(await readFile(file, 'utf8')).toBe('allowed')
  })
})
