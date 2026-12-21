// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { compileDelivery } from '../../src/core/delivery'
import { prepareGlxImage } from '../../src/core/v2/glxImage'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { block, glxProjectGateway, page } from '../helpers/glxProjectGateway'

vi.mock('electron', () => ({ app: {} }))

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"><rect width="30" height="20" fill="blue"/></svg>'
const applied = { kind: 'read', data: { status: 'applied' } }

it('uses compact opaque handles and names the observed page through the live session and undo', async () => {
  const h = await glxProjectGateway()
  const before = h.snapshot()
  const handle = () => h.host.tools.issueTarget(h.runId, h.documentId, { kind: 'document' })
  const first = await handle()
  expect(first).toMatch(/^t[\w-]{22}$/)
  expect(await handle()).not.toBe(first)
  expect(await h.host.tools.resolveObservationTarget(h.runId, first)).toMatchObject({
    documentId: h.documentId, target: { kind: 'document' },
  })
  const [target] = (await h.section('deck')).pages
  await h.change([{ op: 'page.update', pageId: target.id, patch: { title: '第一课' } }])
  expect(h.snapshot().deck.pages).toEqual([{ ...target, title: '第一课' }])
  expect(h.owner.read()).toMatchObject({ revision: 1, undoDepth: 1 })
  expect(await h.history('undo')).toEqual(before)
})

it('refuses ambiguous page names, stale title changes and concurrent page insertion at the observed position', async () => {
  const h = await glxProjectGateway({ 'two.html': '二', 'three.html': '三' })
  const old = h.session.revision
  await h.human([{ op: 'page.update', pageId: 'start', patch: { title: '人工标题' } },
    { op: 'page.add', page: page('two', '人工标题') }])
  const human = h.snapshot()
  const rename = (id: string, revision?: number) => h.tool('project.edit', h.request([
    { op: 'page.update', pageId: id, patch: { title: '错写' } },
  ], revision))
  expect(await rename('人工标题')).toMatchObject({ kind: 'error' })
  expect(await rename('start', old)).toMatchObject({ kind: 'error', message: expect.stringContaining('conflict') })
  expect(await h.tool('project.edit', h.request([{ op: 'page.add', page: page('three'), index: 1 }], old)))
    .toMatchObject({ kind: 'error', message: expect.stringContaining('conflict') })
  expect(h.snapshot()).toEqual(human)
  expect(h.owner.read().undoDepth).toBe(1)
})

it('updates deck metadata without permitting a structural overwrite or changing project identity', async () => {
  const h = await glxProjectGateway()
  const { manifest } = h.snapshot()
  await h.change([{ op: 'page.update', pageId: 'start', patch: { chapterPath: ['第一章', '准备'], title: '正式标题' }, showToc: true }])
  const deck = await h.section('deck')
  expect(deck).toMatchObject({ showToc: true, pages: [{ id: 'start', title: '正式标题' }],
    toc: [{ chapter: '第一章', children: [{ chapter: '准备', pageIds: ['start'] }] }] })
  expect(await h.write('.guoling/deck.json', '{"pages":[]}')).toMatchObject({ kind: 'error', code: 'invalid-source-path' })
  expect(await h.tool('project.edit', h.request([{ op: 'page.remove', pageId: 'start' }]))).toMatchObject({ kind: 'error' })
  const saved = await h.save()
  expect(saved.manifest).toEqual(manifest)
  expect(saved.deck).toEqual(deck)
})

it('edits one grouped source without losing the frame, neighbouring image, formula or undo', async () => {
  const html = '<h2>原文</h2><math><mi>x</mi><mo>+</mo><mn>3</mn></math>'
  const h = await glxProjectGateway({ 'body.html': html, 'photo.svg': svg })
  await h.human([{ op: 'block.place', block: block('text', 'body.html') },
    { op: 'block.place', block: block('photo', 'photo.svg', 'start', 530) },
    { op: 'block.group', blockIds: ['text', 'photo'], groupId: 'pair' }])
  const before = h.snapshot()
  const { blocks } = await h.section('canvas')
  expect(blocks.map(b => b.groupId)).toEqual(['pair', 'pair'])
  const observed = await h.readSource(blocks[0].path)
  expect(observed.content).toBe(html)
  expect(await h.patch(observed.path, { expectedVersion: observed.version, oldText: '原文', newText: '新文' })).toMatchObject(applied)
  expect(h.snapshot().canvas).toEqual(before.canvas)
  expect(h.snapshot().files).toEqual({ ...before.files, 'body.html': html.replace('原文', '新文') })
  expect(await h.history('undo')).toEqual(before)
})

