import { workbookStructureOperations } from './workbookStructureSchema'
import { docxCreate } from './docxCreation'
import { xlsxCreate, cellValue } from './xlsxCreation'
import { chartText, pptxCreate, pptxToolCreate } from './pptxCreation'
import { z } from 'zod'
import { docxParagraphStyleSchema, docxTextStyleSchema } from './docxFormatting'
import { docxAdvancedEditSchema, docxImageSourceEditSchema, officeImageSource } from './docxAdvancedEditing'
import type { DocxTableCellProperties, DocxTableColumnSizing, DocxSectionSettings, DocxInlineImage } from './docxAdvancedEditing'
import type { DocxListNumbering, DocxParagraphStyle, DocxTextStyle } from './docxFormatting'
import { xlsxRuleEditSchema } from './xlsxRules'
import { xlsxProductivityEditSchema } from './xlsxProductivity'
import { xlsxRangeTransferEditSchema } from './xlsxRangeTransfer'
import type { XlsxValidationInspection, XlsxConditionalInspection, XlsxCellValidationFeedback } from './xlsxRules'
import type { XlsxChartInspection } from './xlsxCharts'
import type { OfficeField } from './officeFields'
export { docxParagraphStyleSchema, docxTextStyleSchema }
export type { DocxParagraphStyle, DocxTextStyle }
export type { DocxTableColumnSizing } from './docxAdvancedEditing'

export const officeFormatSchema = z.enum(['docx', 'xlsx', 'pptx'])
export type OfficeFormat = z.infer<typeof officeFormatSchema>

const docxTextPosition = z.object({ paragraph: z.number().int().nonnegative(), offset: z.number().int().nonnegative() })
export type DocxBodyBlock =
  | { type: 'paragraph'; index: number }
  | { type: 'table'; index: number; rows: number[][][]; paragraphs: number[]; simple: boolean; cellProperties?: DocxTableCellProperties[][]; columnSizing?: DocxTableColumnSizing; minRowHeightsMm?: (number | null)[] }
  | { type: 'container'; paragraphs: number[]; notice: string }
const docxEdit = z.object({
  format: z.literal('docx'), operation: z.literal('edit'), edits: z.array(z.union([
    z.object({ type: z.literal('replaceRange'), start: docxTextPosition, end: docxTextPosition,
      paragraphs: z.array(z.object({ runs: z.array(z.object({ text: z.string(), style: docxTextStyleSchema.optional() })), style: docxParagraphStyleSchema.optional() })).min(1),
    }),
    z.object({ type: z.literal('textStyle'), index: z.number().int().nonnegative(), from: z.number().int().nonnegative(), to: z.number().int().nonnegative(),
      style: docxTextStyleSchema.refine(style => Object.values(style).some(value => value !== undefined), '请提供文字样式'),
    }).refine(edit => edit.to > edit.from, '请选择文字范围'),
    z.object({ type: z.literal('paragraph'), index: z.number().int().nonnegative(), text: z.string() }),
    z.object({ type: z.literal('addComment'), index: z.number().int().nonnegative(),
      from: z.number().int().nonnegative().optional(), to: z.number().int().nonnegative().optional(),
      text: z.string().trim().min(1), author: z.string().trim().min(1).optional(),
    }).refine(edit => edit.from === undefined && edit.to === undefined ||
      edit.from !== undefined && edit.to !== undefined && edit.from < edit.to, '请同时指定批注文字的起止位置，或省略两者以批注全段。')
      .describe('添加 Word 原生批注。index 为零基段号，from、to 为段内 UTF-16 起止位置，不含末位，均省略则批注全段。'),
    z.object({ type: z.literal('updateComment'), id: z.string().min(1), text: z.string().trim().min(1) })
      .describe('按 inspection.comments 中的 id 修改批注正文，保留原文。'),
    z.object({ type: z.literal('deleteComment'), id: z.string().min(1) })
      .describe('按 inspection.comments 中的 id 删除一条批注，保留原文。'),
    z.object({ type: z.literal('paragraphStyle'), index: z.number().int().nonnegative(), style: docxParagraphStyleSchema.refine(style => Object.keys(style).length > 0, '请提供段落样式') }),
    z.object({ type: z.literal('insertParagraph'), after: z.number().int().min(-1), text: z.string() }),
    z.object({ type: z.literal('deleteParagraph'), index: z.number().int().nonnegative() }),
    z.object({ type: z.literal('tableCell'), table: z.number().int().nonnegative(), row: z.number().int().nonnegative(), column: z.number().int().nonnegative(), text: z.string() }),
    z.object({ type: z.literal('replaceText'), oldText: z.string().min(1), text: z.string() }),
    docxAdvancedEditSchema,
  ])).min(1),
})
// Inspection returns the formula beside its cached value. Accept that shape
// before object parsing strips the formula, and let the workbook recalculate.
const xlsxCellEdit = z.preprocess((edit, ctx) => {
  if (!edit || typeof edit !== 'object' || !('cell' in edit) || !('formula' in edit)) return edit
  if (typeof edit.formula !== 'string' || !edit.formula.trim().replace(/^=/, '').trim()) {
    ctx.addIssue({ code: 'custom', path: ['formula'], message: '请提供非空公式，如 B2-C2。要写入常量，请只传 value。' })
    return z.NEVER
  }
  if ('value' in edit && edit.value && typeof edit.value === 'object') {
    if ('formula' in edit.value && edit.value.formula === edit.formula) return edit
    ctx.addIssue({ code: 'custom', path: ['formula'], message: '公式与 value 对象冲突，请只提供一个 value，如 {formula:"B2-C2"}。' })
    return z.NEVER
  }
  return { ...edit, value: { formula: edit.formula } }
}, z.object({ sheet: z.string(), cell: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]*$/i), value: cellValue }))

