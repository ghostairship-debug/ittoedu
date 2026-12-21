// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

const entry = '<h1>Old title</h1><script type="module" src="./main.js"></script>'
const main = 'import {step} from "./helper.js"; globalThis.step=step;'
const helper = 'export const step = 1;'
const notes = 'export const notes = "draft";'
const unused = 'export const unfinished ='

async function fixture() {
  const f = await htmlGlxFixture(entry)
  const model = createGlxModel({ title: 'Author modules', files: {
    'index.html': Buffer.from(entry), 'main.js': Buffer.from(main), 'helper.js': Buffer.from(helper),
    'notes.js': Buffer.from(notes), 'unused.js': Buffer.from(unused),
  } })
  const original = await f.host.createGlx(model)
  const session = f.host.registry.get(original.documentId)
  const edit = await f.edit(original.documentId)
  return { ...f, session, original, edit }
}

it('adds a local dependency and image with the selected module graph, saves them and supports one-step undo', async () => {
  const f = await htmlGlxFixture(entry)
  const png = await fs.readFile('tests/fixtures/g20M17/local-media.png')
  await fs.writeFile(f.file('main.js'), main)
  await fs.writeFile(f.file('notes.js'), notes)
  await fs.writeFile(f.file('helper.js'), 'import {notes} from "./notes.js";export const step = notes==="draft"?2:0;'
    + 'const image=new Image();image.src=new URL("./hero.png", import.meta.url).href;document.body.append(image)')
  await fs.writeFile(f.file('hero.png'), png)
  const initial = await f.desktop()
  expect(initial.undoDepth).toBe(1)
  const model = modelToProjectData(initial.model)
  const base = model.manifest.entry.slice(0, -'entry.html'.length)
  expect(model.files[base + 'main.js']).toBe(main)
  expect(model.files[base + 'notes.js']).toBe(notes)
  expect(Buffer.from(model.files[base + 'hero.png']!)).toEqual(png)
  const session = f.host.registry.get(initial.documentId)
  const history = async (type: 'undo' | 'redo') => session.execute({ documentId: initial.documentId, epoch: initial.epoch,
    baseRevision: session.read().revision, operationId: randomUUID(), actor: 'human', mutation: { type } })
  expect(await history('undo')).toMatchObject({ status: 'applied' })
  expect(modelToProjectData(session.read().model).files[base + 'main.js']).toBeUndefined()
  expect(await history('redo')).toMatchObject({ status: 'applied' })
  const project = await f.reopen(initial.documentId)
  const page = await f.offline(project)
  expect(await page.evaluate(() => Reflect.get(window, 'step'))).toBe(2)
  expect(await page.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
})

it('edits one live module without rewriting the entry or drafts and restores it by undo', async () => {
  const { edit, session, original } = await fixture()
  const changed = await edit('file.patch', { path: 'helper.js', oldText: '1', newText: '2' })
  expect(changed).toMatchObject({ kind: 'read', data: { path: 'helper.js', status: 'applied' } })
  expect(session.read().undoDepth).toBe(1)
  expect(modelToProjectData(session.read().model).files).toMatchObject({
    'index.html': entry, 'helper.js': 'export const step = 2;', 'main.js': main, 'unused.js': unused, 'notes.js': notes })
  expect(await session.execute({ documentId: original.documentId, epoch: original.epoch, baseRevision: session.read().revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect(modelToProjectData(session.read().model).files['helper.js']).toBe(helper)
})

it('keeps unfinished and unused modules through a title edit and archive reopen', async () => {
  const { edit, original, reopen, offline } = await fixture()
  expect(await edit('file.patch', { path: 'index.html', oldText: 'Old title', newText: 'Changed title' }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const project = await reopen(original.documentId)
  expect(project.files['unused.js']).toBe(unused)
  expect(project.files['notes.js']).toBe(notes)
  const page = await offline(project)
  expect(await page.locator('h1').innerText()).toBe('Changed title')
  expect(await page.evaluate(() => Reflect.get(window, 'step'))).toBe(1)
})

it('applies the latest active module while retaining a newer, unused draft without executing it', async () => {
  const { edit, original, reopen, offline } = await fixture()
  for (const [path, oldText, newText] of [
    ['unused.js', unused, 'throw new Error("draft must not run")'],
    ['helper.js', '1', '2'], ['helper.js', '2', '3'],
  ]) expect(await edit('file.patch', { path, oldText, newText })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const project = await reopen(original.documentId)
  expect(project.files['unused.js']).toContain('draft must not run')
  const page = await offline(project)
  expect(await page.content()).not.toContain('draft must not run')
  expect(await page.evaluate(() => Reflect.get(window, 'step'))).toBe(3)
})
