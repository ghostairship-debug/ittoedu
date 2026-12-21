import { z } from 'zod'
import { nanoid } from 'nanoid'
import { embeddedOfficeAsset, embeddedOfficeSource, planEmbeddedOfficeEdit, planOfficeInsertion, type OfficeRunner } from '../../course/embeddedOffice'
import type { ComponentFrame } from '../../../shared/contracts/component-platform'
import type { OfficeViewRange } from '../../../shared/contracts/component-platform/project'
import { planOfficeField, type OfficeFieldChange } from '../../course/embeddedOfficeFields'
import { officeAgentEditContentSchema, officeEditContentSchema } from '../../../shared/workbench/officeFiles'
import { officeExcelRangeSourceSchema, officeTableTargetSchema, wordTargetSchema, type OfficeWordSource } from '../../../shared/workbench/officeFields'
import { officeTableTargets } from '../../../shared/workbench/officeTableTargets'
import { wordSources } from '../../../shared/workbench/wordSources'
import { originalTarget } from './workspaceOriginal'
import type { ComponentProjectFileHost, ComponentProjectSnapshot } from './coordinator'
import type { ComponentProjectFile } from './projection'

type Model = ComponentProjectSnapshot['model']
function original(model: Model, file: ComponentProjectFile) {
  if (file.binding?.kind !== 'asset') throw new Error('内嵌文档已移除。')
  const { version, ...source } = file.original?.instanceId ? embeddedOfficeSource(model, file.original.instanceId)
    : embeddedOfficeAsset(model, file.binding.assetId)
  if (source.id !== file.binding.assetId) throw new Error('文稿的显示位置已换源，请重新读取。')
  return { ...source, expectedVersion: version }
}

