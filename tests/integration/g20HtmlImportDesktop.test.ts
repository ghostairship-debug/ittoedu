// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { importGlxOriginal, insertGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('imports a selected HTML program and its dependencies without replacing the source document', async () => {
  const html = '<p>原件</p><script src="./entry.js"></script>'
  const f = await htmlGlxFixture(html)
  await fs.writeFile(f.file('entry.js'), 'document.body.dataset.answer=42')
  const source = await f.host.open(f.sourcePath)
  const authorize = vi.fn(async () => { throw new Error('No second file selection') })
  const imported = await importGlxOriginal(f.host, { documentId: source.documentId, epoch: source.epoch }, authorize)
  expect(authorize).not.toHaveBeenCalled()
  expect(imported).toMatchObject({ dirty: true, revision: 1, undoDepth: 1 })
  const project = await f.reopen(imported.documentId)
  expect(String(project.files[project.manifest.entry]).replace(/^\uFEFF/, '')).toBe(html)
  expect(f.host.registry.get(source.documentId).read()).toMatchObject({ epoch: source.epoch, dirty: false })
  expect(await fs.readFile(f.sourcePath, 'utf8')).toBe(html)
  const page = await f.offline(project)
  expect(await page.evaluate(() => document.body.dataset.answer)).toBe('42')
})

it('keeps missing-resource references with usable content while retaining the original for repair', async () => {
  const html = '<h1>正文</h1><img src="missing.png">'
  const f = await htmlGlxFixture(html)
  const downloaded = await f.reopen((await f.desktop()).documentId)
  expect(downloaded.files[downloaded.manifest.entry]).toBe(html)
  expect((await f.host.tools.workflowSource(f.runId, 'entry.html')).diagnostics)
    .toContainEqual(expect.objectContaining({ code: 'missing-relative-resource', reference: 'missing.png', repairable: true }))
})

it('rejects a stale source epoch or denied selection before creating a project', async () => {
  const f = await htmlGlxFixture('<main>one</main>')
  const opened = await f.host.open(f.sourcePath)
  const denied = vi.fn(async () => { throw new Error('cancelled') })
  await expect(importGlxOriginal(f.host, { documentId: opened.documentId, epoch: randomUUID() }, denied)).rejects.toThrow('原件')
  expect(denied).not.toHaveBeenCalled()
  await expect(importGlxOriginal(f.host, { path: f.sourcePath }, denied)).rejects.toThrow('cancelled')
  expect(f.host.registry.listIdentities()).toHaveLength(1)
})

it('does not insert into a target changed during source selection and preserves the other edit', async () => {
  const f = await htmlGlxFixture('<main>one</main>')
  const { documentId, epoch, revision } = await f.host.createGlx(createGlxModel({ title: '目标' }))
  const session = f.host.registry.get(documentId)
  const choice = { path: f.sourcePath }, target = { epoch, baseRevision: revision, pageId: 'start' }
  await expect(insertGlxOriginal(f.host, session, choice, target, async filename => {
    await insertGlxOriginal(f.host, session, choice, target, async value => value)
    return filename
  })).rejects.toThrow('已改变')
  expect(modelToProjectData(session.read().model).canvas.blocks).toHaveLength(1)
  expect(session.read()).toMatchObject({ undoDepth: 1, revision: 1 })
})
