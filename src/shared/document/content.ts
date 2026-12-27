import { z } from 'zod'
import { ownRecordSchema, ownJsonValueSchema } from '../ownRecordSchema'
import { chartNativeContentObjectSchema } from '../contracts/native-v1/schema'
import type { NativeChartContent, TextRunStyle } from '../contracts/native-v1/types'
import { tableCellSpan, tableMergeIssues, tableMergeRegionSchema, type TableMergeRegion } from '../tableMerge'
import { parseDocumentMath } from './math'
import { assetReferencePath, courseComponentNameIssue } from '../composition/projectReferences'
import { normalizeDocumentColor } from './color'

// The 048 root switch will consume these definitions; no legacy Flow writer uses them.
export interface InlineLink { href: string; title?: string }
export type MathStyle = { fontSize?: number; color?: string }
export type FlowInline = { rangeIds?: string[] } & (
  | { type: 'text'; text: string; style?: TextRunStyle; code?: boolean; link?: InlineLink }
  | { type: 'math'; formulaId: string; latex: string; accessibleText: string; style?: MathStyle; link?: InlineLink }
  | { type: 'component'; instanceId: string; accessibleText: string; style?: TextRunStyle; link?: InlineLink }
)
export interface FlowTextContent { inlines: FlowInline[] }
const textAlignment = z.enum(['left', 'center', 'right'])
type TextAlignment = z.infer<typeof textAlignment>
type ParagraphStyle = { textAlign?: TextAlignment; lineSpacing?: number; textDefaults?: TextRunStyle }
export type DocumentBlock = { id: string } & (
  | ({ type: 'paragraph'; content: FlowTextContent } & ParagraphStyle)
  | ({ type: 'heading'; content: FlowTextContent; level: 1 | 2 | 3 | 4 | 5 | 6 } & ParagraphStyle)
  | ({ type: 'quote'; content: FlowTextContent; citation?: FlowTextContent } & ParagraphStyle)
  | { type: 'list'; ordered: boolean; start?: number; items: { id: string; content: FlowTextContent }[] }
  | { type: 'divider' }
  /**
   * `source` is a written `assets/...` reference kept as written; software binds `assetId` to the asset
   * now at that path and drops the binding when it goes. Without `source`, `assetId` is required.
   */
  | { type: 'media'; assetId?: string; source?: string; mediaKind: 'image' | 'audio' | 'video'; altText?: string; caption?: FlowTextContent; layout: 'content-width' | 'wide' | 'full-width'; wrap?: 'none' | 'left' | 'right' | 'both'; crop?: { left: number; top: number; right: number; bottom: number }; cropX?: number; cropY?: number }
  | { type: 'table'; caption?: FlowTextContent; headerEnabled?: boolean; columns: { id: string; header: FlowTextContent; textAlign?: TextAlignment }[]; rows: { id: string; cells: Record<string, FlowTextContent> }[]; merges?: TableMergeRegion[] }
  | { type: 'chart'; chart: NativeChartContent; height: number }
  | { type: 'formula'; formulaId: string; latex: string; accessibleText: string; style?: MathStyle }
  | { type: 'code'; code: string; language?: string }
  | { type: 'callout'; tone: 'note' | 'example' | 'warning' | 'conclusion'; title?: FlowTextContent; body: FlowTextContent }
  | { type: 'section'; title: FlowTextContent; collapsedByDefault: boolean; blocks: DocumentBlock[] }
  | { type: 'component'; component: { packageId: string; version: string }; props: Record<string, unknown>; staticFallbackAssetId: string; wrap?: 'none' | 'left' | 'right' | 'both' }
  /** A previously saved Markdown object fence. Keep its opaque identity and any authored children. */
  | { type: 'course-instance'; title?: string; blocks?: DocumentBlock[] }
  /**
   * A named course component (`components/<name>.html`). `project.components` owns its definition; the block
   * keeps only the name and its own instance fields, and shows a placeholder titled `title` until the name exists.
   */
  | { type: 'course-component'; name: string; title?: string; height?: number; wrap?: 'none' | 'left' | 'right' | 'both' }
)