export async function inspectProjectOffice(model: Model, file: ComponentProjectFile, run: OfficeRunner, includeConsumers: boolean) {
  const source = original(model, file)
  const { inspection, fieldInfo } = await run(source)
  const asset = model.project.assets[source.id]
  const fields = fieldInfo?.fields.map(({ id, paragraphId, value, start, source: external, conflict }) => {
    const reference = asset.officeCells?.[id]
    const target = fieldInfo.paragraphs.find(p => p.id === paragraphId)
    const path = reference && model.project.assets[reference.assetId]?.path
    return { id, paragraphId, place: target?.label, start, value,
      ...(!reference ? external && { external } : 'target' in reference ? { word: path, target: reference.target }
        : { workbook: path, sheet: reference.sheet, cell: reference.cell }), ...(conflict && { manuallyEdited: true }) }
  })
  const targets = new Map<number, OfficeWordSource['target'][]>()
  const words = inspection.format === 'docx' && wordSources(inspection, fieldInfo?.fields)
  if (words) for (const { paragraph, target } of words.items)
    targets.set(paragraph, [...(targets.get(paragraph) ?? []), target])
  const usedBy = words && includeConsumers ? Object.values(model.project.assets).flatMap(consumer =>
    Object.entries(consumer.officeCells ?? {}).flatMap(([field, ref]) => ref.assetId === source.id && 'target' in ref
      ? [{ document: consumer.path, field, target: ref.target }] : [])) : []
  const info = inspection.format === 'docx' ? {
    paragraphs: inspection.paragraphs.map(({ index, text, editable, images }) => ({ index, text, targets: targets.get(index),
      ...(editable === false && { editable }), ...(images?.length && {
        images: images.map(({ index, name, alt, width, height }) => ({ index, name, alt, width, height })) }) })),
    ...(inspection.tables.length && { tables: inspection.tables }),
    ...(usedBy.length && { usedBy }),
  } : {
    slides: inspection.slides.map(({ index, shapes, notes }) => ({
      slide: index, ...(notes && { notes }),
      shapes: shapes.map(({ shapeId, name, kind, text, frame, cells, chart }) =>
        ({ slide: index, shapeId, name, kind, text, frame, cells, ...(chart && { series: chart.series }) })),
    })),
  }
  const example = inspection.format === 'docx'
    ? '{"edits":[{"type":"replaceText","oldText":"原文","text":"新文"}]}'
    : '{"edits":[{"slide":0,"shapeId":"读取到的编号","text":"新标题"}]}'
  const option = inspection.format === 'docx' ? '{"start":0,"end":1} 选择首两段' : '{"slide":0} 选择第一页'
  const tableTargets = officeTableTargets(inspection)
  const bindTable = tableTargets.length ? '已有表格可整块关联，例如 ' + JSON.stringify({ field: {
    type: 'bindRange', workbook: '工程内 XLSX 路径', sheet: '表名', range: 'A1:C3', target: tableTargets[0].target,
  } }) + '。target 取 tableTargets 中对应表格的 target，row 和 column 从 0 计，指定左上格。空白来源、合并格和已关联格保留原位，跳过原因见 diagnostics。' : ''
  const linking = words ? (targets.size
    ? 'PPT 引用整段时，word 用此路径，target 取该段 targets 中的一项。'
    : words.issue ?? 'PPT 可引用唯一主标题、带段落标识或 Excel 字段的单行段落。')
    : '引用工程内 Word 段落时，把 bind 改成 bindWord，用 word 和 target 代替 workbook、sheet、cell。word 用 DOCX 路径，target 原样取自 file.read 指定 source=project 返回的对应段落 targets。换源用 relinkWord。'
  const note = (originalTarget(model, file) ? '用 project.apply 在同一路径的 content 传 JSON 字符串，如 ' + example +
    '。段落、幻灯片和起始位置从 0 计。用 {"field":{"type":"bind","paragraphId":"段落标识","start":0,"text":"原文","workbook":"工程内 XLSX 路径","sheet":"表名","cell":"A1"}} 关联文字。换源用 relink 和 id 代替选区，断开用 {"field":{"type":"unlink","id":"字段标识"}}。' + bindTable
    : '修改此原件前请先在画布中插入共享视图。') + '插入共享视图时 from 用此路径，content 可传 ' + option + '。' + linking
  // The paragraph id is scoped to this exact source revision. Images, the
  // derived display HTML and internal slide versions stay out of the response.
  const positions = fieldInfo?.paragraphs.map(p => ({ paragraphId: p.id, place: p.label, paragraph: p.paragraph,
    ...(p.slide !== undefined && { slide: p.slide, shapeId: p.shapeId }) }))
  return { ...file, content: JSON.stringify({ format: source.format, ...(tableTargets.length && { tableTargets }),
    ...info, ...(fields?.length && { fields }), positions }), note }
}

const index = z.number().int().nonnegative()
export async function prepareOfficeInsertion(model: Model, surfaceId: string, file: { filename: string; bytes: Uint8Array },
  existing: string | undefined, region: ComponentFrame | undefined, content: string | undefined, host: ComponentProjectFileHost) {
  if (!host.embeddedOffice || !host.renderOffice) throw new Error('当前环境无法内嵌 Office 文档。')
  const format = /\.pptx$/i.test(file.filename) ? 'pptx' : 'docx'
  const name = file.filename.split(/[\\/]/).at(-1)
  const snapshot = await host.embeddedOffice({ id: existing ?? nanoid(), format, name, bytes: file.bytes })
  const options = content ? JSON.parse(content) : {}
  let range: OfficeViewRange | undefined
  if (snapshot.inspection.format === 'pptx') {
    const { slide } = z.strictObject({ slide: index.default(0) }).parse(options)
    const page = snapshot.inspection.slides[slide]
    if (!page) throw new Error('幻灯片编号超出范围，从 0 开始。')
    range = { format: 'pptx', slidePart: page.part }
  } else {
    const { start, end } = z.strictObject({ start: index.optional(), end: index.optional() }).parse(options)
    if (start !== undefined || end !== undefined) range = { format: 'docx', start: (start ?? 0) + 1,
      ...(end !== undefined && { end: end + 1 }) }
  }
  return planOfficeInsertion(model, surfaceId, { assetId: existing, name, range,
    ...(region && { width: region.width, height: region.height, x: region.transform[4], y: region.transform[5] }) },
  snapshot, host.renderOffice)
}

