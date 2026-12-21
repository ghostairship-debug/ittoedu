// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import type { DocumentSession } from '../../src/core/documents/DocumentSession'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { activity, fixtures, shell } from '../e2e/helpers/mixedContentMain20261020'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

async function history(session: DocumentSession, type: 'undo' | 'redo') {
  const { documentId, epoch, revision } = session.readIdentity()
  expect(await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(),
    actor: 'human', mutation: { type } })).toMatchObject({ status: 'applied' })
  return modelToProjectData(session.read().model)
}

it('edits and undoes the title alone, then adds a working next-page button without altering the neighboring slide', async () => {
  const f = await htmlGlxFixture(fixtures.ordinary)
  const next = shell('<h1>Next page</h1>')
  const opened = await f.workflow({ slides: [fixtures.ordinary, next] })
  const session = f.host.registry.get(opened.documentId)
  const original = modelToProjectData(opened.model)
  const [first, second] = original.deck.pages
  const path = first!.path
  const edit = await f.edit(opened.documentId)
  const title = { oldText: 'Independent title', newText: 'Edited title' }
  expect(await edit('file.patch', { path, ...title })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const edited = modelToProjectData(session.read().model)
  expect(edited.deck).toEqual(original.deck)
  expect(edited.files[path]).toBe(fixtures.ordinary.replace(title.oldText, title.newText))
  expect(edited.files[second!.path]).toBe(next)
  expect(await history(session, 'undo')).toEqual(original)

  const button = '<button onclick="reader.next()" style="position:absolute;left:700px;top:600px;width:150px;height:70px">Next</button>'
  expect(await edit('file.patch', { path, oldText: '</body>', newText: button + '</body>' }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const saved = await f.reopen(opened.documentId)
  expect(saved.files[second!.path]).toBe(next)
  const page = await f.offline(saved)
  const frame = page.frameLocator('[data-page="start"] iframe')
  expect(await frame.locator('h1').innerText()).toBe('Independent title')
  expect(await frame.locator('p').innerText()).toBe('Ordinary body')
  expect(await frame.getByAltText('Figure').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1)
  await frame.getByRole('button', { name: 'Next' }).click()
  await page.frameLocator('[data-page="page-2"] iframe').getByRole('heading', { name: 'Next page' }).waitFor()
}, 30_000)

it.each(['mixed', 'srcdoc'] as const)('keeps the local %s activity interactive in its authored 520 × 200 viewport', async name => {
  const source = fixtures[name]
  const f = await htmlGlxFixture(source)
  if (name === 'mixed') await writeFile(f.file('activity.html'), activity)
  const opened = await f.workflow({ from: 'entry.html' })
  if (name === 'mixed') await unlink(f.file('activity.html'))
  const saved = await f.reopen(opened.documentId)
  expect(saved.files[saved.manifest.entry]).toBe(source)
  const page = await f.offline(saved)
  const local = page.frameLocator('iframe[title="Local activity"]')
  expect(await local.locator('body').evaluate(() => [innerWidth, innerHeight])).toEqual([520, 200])
  await local.getByRole('button', { name: 'Add' }).click()
  expect(await local.locator('output').innerText()).toBe('1')
  expect(await page.getByRole('heading').innerText()).toBe('Independent title')
  expect(await page.locator('output').count()).toBe(0)
}, 30_000)

it('keeps global scripts in one document and allows a whole-source rewrite with the same page identity and history', async () => {
  const f = await htmlGlxFixture(fixtures.global)
  const opened = await f.workflow({ content: fixtures.global })
  const original = modelToProjectData(opened.model)
  const page = await f.offline(original)
  expect(await page.locator('iframe').count()).toBe(0)
  await page.getByRole('button', { name: 'Add' }).click()
  expect(await page.locator('output').innerText()).toBe('1')
  expect(await page.getByRole('heading').innerText()).toBe('Global 1')

  const path = original.manifest.entry
  const edit = await f.edit(opened.documentId)
  const content = shell('<h1>Global edited without script</h1><p>New ordinary body</p>')
  const current = await edit('file.read', { path })
  if (current.kind !== 'read') throw new Error(JSON.stringify(current))
  expect(current.data).toMatchObject({ content: fixtures.global, version: expect.any(String) })
  const expectedVersion = (current.data as { version: string }).version
  const result = await edit('file.write', { path, mode: 'replace', content, expectedVersion })
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const session = f.host.registry.get(opened.documentId)
  expect(await history(session, 'undo')).toEqual(original)
  const revised = await history(session, 'redo')
  expect(revised.deck).toEqual(original.deck)
  expect(revised.files[path]).toBe(content)
  const saved = await f.reopen(opened.documentId)
  expect(saved).toEqual(revised)
  await page.setContent((await compileDelivery(saved)).html)
  expect(await page.getByRole('heading').innerText()).toBe('Global edited without script')
  expect(await page.locator('p').innerText()).toBe('New ordinary body')
  expect(await page.locator('script, button, output').count()).toBe(0)
}, 30_000)

it('places ordinary and interactive originals in separate blocks in a single project edit', async () => {
  const f = await htmlGlxFixture(activity)
  const opened = await f.host.createGlx(createGlxModel({ title: 'Mixed', entry: 'index.html', files: {
    'title.html': Buffer.from('<h1>Independent ordinary text</h1>'), 'activity.html': Buffer.from(activity),
  } }))
  await f.host.tools.attachRunDocument(f.runId, opened.documentId, true)
  const blocks = [
    { id: 'heading', pageId: 'start', path: 'title.html', frame: { x: 30, y: 30, w: 800, h: 100, z: 1 } },
    { id: 'exercise', pageId: 'start', path: 'activity.html', frame: { x: 30, y: 180, w: 520, h: 200, z: 2 } },
  ]
  const result = await f.host.tools.execute(f.runId, randomUUID(), { name: 'project.edit', input: {
    operationId: randomUUID(), expectedRevision: opened.revision, operations: blocks.map(block => ({ op: 'block.place', block })),
  } })
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const session = f.host.registry.get(opened.documentId)
  expect(session.read()).toMatchObject({ revision: opened.revision + 1, undoDepth: opened.undoDepth + 1 })
  expect((await history(session, 'undo')).canvas.blocks).toHaveLength(0)
  await history(session, 'redo')
  const saved = await f.reopen(opened.documentId)
  expect(saved.canvas.blocks).toMatchObject(blocks)
  const page = await f.offline(saved)
  const local = page.frameLocator('[data-block="exercise"] iframe')
  await local.getByRole('button', { name: 'Add' }).click()
  expect(await local.locator('output').innerText()).toBe('1')
  expect(await local.locator('body').evaluate(() => [innerWidth, innerHeight])).toEqual([520, 200])
  expect(await page.frameLocator('[data-block="heading"] iframe').locator('h1').innerText()).toBe('Independent ordinary text')
}, 30_000)

it('preserves grid slots, ordinary and linked-data JSON, native form validation and shared CSS feedback', async () => {
  const slides = [fixtures.stage, fixtures.json, fixtures.headJson, fixtures.form, fixtures.css]
  const f = await htmlGlxFixture(fixtures.stage)
  const saved = await f.reopen((await f.workflow({ slides })).documentId)
  expect(saved.deck.pages.map(p => saved.files[p.path])).toEqual(slides)
  const page = await f.offline(saved)
  const frame = page.frameLocator('section[data-page]:not([hidden]) iframe')
  const next = () => page.getByRole('button', { name: '下一页', exact: true }).click()
  expect(await frame.locator('#stage').evaluate(node => getComputedStyle(node).display)).toBe('grid')
  expect(await frame.locator('#stage [data-gl-slot]').allTextContents()).toEqual(['Local heading', 'Body', 'Feedback', 'Apply'])
  await next()
  expect(JSON.parse((await frame.locator('body script[type="application/json"]').textContent())!)).toEqual({ hello: 'world' })
  await next()
  expect(JSON.parse((await frame.locator('head script[type="application/ld+json"]').textContent())!)).toEqual({ name: 'Head data' })
  await next()
  const answer = frame.getByLabel('Answer')
  expect(await answer.evaluate((input: HTMLInputElement) => [input.form?.id, input.form?.checkValidity()])).toEqual(['activity', false])
  await answer.fill('Filled')
  expect(await answer.evaluate((input: HTMLInputElement) => input.form?.checkValidity())).toBe(true)
  await next()
  const feedback = frame.locator('.feedback')
  expect(await feedback.evaluate(node => getComputedStyle(node).display)).toBe('none')
  await frame.getByText('Show feedback').click()
  expect(await feedback.evaluate(node => getComputedStyle(node).display)).toBe('block')
  expect(await feedback.innerText()).toBe('Shared CSS feedback')
}, 30_000)

it('retains the old draft if the target is gone, then writes the corrected text and original geometry into the saved page', async () => {
  const f = await htmlGlxFixture(fixtures.records)
  const opened = await f.host.open(f.sourcePath)
  await f.host.tools.attachRunDocument(f.runId, opened.documentId, true)
  const context = { runId: f.runId, workspaceRoot: f.workspace, permission: 'workspace' as const }
  const replace = (content: string) => f.host.agentFiles.execute(context, 'file.write',
    { path: f.sourcePath, mode: 'replace', content }, randomUUID())
  await expect(replace(shell('<p>Removed binding</p>'))).rejects.toThrow(/#recorded.*转接/)
  const session = f.host.registry.get(opened.documentId)
  expect(session.read()).toEqual(opened)
  await replace(shell('<p id="recorded">Changed baseline</p>'))
  expect(session.read().undoDepth).toBe(opened.undoDepth + 1)
  expect(await readFile(f.sourcePath, 'utf8')).toBe(fixtures.records)
  const saved = await f.reopen((await f.desktop()).documentId)
  expect(saved.files[saved.manifest.entry]).not.toMatch(/cw-html-authoring-|data-cw-author-key|Human text/)
  const page = await f.offline(saved)
  const text = page.locator('#recorded')
  expect(await text.innerText()).toBe('Changed baseline')
  expect(await text.evaluate(node => getComputedStyle(node).translate)).toBe('12px')
}, 30_000)