export type DocumentTable = Extract<DocumentBlock, { type: 'table' }>
export const documentIdSchema = z.string().min(1)
const color = z.string().transform((value, context) => {
  const normalized = normalizeDocumentColor(value)
  if (normalized !== undefined) return normalized
  context.addIssue({ code: 'custom', message: '颜色需要可解析的 RGB 或 RGBA 色值' })
  return z.NEVER
})
export const documentTextStyleSchema = z.object({
  baseline: z.number().finite().min(-1).max(1).optional(), color: color.optional(),
  bold: z.boolean().optional(), italic: z.boolean().optional(), underline: z.boolean().optional(),
  strike: z.boolean().optional(), emphasis: z.boolean().optional(), highlightColor: color.nullable().optional(),
  fontFamily: z.string().trim().min(1).max(300).optional(), fontSize: z.number().finite().min(8).max(400).optional(),
}).strict()
export const documentMathStyleSchema = documentTextStyleSchema.pick({ fontSize: true, color: true })
export const inlineLinkSchema = z.object({ href: z.string().min(1), title: z.string().optional() }).strict()
const latexSchema = (display: boolean) => z.string().min(1).max(16384).superRefine((value, ctx) => {
  try { parseDocumentMath(value, undefined, display) } catch (error) { ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : '无效公式' }) }
})
const rangeFields = { rangeIds: z.array(documentIdSchema).optional() }
const mathFields = { formulaId: documentIdSchema, accessibleText: z.string().trim().min(1).max(4000), style: documentMathStyleSchema.optional() }
export const documentInlineSchema: z.ZodType<FlowInline> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), ...rangeFields, text: z.string(), style: documentTextStyleSchema.optional(), code: z.boolean().optional(), link: inlineLinkSchema.optional() }).strict(),
  z.object({ type: z.literal('math'), ...rangeFields, ...mathFields, latex: latexSchema(false), link: inlineLinkSchema.optional() }).strict(),
  z.object({ type: z.literal('component'), ...rangeFields, instanceId: documentIdSchema, accessibleText: z.string(), style: documentTextStyleSchema.optional(), link: inlineLinkSchema.optional() }).strict(),
])
export const documentTextContentSchema = z.object({ inlines: z.array(documentInlineSchema) }).strict()
const base = { id: documentIdSchema }
const cropFraction = z.number().finite().min(0).max(1)
const documentMediaCropSchema = z.object({
  left: cropFraction, top: cropFraction, right: cropFraction, bottom: cropFraction,
}).strict()
const media = z.object({ ...base, type: z.literal('media'), assetId: documentIdSchema.optional(),
  source: z.string().min(1).max(2000).refine(value => assetReferencePath(value) !== null, '素材引用须指向 assets/ 下的文件').optional(),
  mediaKind: z.enum(['image', 'audio', 'video']), altText: z.string().max(4000).optional(),
  caption: documentTextContentSchema.optional(), layout: z.enum(['content-width', 'wide', 'full-width']),
  wrap: z.enum(['none', 'left', 'right', 'both']).optional(), crop: documentMediaCropSchema.optional(),
  cropX: cropFraction.optional(), cropY: cropFraction.optional(),
}).strict().superRefine((block, ctx) => {
  if (block.assetId === undefined && block.source === undefined) ctx.addIssue({ code: 'custom', path: ['assetId'], message: '媒体正文块需要素材或素材引用' })
  if (block.mediaKind !== 'image' && (block.crop || block.cropX !== undefined || block.cropY !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['crop'], message: '只有图片正文块可以裁剪' })
  }
  if (block.crop && (block.crop.left + block.crop.right >= 0.99 || block.crop.top + block.crop.bottom >= 0.99)) {
    ctx.addIssue({ code: 'custom', path: ['crop'], message: '图片每个方向的裁剪总量必须小于 99%' })
  }
})
const paragraph = { content: documentTextContentSchema, textAlign: textAlignment.optional(), lineSpacing: z.number().finite().min(0).max(200).optional(), textDefaults: documentTextStyleSchema.optional() }
const table = z.object({
  ...base, type: z.literal('table'), caption: documentTextContentSchema.optional(), headerEnabled: z.boolean().optional(),
  columns: z.array(z.object({ id: documentIdSchema, header: documentTextContentSchema, textAlign: textAlignment.optional() }).strict()).min(1).max(256),
  rows: z.array(z.object({ id: documentIdSchema, cells: ownRecordSchema(z.string(), documentTextContentSchema) }).strict()).max(100000),
  merges: z.array(tableMergeRegionSchema).max(10000).optional(),
}).strict().superRefine((block, ctx) => {
  for (const message of tableMergeIssues(block)) ctx.addIssue({ code: 'custom', path: ['merges'], message })
  const columns = new Set(block.columns.map(c => c.id))
  if (columns.size !== block.columns.length) ctx.addIssue({ code: 'custom', path: ['columns'], message: '列身份重复' })
  if (new Set(block.rows.map(r => r.id)).size !== block.rows.length) ctx.addIssue({ code: 'custom', path: ['rows'], message: '行身份重复' })
  block.rows.forEach((r, index) => {
    if (Object.keys(r.cells).length !== columns.size || Object.keys(r.cells).some(c => !columns.has(c))) ctx.addIssue({ code: 'custom', path: ['rows', index, 'cells'], message: '每行必须包含全部列且无额外列' })
    for (const [column, cell] of Object.entries(r.cells)) {
      if (cell.inlines.some(i => i.type !== 'text' || i.text.length > 0) && tableCellSpan(block, r.id, column).covered) ctx.addIssue({ code: 'custom', path: ['rows', index, 'cells', column], message: '合并覆盖格必须为空' })
    }
  })
})
export const documentBlockSchema: z.ZodType<DocumentBlock> = z.lazy(() => z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('paragraph'), ...paragraph }).strict(),
  z.object({ ...base, type: z.literal('heading'), level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)]), ...paragraph }).strict(),
  z.object({ ...base, type: z.literal('quote'), ...paragraph, citation: documentTextContentSchema.optional() }).strict(),
  z.object({ ...base, type: z.literal('list'), ordered: z.boolean(), start: z.number().int().optional(), items: z.array(z.object({ id: documentIdSchema, content: documentTextContentSchema }).strict()).min(1).max(10000) }).strict(),
  z.object({ ...base, type: z.literal('divider') }).strict(),
  media,
  table,
  z.object({ ...base, type: z.literal('chart'), chart: chartNativeContentObjectSchema, height: z.number().finite().min(160).max(1600) }).strict(),
  z.object({ ...base, type: z.literal('formula'), ...mathFields, latex: latexSchema(true) }).strict(),
  z.object({ ...base, type: z.literal('code'), code: z.string().max(5000000), language: z.string().trim().min(1).max(100).optional() }).strict(),
  z.object({ ...base, type: z.literal('callout'), tone: z.enum(['note', 'example', 'warning', 'conclusion']), title: documentTextContentSchema.optional(), body: documentTextContentSchema }).strict(),
  z.object({ ...base, type: z.literal('section'), title: documentTextContentSchema, collapsedByDefault: z.boolean(), blocks: z.array(documentBlockSchema).max(100000) }).strict(),
  z.object({ ...base, type: z.literal('component'), component: z.object({ packageId: documentIdSchema, version: z.string().trim().min(1).max(100) }).strict(), props: ownRecordSchema(z.string(), ownJsonValueSchema), staticFallbackAssetId: documentIdSchema, wrap: z.enum(['none', 'left', 'right', 'both']).optional() }).strict(),
  // An opaque fence ID is independent of display names and filenames.
  z.object({ id: z.string().min(1), type: z.literal('course-instance'), title: z.string().optional(), blocks: z.array(documentBlockSchema).max(100000).optional() }).strict(),
  z.object({ ...base, type: z.literal('course-component'),
    name: z.string().superRefine((value, ctx) => { const issue = courseComponentNameIssue(value); if (issue) ctx.addIssue({ code: 'custom', message: issue }) }),
    title: z.string().max(500).optional(), height: z.number().finite().positive().max(10_000).optional(),
    wrap: z.enum(['none', 'left', 'right', 'both']).optional() }).strict(),
]))