const id = z.string().min(1)
const ref = { workbook: id, sheet: id, cell: id }
const wordRef = { word: id, target: wordTargetSchema }
const selection = { paragraphId: id, start: index, text: id }
const fieldSchema = z.strictObject({ field: z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('bind'), ...selection, ...ref }),
  z.strictObject({ type: z.literal('bindRange'), workbook: id, sheet: id,
    range: officeExcelRangeSourceSchema.shape.range, target: officeTableTargetSchema }),
  z.strictObject({ type: z.literal('relink'), id, ...ref }),
  z.strictObject({ type: z.literal('bindWord'), ...selection, ...wordRef }),
  z.strictObject({ type: z.literal('relinkWord'), id, ...wordRef }),
  z.strictObject({ type: z.literal('unlink'), id }),
]) })

export async function prepareProjectOfficeEdit(model: Model, file: ComponentProjectFile, runId: string,
  change: unknown, host: ComponentProjectFileHost,
  capture: (path: string) => { snapshot: ComponentProjectSnapshot; file: ComponentProjectFile }) {
  if (!host.embeddedOffice || !host.renderOffice) throw new Error('当前宿主无法更新工程内的文稿视图。')
  const source = original(model, file), target = originalTarget(model, file)
  if (!target) throw new Error('请先用此文稿路径作为 from 插入共享视图，再编辑原件。')
  const { address, readPaths } = target
  if (!change || typeof change !== 'object' || Array.isArray(change)) throw new Error('请提供文稿 edits 或 field。')
  if ('field' in change) {
    const { field } = fieldSchema.parse(change)
    let input: OfficeFieldChange, version: string | undefined
    if (field.type === 'unlink') input = field
    else if ('word' in field) {
      const { word, ...selection } = field
      const { file: doc, snapshot } = capture(word)
      const asset = doc.binding?.kind === 'asset' && snapshot.model.project.assets[doc.binding.assetId]
      if (!asset || !asset.officeVersion || !/\.docx$/i.test(asset.path)) throw new Error('请使用当前工程中 DOCX 原件的路径。')
      input = { ...selection, assetId: asset.id }
      version = asset.officeVersion
      readPaths.push(['assets', asset.id])
    } else {
      const { workbook, ...selection } = field
      // Resolve the file identity, then read the workbook and document from
      // the same project revision. An undo can change both in one command.
      const { file: table } = capture(workbook)
      const book = table.binding?.kind === 'asset' && model.project.assets[table.binding.assetId]
      if (!book || !book.workbookVersion) throw new Error('请使用当前工程中 XLSX 原件的路径。')
      input = { ...selection, assetId: book.id }
      version = book.workbookVersion
      readPaths.push(['assets', book.id])
    }
    const diagnostics: Array<{ level: 'warning'; code: string; message: string }> = []
    const edits = await planOfficeField(model, address, input, source.expectedVersion, version, host.embeddedWorkbook, {
      embeddedOffice: host.embeddedOffice, renderOffice: host.renderOffice,
      notice: message => diagnostics.push({ level: 'warning', code: 'office-field-local', message }),
    })
    return { edits, readPaths, diagnostics }
  }
  if ('format' in change && change.format !== source.format) throw new Error('编辑内容的格式与原件不符。')
  const request = officeAgentEditContentSchema.parse({ ...change, format: source.format })
  const content = host.resolveEmbeddedOfficeEdit
    ? await host.resolveEmbeddedOfficeEdit(runId, request, await host.embeddedOffice(source))
    : officeEditContentSchema.parse(request)
  const updated = await host.embeddedOffice({ ...source, content })
  const edits = await planEmbeddedOfficeEdit(model, address, updated, host.renderOffice, source.expectedVersion, content, undefined, host.embeddedOffice)
  return { edits, readPaths, diagnostics: updated.diagnostics?.map(({ code, message }) => ({ code, message, level: 'warning' as const })) }
}
