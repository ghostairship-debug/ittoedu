// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { insertGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { operateWorkspaceOfficeLinks } from '../../src/main/workbench/office/workspaceOfficeLinks'
import { inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { operateWorkspaceLinks, readWorkspaceSource, resolveSource } from '../../src/main/workbench/workspaceLinks'
import type { WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {} }))

const workbook = async (value: number) => (await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
  sheets: [{ name: '报名', rows: [[value]] }] })).bytes
const edit = (value: number) => ({ edits: [{ sheet: '报名', cell: 'A1', value }] })
function reading(bytes: Uint8Array) {
  const content = inspectOfficeContent(bytes, 'xlsx')
  if (content.format !== 'xlsx') throw new Error('需要 Excel 原件')
  return content.sheets[0].cells[0].value
}

it('selects saved Excel and an unsaved draft separately, then embeds each one as an independent editable original', async () => {
  const h = await glxOfficeSession({})
  const { workspaceId } = await h.host.files.registerRoot(h.root)
  const name = '报名.xlsx', file = join(h.root, name)
  await writeFile(file, await workbook(23))
  const office = new OfficeFileService(h.host)
  const draft = await office.edit(await office.bindWorking(file, true),
    { format: 'xlsx', operation: 'edit', ...edit(99) }, { actor: 'human' })
  expect(reading((await readWorkspaceSource(h.host.files, workspaceId, name)).bytes)).toBe(23)
  expect(reading(await office.readWorking(draft.binding))).toBe(99)
  const placement = () => ({ pageId: 'start', epoch: h.epoch, baseRevision: h.session.revision })
  await insertGlxOriginal(h.host, h.owner, { path: name }, placement(), path => resolveSource(h.root, path))
  await insertGlxOriginal(h.host, h.owner, { officeDraft: draft.binding }, placement(), async () => { throw Error('不应重新解析磁盘稿') })
  const [saved, current] = h.snapshot().canvas.blocks
  expect(saved.path).not.toBe(current.path)
  expect(reading(h.bytes(saved.path))).toBe(23)
  expect(reading(h.bytes(current.path))).toBe(99)
  await h.edit(saved.path, edit(31).edits)
  const reopened = await h.save()
  expect(reading(reopened.files[saved.path] as Uint8Array)).toBe(31)
  expect(reading(reopened.files[current.path] as Uint8Array)).toBe(99)
  expect(reading(await office.readWorking(draft.binding))).toBe(99)
  expect(reading(await readFile(file))).toBe(23)
}, 30000)