/** All editable body slots, including headers/captions that were formerly strings. */
export function documentTextSlots(block: DocumentBlock): { key: string; content: FlowTextContent }[] {
  switch (block.type) {
    case 'paragraph': case 'heading': return [{ key: 'content', content: block.content }]
    case 'quote': return [{ key: 'content', content: block.content }, ...(block.citation ? [{ key: 'citation', content: block.citation }] : [])]
    case 'list': return block.items.map(item => ({ key: `item:${item.id}`, content: item.content }))
    case 'table': return [...block.columns.map(c => ({ key: `column:${c.id}`, content: c.header })), ...block.rows.flatMap(r => Object.entries(r.cells).map(([c, content]) => ({ key: `cell:${JSON.stringify([r.id, c])}`, content }))), ...(block.caption ? [{ key: 'caption', content: block.caption }] : [])]
    case 'media': return block.caption ? [{ key: 'caption', content: block.caption }] : []
    case 'callout': return [...(block.title ? [{ key: 'title', content: block.title }] : []), { key: 'body', content: block.body }]
    case 'section': return [{ key: 'title', content: block.title }]
    default: return []
  }
}
export interface DocumentVisibleTextSlot {
  key: string
  content: FlowTextContent
  tableCell?: { rowId: string | null; columnId: string; rowSpan: number; columnSpan: number }
}
/** Editor order is caption, header, then visible cells in declared column order. */
export function documentVisibleTextSlots(block: DocumentBlock): DocumentVisibleTextSlot[] {
  if (block.type !== 'table') return documentTextSlots(block)
  return [...(block.caption ? [{ key: 'caption', content: block.caption }] : []),
    ...(block.headerEnabled===false ? []:block.columns.map(column => ({ key: `column:${column.id}`, content: column.header,
      tableCell: { rowId: null, columnId: column.id, rowSpan: 1, columnSpan: 1 } }))),
    ...block.rows.flatMap(row => block.columns.flatMap(column => {
      const span = tableCellSpan(block, row.id, column.id)
      return span.covered ? [] : [{ key: `cell:${JSON.stringify([row.id, column.id])}`, content: row.cells[column.id],
        tableCell: { rowId: row.id, columnId: column.id, rowSpan: span.rowSpan, columnSpan: span.columnSpan } }]
    }))]
}
/** Children of an expanded native reading group remain formal instance children, not saved data. */
export function documentBlockChildren(block: DocumentBlock): DocumentBlock[] | undefined {
  return block.type === 'section' ? block.blocks : block.type === 'course-instance' ? block.blocks : undefined
}
export function walkDocument(blocks: readonly DocumentBlock[], visit: (block: DocumentBlock) => void): void {
  for (const block of blocks) { visit(block); const children = documentBlockChildren(block); if (children) walkDocument(children, visit) }
}
export const documentContentSchema = z.object({ blocks: z.array(documentBlockSchema).max(100000) }).strict().superRefine((doc, ctx) => {
  const ids = new Set<string>()
  const add = (id: string) => {
    if (ids.has(id)) ctx.addIssue({ code: 'custom', message: `重复身份：${id}` })
    ids.add(id)
  }
  walkDocument(doc.blocks, block => {
    add(block.id)
    if (block.type === 'formula') add(block.formulaId)
    if (block.type === 'list') block.items.forEach(i => add(i.id))
    if (block.type === 'table') { block.rows.forEach(r => add(r.id)); block.columns.forEach(c => add(c.id)) }
    for (const { content } of documentTextSlots(block)) for (const atom of content.inlines) if (atom.type === 'math') add(atom.formulaId)
  })
})
export type DocumentContent = z.infer<typeof documentContentSchema>
export const plainDocumentText = (content: FlowTextContent): string => content.inlines.map(i => i.type === 'text' ? i.text : i.accessibleText).join('')
export const documentTextLength = (content: FlowTextContent): number => content.inlines.reduce((n, i) => n + (i.type !== 'text' ? 1 : Array.from(i.text).length), 0)