it('admits a run-bound image as a page original and denies foreign, unknown and stopped references', async () => {
  const h = await glxProjectGateway()
  const tools = h.host.tools
  const image = await readFile('tests/fixtures/g20M17/local-media.png')
  const resource = await tools.provideImage(h.runId, h.documentId, { filename: 'ready.png', mimeType: 'image/png', bytes: image })
  const foreign = await h.gateway()
  await expect(tools.readImageResource(foreign.runId, h.documentId, resource)).rejects.toMatchObject({ code: 'invalid-resource' })
  await expect(tools.readImageResource(h.runId, h.documentId, resource + '-unknown')).rejects.toMatchObject({ code: 'invalid-resource' })
  expect(h.owner.read().undoDepth).toBe(0)
  const { mimeType, bytes } = await tools.readImageResource(h.runId, h.documentId, resource)
  const pageId = (await h.section('deck')).pages[0].id
  const next = prepareGlxImage(h.owner.read().model, { pageId },
    { bytes, mimeType, width: image.readUInt32BE(16), height: image.readUInt32BE(20) }, 'picture')
  await h.session.commit(modelToProjectData(next), h.session.revision)
  const photo = (await h.section('canvas')).blocks[0]
  expect(photo).toMatchObject({ id: 'picture', pageId, path: 'files/picture.png' })
  const source = await h.readSource('index.html')
  expect(await h.write(source.path, '<img src="' + photo.path + '">', source.version)).toMatchObject(applied)
  const before = h.snapshot()
  await tools.stop(h.runId)
  await expect(tools.readImageResource(h.runId, h.documentId, resource)).rejects.toMatchObject({ code: 'run-stopped' })
  expect(await h.patch(source.path, { oldText: 'img', newText: 'div' })).toMatchObject({ kind: 'error', code: 'run-stopped' })
  expect(h.snapshot()).toEqual(before)
  const saved = await h.save()
  expect(Buffer.from(saved.files[photo.path] as Uint8Array)).toEqual(image)
  expect((await compileDelivery(saved)).html).toContain(image.toString('base64'))
})

it('preserves source sharing and private copies, confines imports and rejects stale replacement after human edits', async () => {
  const source = '<img src="../assets/figure.svg"><script type="module" src="./start.js"></script>'
  const h = await glxProjectGateway({ 'modules/view.html': source, 'modules/start.js': 'import { label } from "./text.js";document.title=label',
    'modules/text.js': 'export const label="ORIGINAL";', 'assets/figure.svg': svg })
  await h.change([
    { op: 'block.place', block: block('original', 'modules/view.html') },
    { op: 'block.duplicate', blockId: 'original', newBlockId: 'shared' },
    { op: 'block.duplicate', blockId: 'original', newBlockId: 'private', copyPath: 'modules/private.html' },
  ])
  const { blocks } = await h.section('canvas')
  expect(blocks.map(b => b.path)).toEqual(['modules/view.html', 'modules/view.html', 'modules/private.html'])
  const seen = await h.readSource(blocks[0].path)
  const latest = source + '<span>手改</span>'
  await h.humanWrite(seen.path, latest)
  expect(await h.write(seen.path, '覆盖', seen.version)).toMatchObject({ kind: 'error', code: 'version-conflict' })
  const fresh = await h.readSource(blocks[1].path)
  expect(fresh.content).toBe(latest)
  expect(await h.write(fresh.path, fresh.content + '<span>续编</span>', fresh.version)).toMatchObject(applied)
  expect(await h.tool('file.read', { source: 'project', path: '../modules/start.js' })).toMatchObject({ kind: 'error', code: 'invalid-source-path' })
  const saved = await h.save()
  expect(saved.files[blocks[0].path]).toContain('手改</span><span>续编')
  expect(saved.files[blocks[2].path]).toBe(source)
  expect(saved.files['modules/start.js']).toContain('./text.js')
  const { html } = await compileDelivery(saved)
  expect(html).toContain(Buffer.from(svg).toString('base64'))
  expect(html).not.toContain('./text.js')
})