const xlsxEdit = z.object({
  format: z.literal('xlsx'), operation: z.literal('edit'),
  edits: z.array(z.union([
    xlsxRuleEditSchema,
    xlsxProductivityEditSchema,
    xlsxRangeTransferEditSchema,
    z.strictObject({
      type: z.literal('chartAdd'), sheet: z.string().min(1),
      range: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]*:[A-Z]{1,3}[1-9][0-9]*$/i).describe('首行为系列名、首列为分类的连续数据区域，最多 200 条、20 个数值系列'),
      kind: z.enum(['column', 'bar', 'line', 'pie', 'donut']), title: z.string().trim().max(255).optional(),
      dataLabels: z.boolean().optional(),
    }),
    xlsxCellEdit,
    ...workbookStructureOperations,
    z.object({ type: z.literal('sheetMove'), sheet: z.string(), index: z.number().int().nonnegative() }),
    z.object({ type: z.literal('columnWidth'), sheet: z.string(), column: z.number().int().min(1).max(16384), width: z.number().finite().min(0).max(255) }),
    z.object({ type: z.literal('rowHeight'), sheet: z.string(), row: z.number().int().min(1).max(1048576),
      height: z.union([z.number().finite().min(0).max(409), z.literal('auto')]).describe('行高（磅）。auto 恢复自动行高，合并单元格可显式设置足够的行高。') }),
    z.object({ type: z.literal('rowHidden'), sheet: z.string(), row: z.number().int().min(1).max(1048576), hidden: z.boolean() }),
    z.object({ type: z.literal('columnHidden'), sheet: z.string(), column: z.number().int().min(1).max(16384), hidden: z.boolean() }),
    z.object({ type: z.enum(['mergeCells', 'unmergeCells']), sheet: z.string(), range: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]*(?::[A-Z]{1,3}[1-9][0-9]*)?$/i) }),
    z.object({ type: z.literal('rangeStyle'), sheet: z.string(), range: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]*(?::[A-Z]{1,3}[1-9][0-9]*)?$/i),
      style: z.object({ bold: z.boolean().optional(), italic: z.boolean().optional(),
        fontFamily: z.string().trim().min(1).max(128).optional(), fontSize: z.number().finite().min(1).max(409).optional(), underline: z.boolean().optional(),
        fontColor: z.string().regex(/^(?:[A-Fa-f0-9]{6}|[A-Fa-f0-9]{8})$/).optional(),
        fillColor: z.string().regex(/^(?:[A-Fa-f0-9]{6}|[A-Fa-f0-9]{8})$/).optional(),
        horizontal: z.enum(['left', 'center', 'right']).optional(), numberFormat: z.string().min(1).max(255).optional(),
        wrapText: z.boolean().optional().describe('长标题和说明可设为 true，按列宽自动换行。已有固定行高时可同时用 rowHeight 将 height 设为 auto。'),
        border: z.object({ preset: z.enum(['all', 'outside', 'none']), color: z.string().regex(/^(?:[A-Fa-f0-9]{6}|[A-Fa-f0-9]{8})$/).optional(), line: z.enum(['thin', 'medium', 'thick', 'dashed', 'dotted']).optional() }).optional(),
      }).refine(style => Object.values(style).some(value => value !== undefined), '请选择单元格格式'),
    }),
    z.object({ type: z.literal('sortRange'), sheet: z.string(), range: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]*(?::[A-Z]{1,3}[1-9][0-9]*)?$/i),
      column: z.number().int().min(1).max(16384), direction: z.enum(['asc', 'desc']), header: z.boolean(),
    }),
    z.object({ type: z.literal('autoFilter'), sheet: z.string(), range: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]*(?::[A-Z]{1,3}[1-9][0-9]*)?$/i).nullable(),
      column: z.number().int().min(1).max(16384).optional(), values: z.array(z.string()).optional(),
    }),
  ])).min(1).refine(edits => edits.length === 1 || !edits.some(edit => 'type' in edit && edit.type === 'rangeTransfer'),
    '区域复制或剪切必须单独提交，请先完成其他修改再重新复制。'),
})
const pptxObjectTarget = z.object({
    slide: z.number().int().nonnegative(),
    shape: z.string().optional().describe('兼容按唯一名称定位；重名时请使用 inspect 返回的 shapeId'),
    shapeId: z.string().min(1).optional().describe('inspect 返回的原件形状标识；提供时优先于名称定位'),
    /** Use the part and version returned by inspection to reject stale slide targets. */
    part: z.string().min(1).optional().describe('可省略，宿主沿用已观察的幻灯片部件'),
    partVersion: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('可省略，宿主沿用已观察的部件版本'),
})
const pptxCell = z.strictObject({ row: z.number().int().nonnegative(), column: z.number().int().nonnegative(), text: z.string() })
const pptxTextStyle = z.object({
  bold: z.boolean().optional(), italic: z.boolean().optional(), underline: z.boolean().optional(),
  fontSize: z.number().finite().positive().optional().describe('字号，单位为磅'),
  fontFamily: z.string().trim().min(1).optional(), color: z.string().regex(/^[a-fA-F0-9]{6}$/).optional(),
}).refine(style => Object.values(style).some(value => value !== undefined), '请提供至少一个文字样式属性')
// The agent may leave package details to the host. The writer still requires
// the original part/version pairs, and both paths use identical edit fields.
function pptxEditSchemas<P extends z.ZodString | z.ZodOptional<z.ZodString>, V extends z.ZodString | z.ZodOptional<z.ZodString>>(part: P, partVersion: V) {
  const pptxModernTarget = pptxObjectTarget.required({ shapeId: true }).extend({ part, partVersion })
  const pptxObjectEdit = z.union([
    // The original text request remains wire compatible. All new operations use the same owner.
    pptxObjectTarget.extend({ type: z.literal('text').optional(), text: z.string(), paragraph: z.number().int().nonnegative().optional() }),
    pptxModernTarget.extend({ type: z.literal('runText'), paragraph: z.number().int().nonnegative(), run: z.number().int().nonnegative(), text: z.string() }),
    pptxModernTarget.extend({ type: z.literal('replacePhrase'), from: z.string().min(1), to: z.string(),
      paragraph: z.number().int().nonnegative().optional() }).describe('只替换目标内唯一的原文，可跨文字 run，保持换行结构和其他格式。'),
    pptxModernTarget.extend({
      type: z.literal('transform'),
      x: z.number().finite().optional().describe('对象父坐标中的横向位置，单位磅；沿用inspect的frame单位'), y: z.number().finite().optional().describe('对象父坐标中的纵向位置，单位磅'),
      width: z.number().finite().positive().optional().describe('宽度，单位磅'), height: z.number().finite().positive().optional().describe('高度，单位磅'),
      rotation: z.number().finite().optional().describe('旋转角，单位度'),
    }).refine(edit => ['x', 'y', 'width', 'height', 'rotation'].some(key => edit[key as keyof typeof edit] !== undefined), '请提供至少一个几何属性'),
    pptxModernTarget.extend({ type: z.literal('textStyle'), paragraph: z.number().int().nonnegative().optional(), run: z.number().int().nonnegative().optional(), style: pptxTextStyle }),
    pptxModernTarget.extend({
      type: z.literal('shapeStyle'), fill: z.string().regex(/^[a-fA-F0-9]{6}$/).nullable().optional(),
      stroke: z.string().regex(/^[a-fA-F0-9]{6}$/).nullable().optional(), strokeWidth: z.number().finite().nonnegative().optional(),
    }).refine(edit => edit.fill !== undefined || edit.stroke !== undefined || edit.strokeWidth !== undefined, '请提供至少一个形状样式属性'),
    pptxModernTarget.extend({ type: z.literal('layer'), position: z.enum(['front', 'back', 'forward', 'backward']) }),
    pptxModernTarget.extend({
      type: z.literal('replaceImage'),
      image: z.object({ contentType: z.enum(['image/png', 'image/jpeg', 'image/gif']), base64: z.string().min(1) }),
    }),
    pptxModernTarget.extend({
      type: z.literal('imageCrop'),
      left: z.number().finite(), top: z.number().finite(), right: z.number().finite(), bottom: z.number().finite(),
    }).refine(edit => edit.left + edit.right < 100 && edit.top + edit.bottom < 100, '裁切后须保留可见图片区域'),
    pptxModernTarget.extend({ type: z.literal('tableCell'), ...pptxCell.shape }),
  ]).refine(edit => edit.shapeId !== undefined || edit.shape !== undefined, 'PPT 对象目标需要 shapeId 或 shape')
  const pptxAdvancedEdit = z.union([
    pptxObjectTarget.omit({ shape: true, shapeId: true }).extend({ part, partVersion,
      type: z.literal('notes'), notesPart: part.describe('宿主沿用本页的备注部件'), notesVersion: partVersion.describe('宿主沿用已读取的备注版本'),
      text: z.string().describe('本页完整演讲者备注，换行分段。仅修改已有备注正文，可与图表修改一起提交。'),
    }),
    pptxModernTarget.extend({
      type: z.literal('chartValue'), chartPart: part, chartVersion: partVersion,
      axis: z.enum(['x','y']).optional().describe('XY 散点图按 xValues 或 yValues 指定轴。普通系列省略。'),
      series: z.number().int().nonnegative().describe('inspect 返回的系列 index'),
      point: z.number().int().nonnegative().describe('inspect 返回的数值点 index'), value: z.number().finite(),
    }),
    pptxObjectTarget.omit({ shape: true, shapeId: true }).extend({ part, partVersion,
      type: z.literal('animationTiming'), timingId: z.string().min(1),
      durationMs: z.number().int().nonnegative().max(86400000).describe('已有动画行为的持续毫秒数；不改变触发和对象关系'),
    }),
  ])
  return { pptxObjectEdit, pptxAdvancedEdit }
}
const { part, partVersion } = pptxObjectTarget.shape
const { pptxObjectEdit, pptxAdvancedEdit } = pptxEditSchemas(part.unwrap(), partVersion.unwrap())
const agentPptx = pptxEditSchemas(part, partVersion)
// A named cell or note is a single edit. Do not discard a second action,
// or let nested fields replace the observed slide and shape.
const namedPptxEdit = z.union([
  pptxObjectTarget.required({ shapeId: true }).extend({ tableCell: pptxCell }).strict(),
  pptxObjectTarget.omit({ shape: true, shapeId: true }).extend({ notes: z.string(), notesPart: part, notesVersion: partVersion }).strict(),
])
const agentPptxEdit = z.preprocess((edit, ctx) => {
  if (!edit || typeof edit !== 'object' || !('tableCell' in edit || 'notes' in edit)) return edit
  const named = namedPptxEdit.safeParse(edit)
  if (!named.success) {
    ctx.addIssue({ code: 'custom', message: '请分项提交表格单元格 {slide,shapeId,type:"tableCell",row,column,text} 和备注 {slide,type:"notes",text}。' })
    return z.NEVER
  }
  if ('tableCell' in named.data) {
    const { tableCell, ...target } = named.data
    return { ...target, type: 'tableCell', ...tableCell }
  }
  const { notes, ...target } = named.data
  return { ...target, type: 'notes', text: notes }
}, z.union([
  pptxObjectTarget.required({ shapeId: true }).extend({ type: z.literal('replaceImage'), source: officeImageSource }).strict(),
  agentPptx.pptxObjectEdit, agentPptx.pptxAdvancedEdit,
]))
const chartRefresh = pptxObjectTarget.required({ shapeId: true, part: true, partVersion: true }).extend({
  type: z.literal('chartRefresh'), chartPart: part.unwrap(), chartVersion: partVersion.unwrap(),
})
export type PptxObjectEdit = z.infer<typeof pptxObjectEdit> | Extract<PptxAdvancedEdit, { type: 'chartValue' }> | z.infer<typeof chartRefresh>
export type PptxTextStyle = z.infer<typeof pptxTextStyle>
export interface OfficeHistoryEntry { id: string; actor: 'human' | 'ai'; label: string; at: string }
export type WorksheetShift = Omit<import('./xlsxReferenceSyntax').XlsxAxisChange, 'sheet'> & { id: string }
export interface OfficeHistorySnapshot {
  undoDepth: number; redoDepth: number; entries: OfficeHistoryEntry[]; notice?: string
  /** Only sheets with structural edits along the current undo branch. */
  sheetOrigins?: { name: string; original: string; addedBy?: string; shifts?: WorksheetShift[] }[]
  sheetHistoryBreak?: string
  sheetExternalBase?: string
  /** Includes redo steps, for older local links with no known starting revision. */
  sheetShifts?: { sheet: string; index: number; type: 'insertRows' | 'deleteRows' | 'insertColumns' | 'deleteColumns' }[]
}
export type PptxAdvancedEdit = z.infer<typeof pptxAdvancedEdit>
const pptxEdit = z.object({
  chartText,
  format: z.literal('pptx'), operation: z.literal('edit'), edits: z.array(z.union([pptxObjectEdit, pptxAdvancedEdit, chartRefresh])).min(1),
})

