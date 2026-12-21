// @vitest-environment node
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { applyLinkagePlan, designFieldConflict, planDesignField, planEmbeddedWorkbookEdit,
  type LinkageProjectSnapshot, type OfficeCellReference } from '../../src/core/office/linkage'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { newDesign, newLayer, cloneLayers, type DesignLayer } from '../../src/renderer/workbench/studio/designBoard'
import { readDesignArchive } from '../../src/shared/workbench/designArchive'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { linkedWorkbook } from '../helpers/workbookLinkage'

it('keeps the selected poster threshold on its own Excel cell through moves, copies, conflicts and undo', async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('报名')
  sheet.addRow([.7, .7])
  for (const ref of ['A1', 'B1']) sheet.getCell(ref).numFmt = '0%'
  const { model, assetId, version } = await linkedWorkbook(new Uint8Array(await book.xlsx.writeBuffer()),
    { sheet: '报名' }, ['B1'], 'A1:B1')
  const text = '实报 70% · 满 70% 成行'
  const label = newLayer('text', { text })
  const [clone] = cloneLayers([label], 0)
  expect(clone.id).not.toBe(label.id)
  function original(model: LinkageProjectSnapshot, name: string, layer?: DesignLayer) {
    const bytes = new TextEncoder().encode(JSON.stringify({ format: 'guoling.design', version: 1, assets: [],
      board: { ...newDesign(), id: name, layers: layer ? [layer] : [] } }))
    model.bytes[name] = bytes
    model.assets[name] = { ...model.assets[name], id: name, path: name + '.design.json', designVersion: resourceContentSha256(bytes) }
  }
  const renderDesign = async (bytes: Uint8Array) => readDesignArchive(new TextDecoder().decode(bytes)).board.layers[0].text
  original(model, 'poster', label)
  original(model, 'copy', clone)
  for (const id of ['a', 'b', 'c']) model.placements[id] = { id, designId: id === 'c' ? 'copy' : 'poster', html: text }
  const bind = async (base: LinkageProjectSnapshot, id: string, layerId: string, cell: string) => {
    const asset = base.assets[base.placements[id].designId!]
    const edits = await planDesignField(base, id, { type: 'bind', layerId, assetId, sheet: '报名', cell,
      text: '70%', start: text.lastIndexOf('70%') }, asset.designVersion!, version, run, renderDesign)
    return applyLinkagePlan(base, edits).snapshot
  }
  const first = await bind(model, 'a', label.id, 'A1')
  const retargeted = await bind(first, 'a', label.id, 'b1')
  const linked = await bind(retargeted, 'c', clone.id, 'B1')
  expect(linked.assets.poster.designVersion).toBe(model.assets.poster.designVersion)
  const reference = linked.assets.poster.officeCells![label.id] as OfficeCellReference
  expect(reference).toMatchObject({ cell: 'B1', sheet: '报名' })
  expect(linked.assets.copy.officeCells![clone.id]).toEqual(reference)
  expect(designFieldConflict('实报 70% · 满 70% 即可成行', reference)).toBe(false)
  expect(designFieldConflict('实报 70% · 满 90% 成行', reference)).toBe(true)
  const edit = (base: LinkageProjectSnapshot) => planEmbeddedWorkbookEdit(base, 'grid', { format: 'xlsx', edits: [
    { type: 'sheetRename', sheet: '报名', name: '本期' }, { type: 'insertRows', sheet: '本期', index: 1, count: 1 },
    { sheet: '本期', cell: 'B2', value: .75 },
  ] }, run, version, { renderDesign })
  const batch = applyLinkagePlan(linked, (await edit(linked)).edits)
  const changed = batch.snapshot
  for (const id of ['a', 'b', 'c']) expect(changed.placements[id].html).toBe('实报 70% · 满 75% 成行')
  expect(changed.assets.poster.officeCells![label.id]).toMatchObject({ sheet: '本期', cell: 'B2',
    text: { prefix: '实报 70% · 满 ', suffix: ' 成行', lastValue: '75%' } })
  const restored = batch.undo(changed)
  expect(restored.assets.poster.officeCells![label.id]).toMatchObject({ sheet: '报名', cell: 'B1' })
  expect(await renderDesign(restored.bytes.poster)).toBe(text)
  const revised = structuredClone(restored)
  original(revised, 'poster', { ...label, text: '手改 90%' })
  original(revised, 'copy', { ...clone, locked: true })
  const proposal = await edit(revised)
  expect(proposal.notices).toEqual(expect.arrayContaining([expect.stringContaining('已手改'), expect.stringContaining('已锁定')]))
  const protectedDraft = applyLinkagePlan(revised, proposal.edits).snapshot
  expect(await renderDesign(protectedDraft.bytes.poster)).toBe('手改 90%')
  expect(await renderDesign(protectedDraft.bytes.copy)).toBe(text)
  const deleted = structuredClone(restored)
  original(deleted, 'poster')
  expect(applyLinkagePlan(deleted, (await edit(deleted)).edits).snapshot.assets.poster.officeCells).toBeUndefined()
}, 30000)