it('round-trips HTML and Markdown source alongside an unchanged floating original and private files', async () => {
  const h = await glxProjectGateway({ 'handout.md': '# 初稿\n\n**说明**', 'photo.svg': svg, 'private/data.json': '{"secret":"hidden-draft"}' })
  await h.human([{ op: 'page.add', page: page('handout', '讲义', 'handout.md') },
    { op: 'block.place', block: block('floating', 'photo.svg', 'handout') }])
  const before = h.snapshot()
  for (const p of (await h.section('deck')).pages) {
    const seen = await h.readSource(p.path)
    const body = p.id === 'start' ? '<h1>欢迎</h1>' : '# Markdown正文\n\n**保留强调**'
    expect(await h.write(seen.path, body, seen.version)).toMatchObject(applied)
  }
  const saved = await h.save()
  expect(saved.files['handout.md']).toBe('# Markdown正文\n\n**保留强调**')
  expect(saved.files['index.html']).toBe('<h1>欢迎</h1>')
  expect(saved.canvas).toEqual(before.canvas)
  expect(saved.files['private/data.json']).toEqual(before.files['private/data.json'])
  expect((await compileDelivery(saved)).html).not.toContain('hidden-draft')
})

it('keeps usable HTML with a missing local image editable while the reader diagnoses the missing source', async () => {
  const h = await glxProjectGateway()
  const html = '<h1>可用正文</h1><img src="assets/missing.svg">'
  const observed = await h.readSource('index.html')
  expect(await h.write(observed.path, html, observed.version)).toMatchObject(applied)
  const saved = await h.save()
  expect(saved.files[observed.path]).toBe(html)
  await expect(compileDelivery(saved)).rejects.toThrow(/missing-source: assets\/missing.svg/)
  expect((await h.readSource(observed.path)).content).toBe(html)
})

it('applies multiple original-coordinate edits in one undoable commit without changing frames, neighbours or dependencies', async () => {
  const content = '<p>第1站</p><p>第2站</p><img src="figure.svg">'
  const h = await glxProjectGateway({ 'card.html': content, 'figure.svg': svg, 'notes.txt': '保留' })
  await h.human([{ op: 'block.place', block: block('card', 'card.html') },
    { op: 'block.place', block: block('notes', 'notes.txt', 'start', 540) }])
  const before = h.snapshot()
  const seen = await h.readSource('card.html')
  const edits = [{ oldText: '第1站', newText: '第2站' }, { oldText: '第2站', newText: '第3站' }]
  expect(await h.patch('card.html', { expectedVersion: seen.version, edits })).toMatchObject(applied)
  const after = h.snapshot()
  expect(after.files).toEqual({ ...before.files, 'card.html': '<p>第2站</p><p>第3站</p><img src="figure.svg">' })
  expect(after.canvas).toEqual(before.canvas)
  expect(h.owner.read().undoDepth).toBe(2)
  expect(await h.history('undo')).toEqual(before)
  expect(await h.history('redo')).toEqual(after)
  expect(await h.save()).toEqual(after)
})

it('rejects unversioned whole replacement, binary, missing, ambiguous and overlapping edits without a partial write', async () => {
  const h = await glxProjectGateway({ 'a.html': '<p>甲</p><p>甲</p><p>乙丙</p>', 'photo.png': new Uint8Array([1, 2]) })
  const original = h.snapshot()
  const edit = { oldText: '乙', newText: '丁' }
  expect(await h.write('a.html', '覆盖')).toMatchObject({ kind: 'error', code: 'version-required' })
  expect(await h.patch('photo.png', edit)).toMatchObject({ kind: 'error', code: 'binary-source' })
  expect(await h.patch('missing.html', edit)).toMatchObject({ kind: 'error', code: 'not-found' })
  for (const oldText of ['甲', '不存在', '乙丙']) {
    expect(await h.patch('a.html', { edits: [edit, { oldText, newText: '戊' }] })).toMatchObject({ kind: 'error', code: 'patch-conflict' })
  }
  expect(h.owner.read().undoDepth).toBe(0)
  expect(h.snapshot()).toEqual(original)
})

it('protects human source changes even when a versioned old-text patch would still match', async () => {
  const content = '<svg><text>原图注</text></svg>'
  const h = await glxProjectGateway({ 'index.html': content })
  const seen = await h.readSource('index.html')
  const edits = [{ oldText: '原图注', newText: '模型图注' }]
  await h.humanWrite('index.html', content + '<p>人工补充</p>')
  const human = h.snapshot()
  const input = { source: 'project', path: seen.path, edits, expectedVersion: seen.version }
  expect(await h.host.tools.effectTargets(h.runId, { name: 'file.patch', input }))
    .toEqual([{ documentId: h.documentId, epoch: h.epoch, target: { kind: 'document' } }])
  expect(await h.tool('file.patch', input)).toMatchObject({ kind: 'error', code: 'version-conflict' })
  expect(h.owner.read().revision).toBe(1)
  expect(h.snapshot()).toEqual(human)
})
