// @vitest-environment node
import { promises as fs } from 'node:fs'
import { expect, it, onTestFinished } from 'vitest'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { AgentFileText } from '../../src/main/workbench/execution/AgentFileText'
import { prepareHtmlDelivery } from '../../src/main/workbench/execution/standaloneHtmlDelivery'
import { buildHtmlDocumentDelivery, htmlCaptureStatus } from '../../src/main/workbench/delivery/htmlDocumentDelivery'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { packageHtmlModules } from '../../src/main/workbench/htmlImport/packagedModules'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { normalizeWorkspacePath } from '../../src/shared/workspaceIdentity'

type Fixture = Awaited<ReturnType<typeof htmlGlxFixture>>
const context = (f: Fixture) => ({ runId: f.runId, workspaceRoot: f.workspace, permission: 'workspace' as const })
const record = (f: Fixture) => ({ input: { ...context(f), documents: [] } })
const notice = '<script type="module">import note from "./notice.txt?raw";document.title=note</script>'

async function patch(f: Fixture, oldText: string, newText: string, inline = false) {
  const call = { name: 'file.patch' as const, input: { path: 'entry.html', oldText, newText } }
  const pages = new Set(inline ? [normalizeWorkspacePath(f.sourcePath)] : [])
  const delivery = await prepareHtmlDelivery(record(f), pages, f.sourcePath, call, undefined, undefined,
    file => fs.readFile(file, 'utf8'))
  return f.host.agentFiles.execute({ ...context(f), inlineHtmlImages: delivery!.inlineHtmlImages }, call.name, call.input, 'patch')
}

it.each([true, false])('changes only the title with a raw import (file exists %s)', async exists => {
  const source = '<title>旧标题</title>' + notice
  const f = await htmlGlxFixture(source)
  if (exists) await fs.writeFile(f.file('notice.txt'), 'private contents')
  const outcome = await patch(f, '旧标题', '新标题')
  expect(outcome.writtenText).toBe(source.replace('旧标题', '新标题'))
  expect(await fs.readFile(f.sourcePath, 'utf8')).toBe(outcome.writtenText)
})

it('keeps image inlining independent from unresolved module imports', async () => {
  const f = await htmlGlxFixture('<title>旧</title><img src="bg.png">' + notice)
  await fs.writeFile(f.file('bg.png'), Buffer.from([137, 80, 78, 71]))
  const { writtenText } = await patch(f, '旧', '新', true)
  expect(writtenText).toContain('data:image/png;base64,')
  expect(writtenText).toContain(notice)
  expect(writtenText).not.toContain('importmap')
})

it('does not guess mix changes when a speech cue is inserted beside existing music', async () => {
  const speech = '<audio data-video-track="speech" data-at="1" src="one.wav"></audio>'
  const source = '<audio data-video-track="music" data-at="0" src="bed.wav"></audio>' + speech
  const second = '<audio data-video-track="speech" data-at="3" src="two.wav"></audio>'
  const f = await htmlGlxFixture(source)
  const result = await patch(f, speech, speech + second)
  expect(result.writtenText).toBe(source + second)
  expect(result.writtenText).not.toContain('data-keep-music')
})

async function preview(f: Fixture) {
  const { host } = f
  const { documentId, epoch, binding } = await host.open(f.sourcePath)
  if (binding.kind !== 'file') throw Error('Expected a file')
  const owner = { processId: 4, frameToken: 'main', documentToken: 'active' }
  const policy = new PreviewNetworkPolicy()
  policy.activateDocument(owner)
  const service = new HtmlPreviewService({
    readDocument: id => host.registry.get(id).drain(),
    readOpenedSource: file => host.readOpenedSource(file),
    readCapturedHtmlPreviewSources: (id, html, root) => host.readCapturedHtmlPreviewSources(id, html, root),
    networkPolicy: policy, networkOwner: () => owner, currentMainFrame: () => ({ ...owner, webContentsId: 7 }),
    registerFrameEntry: () => () => {},
  })
  onTestFinished(() => service.dispose())
  const open = () => service.open({ type: 'html-preview.open', documentId, epoch, tabId: 'tab', expectedBindingVersion: binding.bindingVersion })
  const lease = await open()
  return { lease, open, get: (url: string) => service.handleProtocolRequest(new Request(new URL(url, lease.url))) }
}

