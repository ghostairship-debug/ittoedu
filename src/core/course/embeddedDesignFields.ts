import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { excelReferences, type ComponentAsset, type OfficeCellReference } from '../../shared/contracts/component-platform/project'
import { resourceContentSha256Async } from '../../shared/resourceContent'
import { designArchiveLimit, designArchiveTooLarge } from '../../shared/workbench/designArchive'
import type { EmbeddedWorkbookResult } from '../../shared/workbench/embeddedWorkbook'
import type { WorkbookReferenceChange } from '../../shared/workbench/embeddedWorkbook'
import { designArchive, embeddedDesignSource, planDesignRevision, type DesignModel } from './embeddedDesign'
import { bindWorkbookText, refreshWorkbookText, workbookTextSpan as designFieldSpan, type WorkbookTextSelection } from './workbookText'
export { designFieldSpan }
import type { WorkbookRunner } from './embeddedWorkbook'

export type DesignRenderer = (bytes: Uint8Array) => Promise<string>
export type DesignFieldChange =
  | (WorkbookTextSelection & { layerId: string })
  | { type: 'unlink'; layerId: string }

type Archive = ReturnType<typeof designArchive>
type Fields = Record<string, OfficeCellReference>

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
  const ref = await bindWorkbookText(model, layer.text, change, runWorkbook, workbookVersion)
  const { prefix, lastValue, suffix } = ref.text
  const next = { ...cells, [layerId]: ref }
  if (lastValue === change.text) return writeFields(model, asset, next)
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
      const { ref: shifted, span, value } = refreshWorkbookText(name, ref, layer.text, workbook, content, notices)
      cells[id] = shifted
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
