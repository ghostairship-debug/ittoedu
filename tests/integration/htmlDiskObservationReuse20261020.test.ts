// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import * as sourceResources from '../../src/main/workbench/documentSourceResources'
import * as htmlAnalysis from '../../src/main/workbench/htmlImport/htmlResourceAnalysis'
import { createHtmlPreviewResourceCollector } from '../../src/main/workbench/htmlPreview/htmlPreviewResources'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})
async function setup(source: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-observation-')); roots.push(root)
  const filename = path.join(root, 'lesson.html')
  await fs.writeFile(filename, source)
  return { root, filename, host: new DocumentHostService(path.join(root, 'journal')) }
}

it('reuses the last HTML disk model without reanalyzing unchanged source, while keeping dirty edits and external changes distinct', async () => {
  const source = '<!doctype html><p>Disk source</p><script>window.items=[1,2,3]</script>'
  const { filename, host } = await setup(source)
  const capture = vi.spyOn(sourceResources, 'prepareDocumentSave')
  const opened = await host.open(filename)
  expect(capture).toHaveBeenCalledTimes(1)
  await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision,
    operationId: 'dirty-html', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: '<p>Unsaved edit</p>' } } })
  for (let index = 0; index < 2; index++) {
    expect(await host.observeFile(opened.documentId)).toMatchObject({ version: opened.binding.kind === 'file' ? opened.binding.version : null,
      model: { kind: 'text', source }, baseSource: source })
  }
  expect(capture).toHaveBeenCalledTimes(1)
  if (opened.binding.kind === 'file') {
    const poll = await host.observeFile(opened.documentId, opened.binding.version)
    expect(poll.model).toBeNull()
    expect(poll).not.toHaveProperty('baseSource')
  }
  expect(host.registry.get(opened.documentId).read()).toMatchObject({ dirty: true, model: { source: '<p>Unsaved edit</p>' } })
  await fs.writeFile(filename, '<p>External edit</p>')
  expect(await host.observeFile(opened.documentId)).toMatchObject({ model: { source: '<p>External edit</p>' } })
  expect(capture).toHaveBeenCalledTimes(2)
  await host.observeFile(opened.documentId)
  expect(capture).toHaveBeenCalledTimes(2)
  await fs.unlink(filename)
  expect(await host.observeFile(opened.documentId)).toMatchObject({ version: null, model: null })
})

it.each([true, false])('adopts external scripts with unsaved prose and retains an unaccepted resource observation (entry changed %s)', async changed => {
  const source = '<h1>活动</h1><p>东门</p><script src="main.js"></script>'
  const { root, filename, host } = await setup(source)
  const script = path.join(root, 'main.js')
  await fs.writeFile(script, 'let limit=2')
  const opened = await host.open(filename)
  const { documentId, epoch } = opened
  if (opened.binding.kind !== 'file') throw new Error('Expected an open file')
  const session = host.registry.get(documentId)
  const local = source.replace('活动', '亲子活动')
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: opened.revision,
    operationId: 'manual-title', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: local } } })
  await fs.writeFile(script, 'let limit=1')
  if (changed) await fs.writeFile(filename, source.replace('东门', '西门'))
  const observe = () => host.observeFile(documentId, opened.binding.kind === 'file' ? opened.binding.version : undefined)
  const first = await observe()
  const next = await observe()
  for (const observation of [first, next])
    expect(new TextDecoder().decode(observation.model?.resources.assets['main.js'])).toBe('let limit=1')
  if (!changed) expect(next.dependenciesChanged).toBe(true)
  const merged = changed ? local.replace('东门', '西门') : local
  const result = await host.internalAPI.reconcileFile({ documentId, epoch, bindingVersion: next.bindingVersion,
    version: next.version, baseRevision: session.read().revision, choice: 'local', source: merged })
  expect(result).toMatchObject({ dirty: true, model: { source: merged } })
  expect(new TextDecoder().decode(result.model.resources.assets['main.js'])).toBe('let limit=1')
  expect((await host.observeFile(documentId, next.version)).model).toBeNull()
  await fs.writeFile(script, 'let limit=1')
  expect((await host.observeFile(documentId, next.version)).dependenciesChanged).not.toBe(true)
  expect(await fs.readFile(filename, 'utf8')).not.toContain('亲子活动')
  await session.execute({ documentId, epoch, baseRevision: result.revision, actor: 'human',
    operationId: 'undo-external', mutation: { type: 'undo' } })
  const restored = session.read()
  expect(restored.model).toMatchObject({ source: local })
  expect(new TextDecoder().decode(restored.model.resources.assets['main.js'])).toBe('let limit=2')
  expect((await host.observeFile(documentId, next.version)).model).toBeNull()
})

it('invalidates the HTML disk projection when a held dependency changes or a previously missing dependency appears', async () => {
  const { root, filename, host } = await setup('<!doctype html><link rel="stylesheet" href="theme.css"><img src="missing.png"><p>Lesson</p>')
  await fs.writeFile(path.join(root, 'theme.css'), 'p{color:red}')
  const capture = vi.spyOn(sourceResources, 'prepareDocumentSave')
  const opened = await host.open(filename)
  await host.observeFile(opened.documentId)
  expect(capture).toHaveBeenCalledTimes(1)
  await fs.writeFile(path.join(root, 'theme.css'), 'p{color:blue}')
  const changed = await host.observeFile(opened.documentId)
  expect(capture).toHaveBeenCalledTimes(2)
  expect(new TextDecoder().decode(changed.model?.resources.assets['theme.css'])).toBe('p{color:blue}')
  await fs.writeFile(path.join(root, 'missing.png'), new Uint8Array([1, 2, 3]))
  const arrived = await host.observeFile(opened.documentId)
  expect(capture).toHaveBeenCalledTimes(3)
  expect(Array.from(arrived.model?.resources.assets['missing.png'] ?? [])).toEqual([1, 2, 3])
  await host.observeFile(opened.documentId)
  expect(capture).toHaveBeenCalledTimes(3)
})

