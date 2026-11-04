import { z } from 'zod'

const index = z.number().int().nonnegative()
const color = z.string().regex(/^[0-9a-fA-F]{6}$/)
const storyText = z.string().max(3000).refine(value => !/[\u0000-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value), '页眉页脚文字须为单段有效文字')
export const docxAdvancedEditSchema = z.union([
  z.object({ type: z.literal('insertBreak'), index, offset: index, kind: z.enum(['page', 'nextPage', 'continuous']) }),
  z.object({ type: z.literal('sectionStory'), section: index, kind: z.enum(['header', 'footer']), variant: z.enum(['default', 'first', 'even']), text: storyText.optional(), pageNumber: z.boolean().optional() }).refine(edit => edit.text !== undefined || edit.pageNumber !== undefined, '请提供文字或页码设置'),
  z.object({ type: z.literal('sectionColumns'), section: index, count: z.number().int().min(1).max(3), space: z.number().min(0).max(50).optional(), separator: z.boolean().optional() }),
  z.object({ type: z.literal('insertImage'), after: z.number().int().min(-1), name: z.string().min(1).max(200), mime: z.enum(['image/png', 'image/jpeg']), base64: z.string().min(4).max(7 * 1024 * 1024).regex(/^[A-Za-z0-9+/]*={0,2}$/), width: z.number().min(1).max(558.8), height: z.number().min(1).max(558.8), alt: z.string().max(1000).optional() }),
  z.object({ type: z.literal('imageSize'), image: index.describe('沿用inspect回执images[].index，正文全局零基图片序号，不是段落序号'), width: z.number().min(1).max(558.8).describe('毫米；只改替代文字时沿用当前width'), height: z.number().min(1).max(558.8).describe('毫米；只改替代文字时沿用当前height'), alt: z.string().max(1000).optional().describe('图片替代文字；省略时保留现值') }).describe('调整行内图片尺寸或替代文字；不会修改所在段落文字'),
  z.object({ type: z.literal('moveImage'), image: index, direction: z.enum(['up', 'down']) }),
  z.object({ type: z.literal('hyperlink'), index, from: index, to: index, url: z.string().max(2048).regex(/^(?:https?:\/\/|mailto:)[^\s]+$/i).nullable() }).refine(edit => edit.to > edit.from, '请选择链接文字范围'),
  z.object({ type: z.literal('insertTable'), after: z.number().int().min(-1), rows: z.number().int().min(1).max(50), columns: z.number().int().min(1).max(20) }),
  z.object({ type: z.literal('tableColumnWidths'), table: index, widths: z.array(z.number().finite().min(5).max(558.8)).min(1).max(20), fixed: z.boolean().optional() }).refine(edit => edit.widths.reduce((total, width) => total + width, 0) <= 558.8, '表格总宽不能超过 558.8 毫米'),
  z.object({ type: z.literal('tableStructure'), table: index, action: z.enum(['insertRow', 'deleteRow', 'insertColumn', 'deleteColumn', 'mergeCells', 'splitCell']), row: index, column: index, rowCount: z.number().int().min(1).max(50).optional(), columnCount: z.number().int().min(1).max(20).optional() }),
  z.object({ type: z.literal('tableCellStyle'), table: index, row: index, column: index, rowCount: z.number().int().min(1).max(50).optional(), columnCount: z.number().int().min(1).max(20).optional(), fill: color.nullable().optional(), border: z.object({ style: z.enum(['single', 'none']), color, width: z.number().min(0.25).max(12) }).optional() }).refine(edit => edit.fill !== undefined || edit.border !== undefined, '请提供单元格样式'),
  z.object({ type: z.literal('pageSetup'), section: index, width: z.number().min(50).max(558.8).optional(), height: z.number().min(50).max(558.8).optional(), orientation: z.enum(['portrait', 'landscape']).optional(), margins: z.object({ top: z.number().min(0).max(200).optional(), bottom: z.number().min(0).max(200).optional(), left: z.number().min(0).max(200).optional(), right: z.number().min(0).max(200).optional() }).optional() }),
])
export type DocxAdvancedEdit = z.infer<typeof docxAdvancedEditSchema>
export type DocxTableCellProperties = { colspan: number; rowspan: number; skip?: boolean; fill?: string; border?: { style: 'single' | 'none'; color: string; width: number } }
/** Millimeters from the existing tblGrid; conversion requires an explicit user action. */
export type DocxTableColumnSizing = { widths: number[]; editable: boolean; convertible?: boolean; message?: string }
export type DocxSectionStory = { kind: 'header' | 'footer'; variant: 'default' | 'first' | 'even'; text: string; pageNumber: boolean; present: boolean; inherited: boolean; editable: boolean; active: boolean; message?: string }
export type DocxSectionColumns = { count: number; space: number; separator: boolean; editable: boolean; message?: string }
export type DocxSectionSettings = { index: number; width: number; height: number; orientation: 'portrait' | 'landscape'; margins: { top: number; bottom: number; left: number; right: number }; columns?: DocxSectionColumns; stories?: DocxSectionStory[]; startParagraph?: number; endParagraph?: number; startType?: string }
export type DocxInlineImage = { index: number; name: string; part?: string; alt?: string; width: number; height: number; offset: number; dataUrl: string }
