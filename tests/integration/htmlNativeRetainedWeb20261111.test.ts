// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { addGlxPage } from '../../src/main/workbench/glx/GlxInsert'
import { applyProjectEditToSession, createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

const original = JSON.parse(readFileSync(new URL('../fixtures/nativeDeclarationRetainedWeb20261111.json', import.meta.url), 'utf8')) as {
  input: { content: string }
}
// The archived grid and paint order are unchanged. Supply the title as HTML
// in its original slot, with the dimensions and typography from the lesson.
const lesson = original.input.content.replace(/<guoling-native [^>]*><\/guoling-native>/,
  '<h1 style="margin:0;width:1080px;height:62px;font-size:42px;font-weight:bold;color:#102B46">一场雨之后</h1>')
const manual = '<p>未保存的人工修改，请保留</p>'

async function withDraft() {
  const f = await htmlGlxFixture(lesson)
  const opened = await f.workflow({ content: '<p>人工原稿</p>' })
  const session = f.host.registry.get(opened.documentId)
  const author = createGlxProjectSession(session, { actor: 'human' })
  const project = author.snapshot()
  project.files[project.manifest.entry] = manual
  await author.commit(project, author.revision)
  const before = session.read()
  expect(before.dirty).toBe(true)
  expect(before.undoDepth).toBe(opened.undoDepth + 1)
  return { f, session, author, before }
}

it('keeps the authored title above its subtitle and the unsaved human draft through insertion, edit and cold open', async () => {
  const { f, session, author, before } = await withDraft()
  const inserted = await addGlxPage(session, { pageId: 'start', filename: f.sourcePath, epoch: before.epoch,
    baseRevision: before.revision }, f.host)
  expect(inserted.undoDepth).toBe(before.undoDepth + 1)
  const project = author.snapshot()
  expect(project.files[project.manifest.entry]).toBe(manual)
  const { path, id } = project.deck.pages[1]!
  expect(project.files[path]).toBe(lesson)
  const edit = await f.edit(before.documentId)
  const change = { oldText: '先看这场雨', newText: '先看这场雨 · 本地修订' }
  expect(await edit('file.patch', { path, ...change })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const saved = await f.reopen(before.documentId)
  expect(saved.files[saved.manifest.entry]).toBe(manual)
  expect(saved.files[path]).toBe(lesson.replace(change.oldText, change.newText))
  const page = await f.offline(saved)
  expect(await page.frameLocator('[data-page="start"] iframe').locator('p').innerText()).toContain('未保存的人工修改')
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  const stage = page.frameLocator('[data-page="' + id + '"] iframe')
  const title = stage.getByRole('heading', { name: '一场雨之后', exact: true })
  await title.waitFor({ state: 'visible' })
  expect(await title.evaluate(node => getComputedStyle(node).fontSize)).toBe('42px')
  expect(await stage.locator('.card-kicker').first().innerText()).toBe(change.newText)
  const box = await title.boundingBox(), next = await stage.locator('.subtitle').boundingBox()
  expect(box!.height).toBeGreaterThan(0)
  expect(box!.y + box!.height).toBeLessThanOrEqual(next!.y)
  const columns = await stage.locator('.layout .card').evaluateAll(cards => cards.map(card => card.getBoundingClientRect().x))
  expect(columns).toHaveLength(3)
  expect(columns[0]).toBeLessThan(columns[1]!)
  expect(columns[1]).toBeLessThan(columns[2]!)
}, 30_000)

it('rolls back the entire batch if a middle page lacks its source, preserving the unsaved edit and history', async () => {
  const { session, author, before } = await withDraft()
  const commits: unknown[] = []
  const unsubscribe = session.subscribeCommits(c => commits.push(c))
  try {
    await expect(applyProjectEditToSession(session, { operationId: 'invalid-batch', expectedRevision: before.revision,
      operations: [
        { op: 'page.duplicate', pageId: 'start', newPageId: 'prepared', path: 'prepared.html' },
        { op: 'page.add', page: { id: 'table', path: 'missing.html', title: '表格', width: 1280, height: 720 } },
        { op: 'page.update', pageId: 'start', patch: { title: '不应提交' } },
      ] }, { actor: 'agent' })).rejects.toThrow(/missing-source: missing\.html/)
    expect(commits).toHaveLength(0)
    expect(session.read()).toEqual(before)
    expect(author.snapshot().files).not.toHaveProperty(['prepared.html'])
    expect(author.snapshot().files['index.html']).toBe(manual)
  } finally { unsubscribe() }
})

it('keeps the existing archived page locally editable without reinterpreting its custom data', async () => {
  const html = original.input.content
  const f = await htmlGlxFixture(html)
  const { documentId, model } = await f.desktop()
  const path = modelToProjectData(model).manifest.entry
  const edit = await f.edit(documentId)
  expect(await edit('file.read', { path })).toMatchObject({ kind: 'read', data: { content: html } })
  const change = { oldText: '先看这场雨', newText: '先看这场雨 · 本地修订' }
  expect(await edit('file.patch', { path, ...change })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect((await f.reopen(documentId)).files[path]).toBe(html.replace(change.oldText, change.newText))
})