it('serves original MIME and bytes for ordinary ?raw requests, JS only for the projected lease URLs', async () => {
  const html = '<img src="logo.svg?raw"><script type="module">import x from "./logo.svg?raw";import y from "./data.txt?raw";console.log(x,y)</script>'
  const f = await htmlGlxFixture(html)
  const files = [['logo.svg', 'image/svg+xml', '<svg><title>标志</title></svg>'], ['data.txt', 'text/plain', 'Hello "🌏"']]
  for (const [name,, value] of files) await fs.writeFile(f.file(name), value)
  const { lease, get } = await preview(f)
  const body = await (await get('')).text()
  const map = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(body)![1])
  for (const [name, mime, value] of files) {
    const url = new URL(name + '?raw', lease.url).href
    const ordinary = await get(url)
    expect(ordinary.headers.get('content-type')?.split(';')[0]).toBe(mime)
    expect(await ordinary.text()).toBe(value)
    const module = await get(map.imports[url])
    expect(module.headers.get('content-type')).toMatch(/^text\/javascript/)
    expect(await module.text()).toBe('export default ' + JSON.stringify(value))
  }
  const page = f.host.registry.get(lease.documentId).read()
  const delivery = await buildHtmlDocumentDelivery(f.host, page, context(f))
  expect(new TextDecoder().decode(delivery.bytes)).toContain('Hello')
  expect(await fs.readFile(f.sourcePath, 'utf8')).toBe(html)
})

it('changes the linked version on a same-length PNG replacement, including the uncached fallback', async () => {
  const f = await htmlGlxFixture('<style>body{background:url(bg.png)}</style>')
  const write = (byte: number) => fs.writeFile(f.file('bg.png'), Buffer.from([137, 80, 78, 71, byte]))
  await write(1)
  const { lease, open } = await preview(f)
  expect(lease.linkedSourceVersion).toBeTruthy()
  await write(2)
  const second = await open()
  expect(second.revision).toBe(lease.revision)
  expect(second.linkedSourceVersion).toBeTruthy()
  expect(second.linkedSourceVersion).not.toBe(lease.linkedSourceVersion)
  await write(3)
  const third = await open()
  expect(third.linkedSourceVersion).not.toBe(second.linkedSourceVersion)
  await fs.writeFile(f.file('unused.png'), 'ignored')
  expect((await open()).linkedSourceVersion).toBe(third.linkedSourceVersion)
})

it('writes the first line to an existing empty file and returns committed Unicode pairs', async () => {
  const f = await htmlGlxFixture('page')
  const file = f.file('Mixed.txt')
  await fs.writeFile(file, '')
  const text = new AgentFileText(f.host)
  const first = await text.write(context(f), file, 'A😀B', 'replace', undefined, 'first')
  expect(first.replacementPairs).toEqual([['', 'A😀B']])
  expect(await fs.readFile(file, 'utf8')).toBe('A😀B')
  const other = process.platform === 'win32' ? f.file('MIXED.TXT') : file
  expect(normalizeWorkspacePath(file)).toBe(normalizeWorkspacePath(other))
  const next = await text.patch(context(f), other, { oldText: '😀', newText: '😁' }, 'emoji')
  expect(next.replacementPairs).toEqual([['😀', '😁']])
  expect(next.appliedRanges).toMatchObject([{ from: 1, to: 3 }])
  const current = (next.data as { afterVersion: string }).afterVersion
  const old = { ...context(f), sourceBasis: () => ({ diskVersion: current }) }
  await fs.writeFile(file, '👋A😁B')
  const rebased = await text.patch(old, file, { oldText: '😁', newText: '😃' }, 'rebased')
  expect(rebased.appliedRanges).toMatchObject([{ from: 3, to: 5 }])
  expect(rebased.replacementPairs).toEqual([['😁', '😃']])
  await expect(text.patch(context(f), file, { oldText: '\ude03', newText: '\ude00' }, 'split')).rejects.toThrow()
  expect(await fs.readFile(file, 'utf8')).toBe('👋A😃B')
})

