// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import type { OfficeTableChoice } from '../../src/shared/workbench/officeTableTargets'

it.each(['docx', 'pptx'] as const)('discovers and links a table in an embedded %s through project.read/apply', async format => {
  const root = await mkdtemp(join(tmpdir(), 'glx-table-tools-'))
  onTestFinished(async () => {
    if (dirname(resolve(root)) === resolve(tmpdir())) await rm(root, { recursive: true, force: true })
  })
  const name = '核对单.' + format, rows = [['班级', '第一项', '第二项'], ['甲', '', '手写备注'], ['乙', '', '']]
  const [xlsx, document] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [['甲班', null], ['乙班', 23]] }] }),
    applyOfficeContent(undefined, format === 'docx'
      ? { format, operation: 'create', blocks: [{ type: 'table', rows: [['封面']] }, { type: 'table', rows }] }
      : { format, operation: 'create', slides: [{ title: '开场', table: { rows: [['封面']] } }, { title: '报名', table: { rows } }] }),
  ])
  await Promise.all([writeFile(join(root, '报名.xlsx'), xlsx.bytes), writeFile(join(root, name), document.bytes)])
  const host = new DocumentHostService(join(root, 'cache'))
  host.setOfficeRenderer(async ({ inspection }, view) => {
    if (inspection.format === 'docx') return '<p>' + inspection.tables.flat(2).join(' ') + '</p>'
    if (inspection.format !== 'pptx' || view.format !== 'pptx') throw Error('Expected PPT')
    const slide = inspection.slides.find(item => item.part === view.slidePart)!
    return '<p>' + slide.shapes.flatMap(shape => shape.cells ?? []).flat().join(' ') + '</p>'
  })
  const { documentId } = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10(),
    resources: { assets: {}, components: {} } }, '春游.glx')
  const runId = 'office-table'
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(() => host.tools.stop(runId))
  let serial = 0
  async function call(tool: string, input: Record<string, unknown>) {
    const result = await host.tools.execute(runId, 'step-' + ++serial, { name: tool, input })
    if (result.kind !== 'read') throw new Error(JSON.stringify(result))
    const data = result.data as { files: { path: string; type: string }[]; workbook: string; office: string;
      content: string; note?: string; commit?: string; diagnostics?: { message: string }[] }
    if (tool === 'project.apply') expect(data.commit, JSON.stringify(data)).toBe('committed')
    return data
  }
  const page = (await call('project.list', {})).files.find(item => item.path.startsWith('pages/') && item.type === 'structure')!.path
  const insert = (from: string, view: object) => call('project.apply', { path: page, intent: 'insert', from, content: JSON.stringify(view) })
  const { workbook } = await insert('报名.xlsx', { sheet: '报名', range: 'A1:B2' })
  const { office } = await insert(name, format === 'pptx' ? { slide: 1 } : {})
  const read = async () => call('project.read', { path: office })
  const before = await read()
  expect(before.note).toContain('"type":"bindRange"')
  const choices: OfficeTableChoice[] = JSON.parse(before.content).tableTargets
  expect(choices).toHaveLength(2)
  expect(choices[1]).toMatchObject({ rows: 3, columns: 3, ...(format === 'pptx' ? { slide: 1 } : {}) })
  const target = { ...choices[1].target, row: 1, column: 1 }
  const apply = (path: string, change: object) => call('project.apply', { path, content: JSON.stringify(change) })
  const initial = await host.internalAPI.read(documentId)
  const linked = await apply(office, { field: { type: 'bindRange', workbook, sheet: '报名', range: 'a1:b2', target } })
  expect(linked.diagnostics).toContainEqual(expect.objectContaining({ message: expect.stringMatching(/跳过 1 格.*B1/) }))
  const after = await host.internalAPI.read(documentId)
  expect(after.undoDepth).toBe(initial.undoDepth + 1)
  function tables(content: string): string[][][] {
    const doc = JSON.parse(content)
    return format === 'docx' ? doc.tables : doc.slides.map((slide: { shapes: Array<{ cells?: string[][] }> }) =>
      slide.shapes.find(shape => shape.cells)!.cells)
  }
  const actual = (await read()).content
  expect(tables(actual)).toEqual([[['封面']], [rows[0], ['甲', '甲班', '手写备注'], ['乙', '乙班', '23']]])
  expect(JSON.parse(actual).fields).toMatchObject(['A1', 'A2', 'B2'].map(cell => ({ workbook, cell, sheet: '报名' })))
  const move = async (type: 'undo' | 'redo') => {
    const { epoch, revision } = await host.internalAPI.read(documentId)
    expect(await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
      operationId: type + '-table', mutation: { type } })).toMatchObject({ status: 'applied' })
    return (await read()).content
  }
  const restored = await move('undo')
  expect(tables(restored)).toEqual(tables(before.content))
  expect(JSON.parse(restored).fields).toBeUndefined()
  expect(JSON.parse(await move('redo')).fields).toEqual(JSON.parse(actual).fields)
  await call('project.read', { path: workbook })
  await apply(workbook, { edits: [{ sheet: '报名', cell: 'B2', value: 26 }] })
  expect(tables((await read()).content)[1][2][2]).toBe('26')
}, 30_000)
