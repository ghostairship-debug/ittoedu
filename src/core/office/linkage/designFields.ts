import type { LinkageOriginalAsset, LinkagePlanOperation, LinkageProjectSnapshot as DesignModel, OfficeCellReference } from './model'
import { LinkageConflictError, originalReads, replaceOriginal } from './model'
import { resourceContentSha256Async } from '../../../shared/resourceContent'
import { readDesignArchive, designArchiveLimit, designArchiveTooLarge } from '../../../shared/workbench/designArchive'
import type { EmbeddedWorkbookResult, WorkbookReferenceChange } from '../../../shared/workbench/embeddedWorkbook'
import { bindWorkbookText, refreshWorkbookText, workbookTextSpan as designFieldSpan, type WorkbookTextSelection } from './textFields'
import type { WorkbookRunner } from './workbook'

export { designFieldSpan }
export type DesignRenderer = (bytes: Uint8Array) => Promise<string>
export type DesignFieldChange =
  | (WorkbookTextSelection & { layerId: string })
  | { type: 'unlink'; layerId: string }

const designArchive = (bytes: Uint8Array) => readDesignArchive(new TextDecoder().decode(bytes))
type Archive = ReturnType<typeof designArchive>
type Fields = Record<string, OfficeCellReference>
export type DesignProjection = (id: string, html: string, board: Archive['board']) => string

function excelReferences(cells: LinkageOriginalAsset['officeCells']): Fields {
  return Object.fromEntries(Object.entries(cells ?? {}).filter((pair): pair is [string, OfficeCellReference] => 'sheet' in pair[1]))
}

export function designFieldConflict(currentText: string, reference: OfficeCellReference) {
  return !designFieldSpan(currentText, reference)
}

/** Keep the original image slots and only serialize when a layer changed.
 * Binding, moving or detaching a reference can be a metadata-only edit. */
async function writeFields(model: DesignModel, asset: LinkageOriginalAsset, cells: Fields, workbookId?: string, archive?: Archive,
  render?: DesignRenderer, project?: DesignProjection): Promise<LinkagePlanOperation[]> {
  const { officeCells, ...rest } = asset
  if (!archive && JSON.stringify(cells) === JSON.stringify(officeCells ?? {})) return []
  if (archive) {
    const ids = new Set(archive.board.layers.filter(layer => layer.type === 'text').map(layer => layer.id))
    cells = Object.fromEntries(Object.entries(cells).filter(([id]) => ids.has(id)))
  }
  const updated = Object.keys(cells).length ? { ...rest, officeCells: cells } : rest
  const reads = workbookId ? originalReads(model, workbookId) : undefined
  if (!archive) return [replaceOriginal(model, updated, model.bytes[asset.id], reads)]
  if (!render) throw new Error('请在果铃编辑器中更新工作簿与关联的设计稿。')
  const { width, height } = archive.board
  const bytes = new TextEncoder().encode(JSON.stringify(archive))
  if (bytes.byteLength > designArchiveLimit) throw new Error(designArchiveTooLarge)
  const [version, html] = await Promise.all([resourceContentSha256Async(bytes), render(bytes)])
  const edits = [replaceOriginal(model, {
    ...updated, designVersion: version, byteLength: bytes.byteLength, width, height,
  }, bytes, reads)]
  const viewReads = originalReads(model, asset.id)
  for (const placement of Object.values(model.placements)) {
    if (placement.designId === asset.id)
      edits.push({ kind: 'design', placement, html: project?.(placement.id, html, archive.board) ?? html, reads: viewReads })
  }
  return edits
}

export async function planDesignField(model: DesignModel, instanceId: string, change: DesignFieldChange,
  expectedVersion: string, workbookVersion: string | undefined, runWorkbook: WorkbookRunner, renderDesign: DesignRenderer, project?: DesignProjection) {
  const id = model.placements[instanceId]?.designId
  if (!id) throw new Error('当前位置的设计画板已移除。')
  const asset = model.assets[id]
  if (!asset?.designVersion || !model.bytes[id]) throw new Error('工程缺少设计原件。')
  if (asset.designVersion !== expectedVersion) throw new LinkageConflictError('设计稿已改变，请重新选择文字。')
  const cells = excelReferences(asset.officeCells)
  const { layerId } = change
  if (change.type === 'unlink') {
    delete cells[layerId]
    return writeFields(model, asset, cells)
  }
  const archive = designArchive(model.bytes[id])
  const layer = archive.board.layers.find(item => item.id === layerId)
  if (layer?.type !== 'text') throw new Error('找不到所选文字图层。')
  if (layer.locked) throw new Error('请先解锁文字图层，再关联单元格。')
  const ref = await bindWorkbookText(model, layer.text, change, runWorkbook, workbookVersion)
  const { prefix, lastValue, suffix } = ref.text
  const next = { ...cells, [layerId]: ref }
  if (lastValue === change.text) return writeFields(model, asset, next, ref.assetId)
  layer.text = prefix + lastValue + suffix
  return writeFields(model, asset, next, ref.assetId, archive, renderDesign, project)
}

/** Refresh each original once in the workbook operation. Never look for a
 * matching number elsewhere in a layer after the author has changed it. */
export async function planDesignWorkbookFields(model: DesignModel, workbookId: string,
  workbook: EmbeddedWorkbookResult['snapshot'], content: WorkbookReferenceChange | undefined, renderDesign?: DesignRenderer,
  project?: DesignProjection, readers = Object.values(model.assets)) {
  const edits: LinkagePlanOperation[] = [], notices: string[] = []
  for (const asset of readers) {
    if (!asset.designVersion || !asset.officeCells || !Object.values(asset.officeCells).some(ref => ref.assetId === workbookId))
      continue
    const name = asset.filename ?? '设计稿'
    const archive = designArchive(model.bytes[asset.id])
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
    edits.push(...await writeFields(model, asset, cells, workbookId, changed ? archive : undefined, renderDesign, project))
  }
  return { edits, notices }
}
