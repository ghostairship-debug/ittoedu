import { z } from 'zod'
import { designArchive, embeddedDesignSource, planDesignInsertion, planEmbeddedDesignEdit,
  type DesignModel } from '../../course/embeddedDesign'
import { designFieldSpan, planDesignField, type DesignFieldChange } from '../../course/embeddedDesignFields'
import { resourceContentSha256Async } from '../../../shared/resourceContent'
import type { ComponentFrame } from '../../../shared/contracts/component-platform'
import { excelReferences } from '../../../shared/contracts/component-platform/project'
import { designArchiveLimit, designArchiveTooLarge } from '../../../shared/workbench/designArchive'
import type { ComponentProjectFileHost } from './coordinator'
import type { ComponentProjectFile } from './projection'

export function inspectProjectDesign(model: DesignModel, file: ComponentProjectFile) {
  if (file.binding?.kind !== 'asset' || !file.bytes) throw new Error('设计原件已移除。')
  const { board } = designArchive(file.bytes)
  const cells = excelReferences(model.project.assets[file.binding.assetId].officeCells)
  const layers = board.layers.map(({ image: _image, text, ...layer }) => {
    const ref = cells[layer.id]
    const span = ref && designFieldSpan(text, ref)
    return { ...layer, ...(layer.type === 'text' && { text }),
      ...(ref && { field: { workbook: model.project.assets[ref.assetId]?.path, sheet: ref.sheet, cell: ref.cell,
        start: span?.prefix.length, value: ref.text?.lastValue, manuallyEdited: !span } }) }
  })
  const note = !file.original?.instanceId ? '编辑前请先在页面 insert 时用此路径作为 from 复用原画板。'
    : '同一路径用 project.apply 的 content 传 JSON，如 {"edits":[{"id":"图层编号","text":"新标题","color":"#123456"}]}。可改文字、位置、尺寸、颜色和透明度。锁定图层先由作者解锁。' +
    '关联片段用 {"field":{"type":"bind","layerId":"图层编号","start":0,"text":"70%","workbook":"工程内 XLSX 路径","sheet":"表名","cell":"F1"}}，起点从 0 计。断开用 {"field":{"type":"unlink","layerId":"图层编号"}}。'
  return { ...file, content: JSON.stringify({ ...board, layers }), note }
}

const id = z.string().min(1)
const number = z.number().finite()
const editsSchema = z.strictObject({ edits: z.array(z.strictObject({
  id, name: z.string().optional(), text: z.string().optional(), color: z.string().regex(/^#[a-f0-9]{6}$/i).optional(),
  bold: z.boolean().optional(), fontSize: number.positive().optional(), align: z.enum(['left', 'center', 'right']).optional(),
  x: number.optional(), y: number.optional(), width: number.positive().optional(), height: number.positive().optional(),
  rotation: number.optional(), opacity: number.min(0).max(1).optional(), hidden: z.boolean().optional(),
})).min(1) })
const fieldSchema = z.strictObject({ field: z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('bind'), layerId: id, start: number.int().nonnegative(), text: id, workbook: id, sheet: id, cell: id }),
  z.strictObject({ type: z.literal('unlink'), layerId: id }),
]) })

export async function designRevision(bytes: Uint8Array, host: ComponentProjectFileHost, sourceVersion?: string) {
  if (!host.renderDesign) throw new Error('当前环境无法绘制设计图层。')
  if (bytes.byteLength > designArchiveLimit) throw new Error(designArchiveTooLarge)
  const { width, height, layers } = designArchive(bytes).board
  const [version, html] = await Promise.all([sourceVersion ?? resourceContentSha256Async(bytes), host.renderDesign(bytes)])
  return { width, height, layers, bytes, html, version }
}

export async function prepareDesignInsertion(model: DesignModel, surfaceId: string,
  file: { filename: string; bytes: Uint8Array }, assetId: string | undefined, region: ComponentFrame | undefined,
  host: ComponentProjectFileHost) {
  return planDesignInsertion(model, surfaceId, { assetId, name: file.filename.split(/[\\/]/).at(-1),
    ...(region && { width: region.width, height: region.height, x: region.transform[4], y: region.transform[5] }) },
  await designRevision(file.bytes, host))
}

export async function prepareProjectDesignEdit(model: DesignModel, file: ComponentProjectFile, change: unknown,
  host: ComponentProjectFileHost) {
  const instanceId = file.original?.instanceId
  if (!instanceId || file.binding?.kind !== 'asset') throw new Error('请先用此路径作为 from 插入共享画板，再编辑原件。')
  const source = embeddedDesignSource(model, instanceId)
  if (source.id !== file.binding.assetId) throw new Error('画板已换源，请重新读取。')
  const readPaths = [['assets', source.id], ['instances', instanceId, 'authoring', 'designView']]
  if (!change || typeof change !== 'object' || Array.isArray(change)) throw new Error('请提供图层 edits 或 field。')
  if ('field' in change) {
    const { field } = fieldSchema.parse(change)
    let input: DesignFieldChange, version: string | undefined
    if (field.type === 'unlink') input = field
    else {
      const { workbook, ...range } = field
      const book = Object.values(model.project.assets).find(a => a.workbookVersion && a.path === workbook)
      if (!book) throw new Error('请使用当前工程中 XLSX 原件的路径。')
      readPaths.push(['assets', book.id])
      input = { ...range, assetId: book.id }
      version = book.workbookVersion
    }
    if (!host.embeddedWorkbook || !host.renderDesign) throw new Error('当前环境无法联动工作簿和图层。')
    const edits = await planDesignField(model, instanceId, input, source.version, version, host.embeddedWorkbook, host.renderDesign)
    return { edits, readPaths }
  }
  const archive = designArchive(source.bytes)
  const layers = new Map(archive.board.layers.map(layer => [layer.id, layer]))
  for (const { id, ...properties } of editsSchema.parse(change).edits) {
    const layer = layers.get(id)
    if (!layer) throw new Error('文字或图层已移除，请重新读取设计稿。')
    if (layer.locked) throw new Error('请先解锁图层「' + layer.name + '」。')
    if (layer.type !== 'text' && ['text', 'fontSize', 'bold', 'align'].some(key => key in properties))
      throw new Error('「' + layer.name + '」不是文字图层。')
    Object.assign(layer, properties)
  }
  const bytes = new TextEncoder().encode(JSON.stringify(archive))
  const edits = planEmbeddedDesignEdit(model, instanceId, source.version, await designRevision(bytes, host))
  return { edits, readPaths }
}
