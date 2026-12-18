import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { excelReferences, type ComponentAsset, type OfficeCellReference } from '../../shared/contracts/component-platform/project'
import { resourceContentSha256Async } from '../../shared/resourceContent'
import { designArchiveLimit, designArchiveTooLarge } from '../../shared/workbench/designArchive'
import { shiftEmbeddedWorkbookRef, type EmbeddedWorkbookResult } from '../../shared/workbench/embeddedWorkbook'
import { readCell } from '../../shared/workbench/officeCellValue'
import type { WorkbookReferenceChange } from '../../shared/workbench/embeddedWorkbook'
import { designArchive, embeddedDesignSource, planDesignRevision, type DesignModel } from './embeddedDesign'
import { readFieldWorkbook } from './embeddedOfficeFields'
import type { WorkbookRunner } from './embeddedWorkbook'

export type DesignRenderer = (bytes: Uint8Array) => Promise<string>
export type DesignFieldChange =
  | { type: 'bind'; layerId: string; start: number; text: string; assetId: string; sheet: string; cell: string }
  | { type: 'unlink'; layerId: string }

type Archive = ReturnType<typeof designArchive>
type Fields = Record<string, OfficeCellReference>

// Keep the span anchored from one end of the layer. Never search for a
// matching value elsewhere, or treat an extended number as the old value.
export function designFieldSpan(currentText: string, reference: OfficeCellReference) {
  const text = reference.text
  if (!text) return
  const { prefix, lastValue, suffix } = text
  if (currentText === prefix + lastValue + suffix) return text
  if (!lastValue) return
  const left = prefix.length, right = currentText.length - suffix.length - lastValue.length
  const fromLeft = suffix && currentText.startsWith(prefix + lastValue + suffix[0])
  const fromRight = prefix && currentText.endsWith(prefix.slice(-1) + lastValue + suffix)
  if (!fromLeft && !fromRight || fromLeft && fromRight && left !== right) return
  const start = fromLeft ? left : right
  return { prefix: currentText.slice(0, start), lastValue, suffix: currentText.slice(start + lastValue.length) }
}

export function designFieldConflict(currentText: string, reference: OfficeCellReference) {
  return !designFieldSpan(currentText, reference)
}

/** Keep the original image slots and only serialize when a layer changed.
 * Binding, moving or detaching a reference can be a metadata-only edit. */
async function writeFields(model: DesignModel, asset: ComponentAsset, cells: Fields, archive?: Archive, render?: DesignRenderer) {
  if (!archive) return planDesignRevision(model, asset, undefined, cells)
  if (!render) throw new Error('请在果铃编辑器中更新工作簿与关联的设计稿。')
  const { width, height, layers } = archive.board
  const bytes = new TextEncoder().encode(JSON.stringify(archive))
  if (bytes.byteLength > designArchiveLimit) throw new Error(designArchiveTooLarge)
  const [version, html] = await Promise.all([resourceContentSha256Async(bytes), render(bytes)])
  return planDesignRevision(model, asset, { width, height, layers, bytes, version, html }, cells)
}

export async function planDesignField(model: DesignModel, instanceId: string, change: DesignFieldChange,
  expectedVersion: string, workbookVersion: string | undefined, runWorkbook: WorkbookRunner, renderDesign: DesignRenderer) {
  const source = embeddedDesignSource(model, instanceId)
  if (source.version !== expectedVersion) throw new Error('设计稿已改变，请重新选择文字。')
  const asset = model.project.assets[source.id], cells = excelReferences(asset.officeCells)
  const { layerId } = change
  if (change.type === 'unlink') {
    delete cells[layerId]
    return writeFields(model, asset, cells)
  }
  const archive = designArchive(source.bytes)
  const layer = archive.board.layers.find(item => item.id === layerId)
  if (layer?.type !== 'text') throw new Error('找不到所选文字图层。')
  if (layer.locked) throw new Error('请先解锁文字图层，再关联单元格。')
  const { start, text, assetId, sheet } = change
  if (!Number.isInteger(start) || start < 0 || !text || !layer.text.startsWith(text, start))
    throw new Error('图层文字与选区不一致，请重新选择。')
  const workbook = await readFieldWorkbook(model, assetId, runWorkbook, workbookVersion)
  const ref = { assetId, sheet, cell: change.cell.trim().toUpperCase() }
  const lastValue = readCell(workbook.inspection.sheets, ref)
  const prefix = layer.text.slice(0, start), suffix = layer.text.slice(start + text.length)
  const next = { ...cells, [layerId]: { ...ref, text: { prefix, suffix, lastValue } } }
  if (lastValue === text) return writeFields(model, asset, next)
  layer.text = prefix + lastValue + suffix
  return writeFields(model, asset, next, archive, renderDesign)
}

/** Refresh each original once in the workbook operation. Never look for a
 * matching number elsewhere in a layer after the author has changed it. */
export async function planDesignWorkbookFields(model: DesignModel, workbookId: string,
  workbook: EmbeddedWorkbookResult['snapshot'], content: WorkbookReferenceChange | undefined, renderDesign?: DesignRenderer) {
  const edits: ComponentEdit[] = [], notices: string[] = []
  for (const asset of Object.values(model.project.assets)) {
    if (!asset.designVersion || !asset.officeCells || !Object.values(asset.officeCells).some(ref => ref.assetId === workbookId))
      continue
    const name = asset.filename ?? '设计稿'
    const archive = designArchive(model.resources.assets[asset.id])
    const layers = new Map(archive.board.layers.map(layer => [layer.id, layer]))
    const cells = excelReferences(asset.officeCells)
    let changed = false
    for (const [id, ref] of Object.entries(cells)) {
      if (ref.assetId !== workbookId) continue
      const layer = layers.get(id)
      if (layer?.type !== 'text') { delete cells[id]; continue }
      if (content) {
        const location = shiftEmbeddedWorkbookRef({ sheet: ref.sheet, range: ref.cell }, content)
        if (!location) throw new Error('「' + name + '」正在使用 ' + ref.sheet + '!' + ref.cell + '。请先更换来源或断开该字段。')
        cells[id] = { ...ref, sheet: location.sheet, cell: location.range }
      }
      let value: string
      try { value = readCell(workbook.inspection.sheets, cells[id]) }
      catch (error) {
        throw new Error(name + ' · ' + cells[id].sheet + '!' + cells[id].cell + ' · ' +
          (error instanceof Error ? error.message : String(error)))
      }
      const span = designFieldSpan(layer.text, ref)
      if (!span) {
        notices.push(name + ' · 「' + layer.name + '」已手改，保留了原文。')
        continue
      }
      if (span !== ref.text) cells[id] = { ...cells[id], text: span }
      if (value === span.lastValue) continue
      if (layer.locked) {
        notices.push(name + ' · 「' + layer.name + '」已锁定，保留了原文。')
        continue
      }
      layer.text = span.prefix + value + span.suffix
      cells[id] = { ...cells[id], text: { ...span, lastValue: value } }
      changed = true
    }
    edits.push(...await writeFields(model, asset, cells, changed ? archive : undefined, renderDesign))
  }
  return { edits, notices }
}