export function normalizeDocumentText(content: FlowTextContent): FlowTextContent {
  const result: FlowInline[] = []
  const key = (i: FlowInline) => JSON.stringify(i.type === 'text' ? { code: i.code ?? false, link: i.link, rangeIds: i.rangeIds, style: Object.fromEntries(Object.entries(i.style ?? {}).sort(([a], [b]) => a.localeCompare(b))) } : {})
  for (const inline of content.inlines) {
    if (inline.type === 'text' && inline.text === '') continue
    const last = result.at(-1)
    if (last?.type === 'text' && inline.type === 'text' && key(last) === key(inline)) last.text += inline.text
    else result.push(structuredClone(inline))
  }
  return { inlines: result }
}

export function sliceDocumentText(
  content: FlowTextContent,
  start: number,
  end: number,
): FlowTextContent {
  const from = Math.max(0, Math.min(documentTextLength(content), start))
  const to = Math.max(from, Math.min(documentTextLength(content), end))
  let cursor = 0
  return normalizeDocumentText({ inlines: content.inlines.flatMap(inline => {
    const size = inline.type !== 'text' ? 1 : Array.from(inline.text).length
    const left = Math.max(0, from - cursor), right = Math.min(size, to - cursor)
    cursor += size
    if (right <= left) return []
    return [inline.type !== 'text' ? structuredClone(inline) : { ...structuredClone(inline), text: Array.from(inline.text).slice(left, right).join('') }]
  }) })
}