it('exports a newly imported dependency of an unsaved script without changing the saved sources', async () => {
  const f = await htmlGlxFixture('<a href="next.html">Next</a><script type="module" src="./main.js"></script>')
  await fs.writeFile(f.file('main.js'), 'document.title="disk"')
  const page = await f.host.open(f.sourcePath)
  const script = await f.host.open(f.file('main.js'))
  await fs.writeFile(f.file('new.js'), 'export const title="LIVE_IMPORT"')
  expect(await f.host.internalAPI.dispatch({
    documentId: script.documentId, epoch: script.epoch, actor: 'human', operationId: 'new-import', baseRevision: script.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: 'import {title} from "./new.js";document.title=title' } },
  })).toMatchObject({ status: 'applied' })
  const result = await buildHtmlDocumentDelivery(f.host, page, context(f))
  expect(result.sourcePaths).toContain(f.file('new.js'))
  expect(result.navigationPaths).toContain(f.file('next.html'))
  expect(new TextDecoder().decode(result.bytes)).toContain('LIVE_IMPORT')
  expect(result.matchesSavedSources()).toBe(false)
  if (page.binding.kind !== 'file') throw Error('Expected a file')
  const captured = await f.host.captureHtmlExport({ type: 'html-document', documentId: page.documentId, epoch: page.epoch,
    revision: page.revision, bindingVersion: page.binding.bindingVersion })
  expect(htmlCaptureStatus(f.host, page, captured.closure.siblingFiles)).toBe('draft')
  expect(await fs.readFile(f.file('main.js'), 'utf8')).toBe('document.title="disk"')
})

it('rejects a stale exported page before invoking the live preview', async () => {
  const f = await htmlGlxFixture('<h1>Original</h1>')
  const page = await f.host.open(f.sourcePath)
  await f.host.tools.attachRunDocument(f.runId, page.documentId, true)
  const result = await f.host.tools.execute(f.runId, 'observe', { name: 'view.observe', input: { path: f.sourcePath } },
    undefined, undefined, undefined, { path: f.sourcePath, fileVersion: 'wrong-version' })
  expect(result).toMatchObject({ kind: 'error', code: 'observation-stale', message: expect.stringContaining('交付页已变化') })
})

it('packages explicitly imported libraries at creation and respects author-owned mappings', async () => {
  const source = '<script type="module">import {film} from "guoling/film";import {voice} from "guoling/voice";import * as THREE from "three";film(3,t=>console.log(voice(t),THREE.REVISION))</script>'
  const f = await htmlGlxFixture('')
  const delivery = await prepareHtmlDelivery(record(f), new Set(), f.sourcePath,
    { name: 'file.write', input: { mode: 'create', content: source } })
  const html = delivery!.source!
  const imports = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)![1]).imports
  expect(Object.keys(imports)).toEqual(['guoling/film', 'guoling/voice', 'three'])
  expect(Buffer.from(imports.three.split(',')[1], 'base64').toString()).toContain('Copyright')
  const closure = extractHtmlResources({ html, portableData: true })
  await expect(preparePortableHtml({ filename: 'page.html', text: html, closure }, [], { readerProfile: 'uncompressed' })).resolves.toBeTruthy()
  const mapped = '<script type="importmap">{"imports":{"three":"./mine.js"}}</script><script type="module">import "three"</script>'
  expect(await packageHtmlModules(mapped)).toBe(mapped)
}, 20000)

it('follows finite image loader arguments and reports malformed script positions in the original HTML', () => {
  const source = '<title>🌎</title><script>const files={one:"a.png",two:"b.webp"};function load(src){const img=new Image();img.src=src}Object.values(files).forEach(value=>load(value))</script><script>let x = ;</script>'
  const result = extractHtmlResources({ html: source })
  expect(result.localReferences).toEqual(['a.png', 'b.webp'])
  expect(result.diagnostics.find(d => d.code === 'script-parse')?.scriptOffset).toBe(source.lastIndexOf(';'))
})

it('uses the importing directory for snapshot bindings and leaves the nested script’s own file live', async () => {
  const html = await packageHtmlModules(notice + '<script type="module" src="sub/main.js"></script>', async () => 'ROOT_SNAPSHOT')
  const siblingFiles = new Map([
    ['sub/main.js', Buffer.from('import note from "./notice.txt?raw";window.nested=note')],
    ['sub/notice.txt', Buffer.from('SUB_FILE')],
  ])
  const closure = extractHtmlResources({ html, siblingFiles, portableData: true })
  expect(closure.localReferences).toEqual(['sub/main.js', 'sub/notice.txt'])
  const bytes = await preparePortableHtml({ filename: 'page.html', text: html, closure }, [], { readerProfile: 'uncompressed' })
  const output = new TextDecoder().decode(bytes)
  expect(output).toContain('ROOT_SNAPSHOT')
  expect(output).toContain('SUB_FILE')
})