it.each(['docx', 'pptx'] as const)('tracks a saved %s marker, pauses live updates and refreshes explicitly', async format => {
  const h = await glxOfficeSession({})
  const root = join(h.root, '工作区')
  await mkdir(root)
  const files = h.host.files
  const { workspaceId, rootEntryId } = await files.registerRoot(root)
  const source = { path: '报名.xlsx', sheet: '报名', cell: 'A1', mode: 'live' as const }
  const name = '通知.' + format, target = join(root, name), excel = join(root, source.path)
  const text = '报名待定人'
  const doc = await applyOfficeContent(undefined, format === 'docx'
    ? { operation: 'create', format, blocks: [{ type: 'paragraph', text }] }
    : { operation: 'create', format, slides: [{ title: text }] })
  await writeFile(target, doc.bytes)
  await writeFile(excel, await workbook(23))
  const office = new OfficeFileService(h.host)
  let binding = await office.bindWorking(target, true)
  const run = async (request: WorkspaceOfficeLinksRequest['request']) => {
    const result = await operateWorkspaceOfficeLinks(files, { type: 'workspace-office-links', workspaceId, binding, request }, office)
    binding = result.binding
    return result
  }
  const inspect = async () => {
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const entry = entries.find(item => item.name === source.path)
    if (entry?.status !== 'accessible') throw Error('找不到 Excel 原件')
    const result = await operateWorkspaceLinks(files, { type: 'workspace-links', workspaceId,
      request: { action: 'inspect', entryId: entry.entryId } })
    if (!result || typeof result !== 'object' || !('references' in result)) throw Error('缺少工作空间联动清单')
    return result.references.find(item => item.destination === name)
  }
  const seen = await run({ action: 'sheet', path: source.path })
  const paragraph = seen.inspection.paragraphs.find(p => p.text === text)!
  const bound = await run({ action: 'bind', paragraphId: paragraph.id, start: 2, text: '待定', source, sourceVersion: seen.sourceVersion })
  const [field] = bound.inspection.fields
  expect(field.value).toBe('23')
  expect(inspectOfficeFields(await readFile(target)).fields).toEqual([])
  binding = await office.saveWorking(binding)
  expect(await inspect()).toMatchObject({ source: source.path, mode: 'live', state: 'current', placement: { fieldId: field.id } })
  await writeFile(excel, await workbook(26))
  expect(await inspect()).toMatchObject({ state: 'changed' })
  const check = await run({ action: 'refresh', checkOnly: true })
  expect(check.review).toContain(field.id)
  expect(check.inspection.fields[0].value).toBe('23')
  const adopted = await run({ action: 'refresh', id: field.id })
  expect(adopted.inspection.fields[0].value).toBe('26')
  await run({ action: 'mode', id: field.id, mode: 'manual' })
  await writeFile(excel, await workbook(31))
  const auto = await run({ action: 'refresh', liveOnly: true })
  expect(auto.inspection.fields[0].value).toBe('26')
  expect((await run({ action: 'refresh', id: field.id })).inspection.fields[0].value).toBe('31')
  if (format === 'docx') {
    const revised = await office.edit(binding, { format, operation: 'edit', edits: [{
      type: 'replaceRange', start: { paragraph: 0, offset: 2 }, end: { paragraph: 0, offset: 4 },
      paragraphs: [{ runs: [{ text: '36' }] }],
    }] }, { actor: 'human' })
    binding = revised.binding
    await writeFile(excel, await workbook(38))
    const conflicted = await run({ action: 'refresh', id: field.id })
    expect(conflicted.conflicts).toContain(field.id)
    expect(conflicted.inspection.fields[0]).toMatchObject({ conflict: true, value: '36' })
  }
  const released = await run({ action: 'unlink', id: field.id })
  expect(released.inspection.fields).toEqual([])
  expect(released.inspection.paragraphs.map(p => p.text)).toContain(format === 'docx' ? '报名36人' : '报名31人')
  const undo = await office.moveHistory(binding, 'undo')
  expect(inspectOfficeFields(await office.readWorking(undo.binding)).fields[0].id).toBe(field.id)
  expect(inspectOfficeFields(await readFile(target)).fields[0].value).toBe('23')
}, 40000)

it('reads the selected design source but never redirects the project to an outside workbook or a read-only write', async () => {
  const book = await workbook(23)
  const path = '报名.xlsx'
  const h = await glxOfficeSession({ [path]: book })
  const root = join(h.root, '工作区')
  await mkdir(root)
  const { workspaceId } = await h.host.files.registerRoot(root)
  await writeFile(join(h.root, path), book)
  await writeFile(join(root, path), book)
  for (const outside of ['../' + path, join(h.root, path), join(root, path)])
    await expect(readWorkspaceSource(h.host.files, workspaceId, outside)).rejects.toThrow()
  const board = { ...newDesign(), layers: [newLayer('text', { text: '海报' })] }
  const design = JSON.stringify({ format: 'guoling.design', version: 1, board, assets: [] })
  await writeFile(join(root, '海报.design.json'), design)
  const source = await readWorkspaceSource(h.host.files, workspaceId, '海报.design.json')
  expect(JSON.parse(new TextDecoder().decode(source.bytes)).board.layers[0].text).toBe('海报')
  const runId = randomUUID()
  const tools = h.host.tools
  await tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: h.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'read-only', workspaceRoot: root } })
  try {
    const target = { path: 'project:' + path }
    expect(await tools.execute(runId, randomUUID(), { name: 'office.inspect', input: target }))
      .toMatchObject({ kind: 'read', data: { writable: false } })
    expect(await tools.execute(runId, randomUUID(), { name: 'office.edit',
      input: { ...target, content: { format: 'xlsx', ...edit(39) } } })).toMatchObject({ kind: 'error' })
    expect(reading(h.bytes(path))).toBe(23)
    expect(h.owner.read().undoDepth).toBe(0)
  } finally { await tools.stop(runId) }
}, 30000)
