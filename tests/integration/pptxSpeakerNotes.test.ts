// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { mergeOfficeContent } from '../../src/main/workbench/office/officeDraftMerge'

const read = (bytes: Uint8Array) => {
  const view = inspectOfficeContent(bytes, 'pptx')
  if (view.format !== 'pptx') throw new Error('expected PPTX')
  return view.slides
}

it('saves speaker notes and chart data together while merging a concurrent title edit', async ({ onTestFinished }) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pptx-notes-'))
  onTestFinished(() => fs.rm(directory, { recursive: true, force: true }))
  const workspaceRoot = path.join(directory, 'workspace'), filename = path.join(workspaceRoot, '报表.pptx')
  await fs.mkdir(workspaceRoot)
  const original = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
    { title: '达成率', notes: '二月 60%。', chart: { type: 'column', categories: ['一月', '二月'], series: [{ name: '达成率', values: [70, 60] }] } },
    { title: '讨论', notes: '请各组分享。' },
  ] })
  await fs.writeFile(filename, original.bytes)
  const [slide] = read(original.bytes), shape = slide.shapes.find(item => item.chart)!
  const host = new DocumentHostService(path.join(directory, 'owner')), files = new AgentFileService(host)
  const context = { runId: 'notes', workspaceRoot, permission: 'workspace' as const }
  const office = new OfficeFileService(host), opened = await office.bindWorking(filename, true)
  await files.executeOffice(context, 'office.inspect', { path: filename }, 'read')
  await office.edit(opened, { format: 'pptx', operation: 'edit', edits: [
    { slide: 0, shape: 'title', text: '人工修订的标题' },
  ] }, { actor: 'human' })
  const text = '二月 85%。\n比一月高 15 个百分点。'
  const edit = (edits: unknown[], id: string) => files.executeOffice(context, 'office.edit',
    { path: filename, content: { format: 'pptx', edits } }, id)
  await edit([{ type: 'chartValue', slide: 0, shapeId: shape.shapeId, series: 0, point: 1, value: 85 },
    { type: 'notes', slide: 0, text }], 'chart-and-script')
  await expect(edit([{ type: 'notes', slide: 0, notesVersion: slide.notesVersion, text: '旧稿' }], 'stale')).rejects.toThrow('备注部件或版本')
  await office.saveWorking(await office.bindWorking(filename))
  const saved = await fs.readFile(filename), pkg = new OfficePackage(saved), [first, second] = read(saved)
  expect(first.notes).toBe(text)
  expect(second.notes).toBe('请各组分享。')
  expect(first.shapes.find(item => item.name === 'title')?.text).toBe('人工修订的标题')
  expect(first.shapes.find(item => item.chart)?.chart?.series[0].values[1].value).toBe(85)
  const book = inspectOfficeContent(pkg.parts[shape.chart!.embeddedWorkbook!], 'xlsx')
  expect(book.format === 'xlsx' && book.sheets[0].cells.find(cell => cell.cell === 'B3')?.value).toBe(85)
  const page = descendants(pkg.xml(first.notesPart!), NS.drawing, 'fld')[0]
  expect([page.getAttribute('type'), page.textContent]).toEqual(['slidenum', '1'])
}, 15_000)

it('changes only the notes part, removes obsolete paragraphs and reports competing script edits', async () => {
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '提问', notes: '讨论' }] })
  const change = (source: Uint8Array, text: string) => {
    const { part, partVersion, notesPart, notesVersion } = read(source)[0]
    return applyOfficeContent(source, { format: 'pptx', operation: 'edit', edits: [
      { type: 'notes', slide: 0, part, partVersion, notesPart: notesPart!, notesVersion: notesVersion!, text },
    ] })
  }
  const extended = await change(bytes, '提问\n讨论\n汇报')
  const shortened = await change(extended.bytes, '提问')
  expect(shortened.changedParts).toEqual([read(bytes)[0].notesPart])
  expect(read(shortened.bytes)[0].notes).toBe('提问')
  const other = await change(bytes, '独立思考')
  const merged = await mergeOfficeContent(bytes, extended, other.bytes)
  expect(read(merged.bytes)[0].notes).toBe('提问\n独立思考\n汇报')
  const competing = await change(bytes, '直接汇报')
  await expect(mergeOfficeContent(bytes, competing, other.bytes)).rejects.toThrow('冲突')
})
