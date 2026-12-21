// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { workspaceEmbeddedInventory, workspaceEmbeddedWorkbooks, readGlxWorkbook } from '../../src/main/workbench/workspaceEmbeddedReferences'

function fixture() {
  const project = modelToProjectData(createGlxModel({ title: '开放日' }))
  const sheet = '数据/报名.xlsx'
  project.files[sheet] = Uint8Array.of(1)
  project.files['备用.xlsx'] = Uint8Array.of(2)
  project.files['通知.docx'] = Uint8Array.of(3)
  project.files['汇报.pptx'] = Uint8Array.of(4)
  project.bindings.links = [
    { id: '人数', from: { path: sheet, sheet: '报名', field: 'C3' }, to: { path: '通知.docx', field: '报名人数' } },
    { id: '报告', from: { path: '通知.docx', field: '报名人数' }, to: { path: '汇报.pptx', field: '人数标签' } },
  ]
  for (const id of ['summary', 'copy']) project.canvas.blocks.push({
    id, shared: true, pageId: 'start', path: '汇报.pptx', frame: { x: 0, y: 0, w: 100, h: 40, z: 1 },
  })
  return { project, sheet }
}

it('tracks Word and PPT consumers through saved binding identities, including an indirectly used workbook', () => {
  const { project, sheet } = fixture()
  const session = new ProjectEditSession(project)
  const inventory = workspaceEmbeddedInventory(session)
  expect(inventory.projectId).toBe(project.manifest.projectId)
  const item = (id: string) => inventory.internal.find(item => item.id === id)!
  expect(item(sheet).readers).toMatchObject([{ id: '通知.docx', areas: { sheet: '报名', ranges: ['C3'] } }])
  expect(item('通知.docx').readers).toMatchObject([{ id: '汇报.pptx', location: '第 1 页 · 开放日' }])
  expect(item('汇报.pptx').views.map(view => view.instanceId)).toEqual(['summary', 'copy'])
  expect(workspaceEmbeddedWorkbooks(session).map(book => book.assetId)).toEqual([sheet])
})

it('isolates the reader from mutations and never substitutes a renamed or unrelated workbook', () => {
  const { project, sheet } = fixture()
  project.bindings.workbookMoves = [{ path: sheet, edits: [{ type: 'insertRows', sheet: '报名', index: 1, count: 1 }] }]
  const session = new ProjectEditSession(project)
  const [origin] = workspaceEmbeddedWorkbooks(session)
  const read = readGlxWorkbook(session, { ...origin, name: '旧名称.xlsx' })
  expect(read.name).toBe('报名.xlsx')
  read.bytes[0] = 17
  read.workbookMoves!.length = 0
  expect(readGlxWorkbook(session, origin).bytes[0]).toBe(1)
  expect(readGlxWorkbook(session, origin).workbookMoves).toHaveLength(1)
  expect(() => readGlxWorkbook(session, { ...origin, projectId: 'another' })).toThrow('工程已变化')
  expect(() => readGlxWorkbook(session, { ...origin, assetId: '备用.xlsx' })).toThrow('不再使用')
  const active = session.snapshot()
  active.bindings.publicCells = [{ path: '备用.xlsx', sheet: '试算', cells: ['B2'] }]
  session.commit(active, session.revision)
  expect(workspaceEmbeddedWorkbooks(session).map(book => book.assetId)).toContain('备用.xlsx')
})
