// @vitest-environment node
import { promises as fs } from 'node:fs'
import { expect, it } from 'vitest'
import { insertGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { applyProjectEditToSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

const svg = (width: number) => '<svg xmlns="http://www.w3.org/2000/svg" width="' + width +
  '" height="24"><rect width="100%" height="100%" fill="teal"/></svg>'

it('copies current HTML and state images to another directory, then runs both pages offline without the originals', async () => {
  const disk = '<button data-state="show">揭晓</button><img id="photo" src="old.svg"><img id="peer" src="peer.svg">'
  const draft = disk.replace('old.svg', 'manual.svg')
  const f = await htmlGlxFixture(disk)
  const images = { 'old.svg': 40, 'manual.svg': 60, 'peer.svg': 80, 'answer.svg': 100 }
  for (const [name, width] of Object.entries(images)) await fs.writeFile(f.file(name), svg(width))

  const source = await f.host.open(f.sourcePath)
  expect(await f.host.internalAPI.dispatch({ documentId: source.documentId, epoch: source.epoch, baseRevision: source.revision,
    operationId: 'replace-picture', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: draft } } }))
    .toMatchObject({ status: 'applied' })
  const opened = await f.desktop()
  const session = f.host.registry.get(opened.documentId)
  const inserted = await insertGlxOriginal(f.host, session, { path: f.file('answer.svg') },
    { epoch: opened.epoch, baseRevision: opened.revision, pageId: 'start' }, async filename => filename)
  const original = modelToProjectData(inserted.model)
  const answer = original.canvas.blocks[0]!
  const peer = Object.keys(original.files).find(name => name.endsWith('/peer.svg'))!
  expect(String(original.files[original.manifest.entry]).replace(/^\uFEFF/, '')).toBe(draft)
  expect(await fs.readFile(f.sourcePath, 'utf8')).toBe(disk)
  expect(await applyProjectEditToSession(session, { operationId: 'duplicate', expectedRevision: inserted.revision, operations: [
    { op: 'block.place', block: { id: 'sample', pageId: 'start', shared: false, path: peer,
      frame: { x: 10, y: 100, w: 120, h: 24, z: 2 } } },
    { op: 'state.add', state: { id: 'ask', pageId: 'start', name: '提问', initial: true, visibleBlockIds: ['sample'] } },
    { op: 'state.add', state: { id: 'show', pageId: 'start', name: '揭晓', visibleBlockIds: [answer.id] } },
    { op: 'page.duplicate', pageId: 'start', newPageId: 'copy', path: 'copies/lesson.html' },
  ] }, { actor: 'human' })).toMatchObject({ status: 'applied' })

  // One picture is shared by both answers. The sample belongs to its own page.
  const copy = modelToProjectData(session.read().model).canvas.blocks.find(block => block.id === 'copy:sample')!
  expect(copy.path).not.toBe(peer)
  const edit = await f.edit(opened.documentId)
  expect(await edit('file.patch', { path: copy.path, oldText: 'width="80"', newText: 'width="120"' }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  for (const name of Object.keys(images)) await fs.unlink(f.file(name))
  const saved = await f.reopen(opened.documentId)
  expect(saved.files[peer]).toBe(svg(80))
  expect(saved.files[copy.path]).toBe(svg(120))
  expect(saved.canvas.blocks.find(b => b.id === 'copy:' + answer.id)?.path).toBe(answer.path)
  const page = await f.offline(saved)
  for (const [pageId, width] of [['start', 80], ['copy', 120]] as const) {
    if (pageId === 'copy') await page.getByRole('button', { name: '下一页', exact: true }).click()
    const section = page.locator('[data-page="' + pageId + '"]')
    const frame = section.frameLocator('iframe')
    await frame.locator('#photo').waitFor()
    expect(await frame.locator('img').evaluateAll(nodes => nodes.map(node => (node as HTMLImageElement).naturalWidth))).toEqual([60, 80])
    const visible = section.locator('[data-block]:not([hidden]) img')
    expect(await visible.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(width)
    await frame.getByRole('button', { name: '揭晓' }).click()
    await section.locator('[data-block="' + (pageId === 'copy' ? 'copy:' : '') + answer.id + '"] img').waitFor()
    expect(await visible.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(100)
  }
}, 30_000)

it('leaves business JSON and runtime-created media alone when the program has no file references', async () => {
  const data = { assetId: 'example.svg', resourceBindings: { photo: 'example.svg' }, text: 'example.svg' }
  const json = '<script type="application/json" id="catalog">' + JSON.stringify(data) + '</script>'
  const program = '<audio id="voice"></audio><script>voice.src=URL.createObjectURL(new Blob([],{type:"audio/wav"}))</script>'
  const html = '<!doctype html>' + json + program
  const f = await htmlGlxFixture(html)
  await fs.writeFile(f.file('example.svg'), svg(500))
  const saved = await f.reopen((await f.desktop()).documentId)
  expect(Object.keys(saved.files)).toEqual([saved.manifest.entry])
  expect(saved.files[saved.manifest.entry]).toBe(html)
  const page = await f.offline(saved)
  expect(JSON.parse((await page.locator('#catalog').textContent())!)).toEqual(data)
  expect(await page.locator('#voice').getAttribute('src')).toMatch(/^blob:/)
})