/** Semantic tool content does not repeat the mechanical create/edit operation. */
export const officeCreateContentSchema = z.discriminatedUnion('format', [docxCreate.omit({ operation: true }), xlsxCreate.omit({ operation: true }), pptxToolCreate])
export const officeEditContentSchema = z.discriminatedUnion('format', [docxEdit.omit({ operation: true }), xlsxEdit.omit({ operation: true }), pptxEdit.omit({ operation: true })])
export const officeAgentEditContentSchema = z.discriminatedUnion('format', [
  docxEdit.omit({ operation: true }).extend({ edits: z.array(z.union([docxImageSourceEditSchema, docxEdit.shape.edits.element])).min(1) }),
  xlsxEdit.omit({ operation: true }),
  pptxEdit.omit({ operation: true }).extend({ edits: z.array(agentPptxEdit).min(1) }),
])
export type OfficeAgentEditContent = z.infer<typeof officeAgentEditContentSchema>
export type OfficeCreateContent = z.infer<typeof officeCreateContentSchema>
export type OfficeEditContent = z.infer<typeof officeEditContentSchema>

/** Indices are zero based. inspectOfficeContent supplies paragraph and shape targets. */
export const officeContentRequestSchema = z.union([docxCreate, docxEdit, xlsxCreate, xlsxEdit, pptxCreate, pptxEdit])
export type OfficeContentRequest = z.infer<typeof officeContentRequestSchema>
export type OfficeRequest<F extends OfficeFormat, O extends 'create' | 'edit'> = Extract<OfficeContentRequest, { format: F; operation: O }>
export type OfficeCellValue = z.infer<typeof cellValue>
export interface OfficeDiagnostic { code: string; message: string; location?: string }
export interface OfficeCalculation {
  engine: 'univer'; status: 'complete' | 'partial';
  values: Array<{ sheet: string; cell: string; value: string | number | boolean; error?: boolean }>
}
export interface XlsxMovements {
  /** Ordered movement for XLSX edits. An empty array means a known, unchanged structure. */
  workbookMoves: import('./workbookStructure').WorkbookStructureEdit[]
  /** Local sorts can invalidate a draft selection without relocating published references. */
  partialSorts?: import('./workbookStructure').RowPermutation[]
}
export interface OfficeContentResult extends Partial<XlsxMovements> {
  format: OfficeFormat; bytes: Uint8Array; changedParts: string[]; diagnostics: OfficeDiagnostic[]; calculation?: OfficeCalculation
  xlsxProductivity?: OfficeRequest<'xlsx', 'edit'>['edits']
}
/** Coordinates are points in the object's parent space; 72 points equal one inch. */
export interface PptxObjectFrame { x: number; y: number; width: number; height: number; rotation: number }
export interface PptxChartInspection {
  part: string; partVersion: string; embeddedWorkbook?: string
  linkedTextCount?: number
  series: Array<{
    index: number; name: string; values: PptxChartPoint[]; categories?: string[]; xValues?: PptxChartPoint[]; yValues?: PptxChartPoint[]
    /** Retain the cache span when it includes slots without an explicit number. */
    pointCount?: number; xPointCount?: number; yPointCount?: number
  }>
}
interface PptxChartPoint { index: number; value: number }
export interface PptxAnimationInspection { id: string; duration: string; kind: string; shapeIds: string[]; editable: boolean }
export interface PptxObjectInspection {
  shapeId: string; name: string; kind: 'shape' | 'picture' | 'table' | 'group' | 'unsupported'
  text: string; paragraphs: string[]; groupPath: string[]
  frame?: PptxObjectFrame
  textStyle?: Partial<PptxTextStyle>
  runs: Array<Array<{ text: string; style: Partial<PptxTextStyle> }>>
  fill?: string | null; stroke?: string | null
  crop?: { left: number; top: number; right: number; bottom: number }
  cells?: string[][]
  chart?: PptxChartInspection
  autoFields?: Array<{ paragraph: number; field: number; id: string; type: string; text: string; xml: string; path: Array<{ name: string; index: number }> }>
  editable: Array<'text' | 'runText' | 'replacePhrase' | 'transform' | 'textStyle' | 'shapeStyle' | 'layer' | 'replaceImage' | 'imageCrop' | 'tableCell'>
}
/** Word equations occupy an inline slot but do not contribute to w:t edit offsets. */
export type DocxEquation = { offset: number; order: number; latex?: string; accessibleText: string }
export interface DocxComment {
  id: string; author: string; text: string; date?: string
  index?: number; from?: number; to?: number; endIndex?: number
}
export type OfficeContentInspection =
  | { format: 'docx'; workspaceFields?: OfficeField[]; comments?: DocxComment[]; paragraphs: Array<{ index: number; paraId?: string; text: string; style?: DocxParagraphStyle; readonly numbering?: DocxListNumbering; runs?: Array<{ text: string; style: DocxTextStyle; hyperlink?: string }>; images?: DocxInlineImage[]; equations?: DocxEquation[]; editable?: boolean; structureEditable?: boolean; structureEditableAfterUnlink?: boolean; paginationSafe?: boolean; notice?: string }>; tables: string[][][]; body?: DocxBodyBlock[]; sections?: DocxSectionSettings[]; outline?: Array<{ index: number; level: number }> }
  | { format: 'xlsx'; diagnostics?: OfficeDiagnostic[]; sheets: Array<{ name: string; part?: string; sheetId?: string; state?: 'hidden' | 'veryHidden'; mergedRanges?: string[];
      columnWidths?: Array<{ min: number; max: number; width: number }>; rowHeights?: Array<{ row: number; height: number }>;
      hiddenRows?: number[]; hiddenColumns?: Array<{ min: number; max: number }>;
      autoFilter?: { range: string; columns: Array<{ column: number; values: string[] }> };
      dataValidations?: XlsxValidationInspection[]; conditionalFormats?: XlsxConditionalInspection[];
      charts?: XlsxChartInspection[];
      cells: Array<{ cell: string; value: string | number | boolean | null; formula?: string; numberFormat?: string; numberFormatId?: number; dateSystem?: 1900 | 1904; display?: string; skipTextReplace?: true;
        validation?: XlsxCellValidationFeedback; conditionalStyle?: { color?: string; background?: string };
        style?: { bold?: boolean; italic?: boolean; color?: string; background?: string; horizontal?: 'left' | 'center' | 'right'; wrapText?: boolean;
          fontFamily?: string; fontSize?: number; underline?: boolean; border?: Partial<Record<'left' | 'right' | 'top' | 'bottom', { style: string; color?: string }>> } }> }> }
  | { format: 'pptx'; workspaceFields?: OfficeField[]; width: number; height: number; missingSlides?: number[]; slides: Array<{ index: number; sourceIndex?: number; slideId?: string; part: string; partVersion: string;
      notes?: string; notesPart?: string; notesVersion?: string; shapes: PptxObjectInspection[]; animations?: PptxAnimationInspection[] }> }
