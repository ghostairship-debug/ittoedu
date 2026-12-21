// @vitest-environment node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readWorkspaceProgramSource, resolveSource } from '../../src/main/workbench/workspaceLinks'
import { insertGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { programSession } from '../helpers/glxProgramSession'

vi.mock('electron', () => ({ app: {} }))

it('adopts an independent HTML program and explicitly refreshes one changed module without overwriting a newer draft', async () => {
  const h = await programSession({ '开场.html': '<h1>沿途见闻</h1>' })
  const directory = join(h.root, '路线')
  await mkdir(directory)
  const entry = '路线/入口.html'
  const html = '<!doctype html><p id="threshold">请投票</p><script type="module" src="票数.js"></script>'
  const moduleText = (n: number) => 'document.getElementById("threshold").textContent="胜出线 ' + n + '"'
  const filename = join(directory, '票数.js')
  await writeFile(join(h.root, entry), html)
  await writeFile(filename, moduleText(3))
  const { workspaceId } = await h.host.files.registerRoot(h.root)
  const read = () => readWorkspaceProgramSource(h.host.files, workspaceId,
    { action: 'program', path: entry, includeOriginal: true })
  const saved = await read()
  expect(saved.paths).toEqual(['路线/票数.js'])
  expect(saved.original?.entry).toBe('入口.html')
  await insertGlxOriginal(h.host, h.owner, { path: entry },
    { epoch: h.epoch, baseRevision: h.session.revision, pageId: 'start' }, name => resolveSource(h.root, name))
  const [placement] = h.snapshot().canvas.blocks
  expect(h.snapshot().files[placement.path]).toBe(html)
  const path = posix.join(posix.dirname(placement.path), '票数.js')
  const original = await h.file('read', { path })
  expect(original.content).toBe(moduleText(3))
  await writeFile(filename, moduleText(7))
  const updated = await read()
  expect(updated.version).not.toBe(saved.version)
  expect((await h.file('read', { path })).content).toBe(moduleText(3))
  const content = new TextDecoder().decode(updated.original!.files.find(f => f.path === '票数.js')!.bytes)
  expect(content).toBe(moduleText(7))
  const changed = await h.file('write', { path, mode: 'replace', content, expectedVersion: original.version })
  expect(h.snapshot().canvas.blocks).toEqual([placement])
  expect((await h.history('undo')).files[path]).toBe(moduleText(3))
  expect((await h.history('redo')).files[path]).toBe(moduleText(7))
  await h.author(path, '胜出线 7', '胜出线 8')
  await writeFile(filename, moduleText(9))
  const newer = await read()
  const next = new TextDecoder().decode(newer.original!.files.find(f => f.path === '票数.js')!.bytes)
  expect(await h.raw('write', { path, mode: 'replace', content: next, expectedVersion: changed.version }))
    .toMatchObject({ kind: 'error', code: 'version-conflict' })
  expect((await h.save()).files[path]).toBe(moduleText(8))
  expect(await readFile(filename, 'utf8')).toBe(moduleText(9))
})

it('distinguishes saved sources from open drafts and does not resolve files via an excluded assembly directory', async () => {
  const h = await programSession({ 'index.html': '<p>初稿</p>' })
  const entry = '投票.html', script = 'data.js'
  const stage = join(h.root, '临时目录')
  await mkdir(stage)
  await writeFile(join(h.root, entry), '<script src="临时目录/data.js"></script>')
  await writeFile(join(stage, script), 'const value=7')
  const { workspaceId } = await h.host.files.registerRoot(h.root)
  const query = { action: 'program' as const, path: entry, includeOriginal: true as const }
  const read = (excludeRoots: string[], drafts = false) => readWorkspaceProgramSource(h.host.files, workspaceId,
    { ...query, ...(drafts && { includeDrafts: true as const }) }, excludeRoots,
    async filename => filename === join(stage, script) ? 'const value=12' : undefined)
  const saved = await read([]), current = await read([], true)
  const get = (value: typeof current) => new TextDecoder().decode(value.original?.files.find(file => file.path.endsWith(script))?.bytes)
  expect(get(saved)).toBe('const value=7')
  expect(get(current)).toBe('const value=12')
  expect(saved.version).not.toBe(current.version)
  const restricted = await read([stage], true)
  expect(restricted.original?.files.some(file => file.path.endsWith(script))).not.toBe(true)
  expect(restricted.unavailable ?? restricted.notices.join(' ')).toBeTruthy()
})