it('keeps discovering new images when a program depends on directory membership', async () => {
  const { root, filename, host } = await setup('<script>const P="pictures/";target.innerHTML=`<img src="${P+file}">`;</script>')
  await fs.mkdir(path.join(root, 'pictures'))
  await fs.writeFile(path.join(root, 'pictures', 'one.png'), new Uint8Array([1, 2, 3]))
  const capture = vi.spyOn(sourceResources, 'prepareDocumentSave')
  const opened = await host.open(filename)
  // The new member arrives before the first strong observation establishes its
  // metadata baseline; it must be compared with the captured membership too.
  await fs.writeFile(path.join(root, 'pictures', 'two.png'), new Uint8Array([4, 5, 6]))
  const observed = await host.observeFile(opened.documentId)
  expect(Object.keys(observed.model?.resources.assets ?? {}).sort()).toEqual(['pictures/one.png', 'pictures/two.png'])
  expect(capture).toHaveBeenCalledTimes(2)
})

it('reuses a stable captured image directory and invalidates edited bytes and renamed or removed members', async () => {
  const { root, filename, host } = await setup('<script>const P="pictures/";target.innerHTML=`<img src="${P+file}">`;</script>')
  await fs.mkdir(path.join(root, 'pictures'))
  const one = path.join(root, 'pictures', 'one.png')
  await fs.writeFile(one, new Uint8Array([1, 2, 3]))
  const capture = vi.spyOn(sourceResources, 'prepareDocumentSave')
  const opened = await host.open(filename), version = opened.binding.kind === 'file' ? opened.binding.version : null
  await host.observeFile(opened.documentId, version)
  await host.observeFile(opened.documentId, version)
  expect(capture).toHaveBeenCalledTimes(1)
  await fs.writeFile(one, new Uint8Array([9, 8, 7, 6]))
  const edited = await host.observeFile(opened.documentId, version)
  expect(Array.from(edited.model?.resources.assets['pictures/one.png'] ?? [])).toEqual([9, 8, 7, 6])
  expect(capture).toHaveBeenCalledTimes(2)
  await fs.rename(one, path.join(root, 'pictures', 'renamed.png'))
  const renamed = await host.observeFile(opened.documentId, version)
  expect(Object.keys(renamed.model?.resources.assets ?? {})).toEqual(['pictures/renamed.png'])
  expect(capture).toHaveBeenCalledTimes(3)
  await fs.unlink(path.join(root, 'pictures', 'renamed.png'))
  expect(Object.keys((await host.observeFile(opened.documentId, version)).model?.resources.assets ?? {})).toEqual([])
  expect(capture).toHaveBeenCalledTimes(4)
  await host.observeFile(opened.documentId, version)
  expect(capture).toHaveBeenCalledTimes(4)
})

it('discovers a previously missing media directory after stable polling', async () => {
  const { root, filename, host } = await setup('<script>const P="pictures/";target.innerHTML=`<img src="${P+file}">`;</script>')
  const capture = vi.spyOn(sourceResources, 'prepareDocumentSave')
  const opened = await host.open(filename), version = opened.binding.kind === 'file' ? opened.binding.version : null
  await host.observeFile(opened.documentId, version)
  await host.observeFile(opened.documentId, version)
  expect(capture).toHaveBeenCalledTimes(1)
  await fs.mkdir(path.join(root, 'pictures'))
  await fs.writeFile(path.join(root, 'pictures', 'arrived.png'), new Uint8Array([5, 4, 3]))
  const appeared = await host.observeFile(opened.documentId, version)
  expect(Array.from(appeared.model?.resources.assets['pictures/arrived.png'] ?? [])).toEqual([5, 4, 3])
  expect(capture).toHaveBeenCalledTimes(2)
})

it('uses the same Session preparation for first preview and rejects its grants after a dependency changes', async () => {
  const source = '<link rel="stylesheet" href="theme.css"><p>Lesson</p>'
  const { root, filename, host } = await setup(source)
  await fs.writeFile(path.join(root, 'theme.css'), 'p{background:url(https://media.example/first.png)}')
  const analyze = vi.spyOn(htmlAnalysis, 'analyzeHtmlResources')
  const opened = await host.open(filename)
  const prepared = analyze.mock.calls.length
  expect(prepared).toBeGreaterThan(0)
  const collect = createHtmlPreviewResourceCollector((html, directory) => host.readCapturedHtmlPreviewSources(opened.documentId, html, directory))
  expect(await collect(source, root)).toContainEqual({ url: 'https://media.example/first.png', usage: 'image' })
  expect(analyze).toHaveBeenCalledTimes(prepared)
  expect(await collect(source, root)).toContainEqual({ url: 'https://media.example/first.png', usage: 'image' })
  expect(analyze).toHaveBeenCalledTimes(prepared)
  await fs.writeFile(path.join(root, 'theme.css'), 'p{background:url(https://media.example/changed.png)}')
  expect(await host.readCapturedHtmlPreviewSources(opened.documentId, source, root)).toBeUndefined()
  const changed = await collect(source, root)
  expect(changed).toContainEqual({ url: 'https://media.example/changed.png', usage: 'image' })
  expect(changed).not.toContainEqual({ url: 'https://media.example/first.png', usage: 'image' })
})
