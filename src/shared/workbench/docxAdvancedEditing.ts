import { z } from 'zod'

const index = z.number().int().nonnegative()
const imagePlacement = {
  type: z.literal('insertImage'), after: z.number().int().min(-1),
  name: z.string().min(1).max(200), width: z.number().min(1).max(558.8), height: z.number().min(1).max(558.8),
  alt: z.string().max(1000).optional(),
}
export const officeImageSource = z.string().min(1).describe('本任务已授权的图片 source 或 resource，原样引用；不要填文件路径或图片字节。')
export const docxImageSourceEditSchema = z.strictObject({ ...imagePlacement, source: officeImageSource })
  .partial({ name: true, width: true, height: true })
  .describe('插入 PNG / JPEG，宽高单位毫米。省略尺寸时按图片比例适配，给出单边时自动计算另一边。')

/** Same default physical size for dropped images and images inserted by reference. */
export function wordImageSize(pixels: { width: number; height: number }, width?: number, height?: number) {
  const factor = width !== undefined ? width / pixels.width : height !== undefined ? height / pixels.height
    : Math.min(25.4 / 96, 160 / Math.max(pixels.width, pixels.height))
  const scaled = (value: number) => Math.max(1, Math.round(value * factor * 100) / 100)
  return { width: width ?? scaled(pixels.width), height: height ?? scaled(pixels.height) }
}
const color = z.string().regex(/^[0-9a-fA-F]{6}$/)
const tableCellBorder = z.strictObject({
  style: z.enum(['single', 'none', 'dashed']), color, width: z.number().min(0.25).max(12).describe('线宽（磅）'),
})
const borderSide = z.enum(['top', 'left', 'bottom', 'right'])
const verticalAlign = z.enum(['top', 'center', 'bottom'])
const heightRule = z.enum(['atLeast', 'exact'])
const tableCellStyle = z.strictObject({
  type: z.literal('tableCellStyle'), table: index, row: index, column: index,
  rowCount: z.number().int().min(1).max(50).optional(), columnCount: z.number().int().min(1).max(20).optional(),
  fill: color.nullable().optional(), verticalAlign: verticalAlign.optional(),
  height: z.number().min(1).max(558.8).optional().describe('行高（毫米），对所选范围内每一整行生效'),
  heightRule: heightRule.optional().describe('配合 height 使用。默认 atLeast 为最小行高，exact 固定行高，内容过长可能被裁切'),
  border: tableCellBorder.extend({ side: borderSide.optional().describe('只改每个选中单元格的指定边，省略时改四边') }).optional(),
}).refine(edit => edit.heightRule === undefined || edit.height !== undefined, '请同时指定行高（毫米）')
  .refine(edit => edit.fill !== undefined || edit.border || edit.height !== undefined || edit.verticalAlign, '请提供单元格样式')
const storyText = z.string().max(3000).refine(value => !/[\u0000-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value), '页眉页脚文字须为单段有效文字')
export const docxAdvancedEditSchema = z.union([
  z.object({ type: z.literal('insertBreak'), index, offset: index, kind: z.enum(['page', 'nextPage', 'continuous']) }),
  z.object({ type: z.literal('sectionStory'), section: index, kind: z.enum(['header', 'footer']), variant: z.enum(['default', 'first', 'even']), text: storyText.optional(), pageNumber: z.boolean().optional() }).refine(edit => edit.text !== undefined || edit.pageNumber !== undefined, '请提供文字或页码设置'),
  z.object({ type: z.literal('sectionColumns'), section: index, count: z.number().int().min(1).max(3), space: z.number().min(0).max(50).optional(), separator: z.boolean().optional() }),
  z.object({ ...imagePlacement, mime: z.enum(['image/png', 'image/jpeg']), base64: z.string().min(4).max(7 * 1024 * 1024).regex(/^[A-Za-z0-9+/]*={0,2}$/) }),
  z.object({ type: z.literal('imageSize'), image: index.describe('沿用inspect回执images[].index，正文全局零基图片序号，不是段落序号'),
    width: imagePlacement.width.optional(), height: imagePlacement.height.optional(), alt: imagePlacement.alt })
    .refine(edit => edit.alt !== undefined || edit.width !== undefined || edit.height !== undefined, '请提供尺寸或替代文字')
    .describe('调整行内图片尺寸（毫米）或替代文字。省略属性保持不变。'),
  z.object({ type: z.literal('moveImage'), image: index, direction: z.enum(['up', 'down']) }),
  z.object({ type: z.literal('hyperlink'), index, from: index, to: index, url: z.string().max(2048).regex(/^(?:(?:https?:\/\/|mailto:)[^\s]+|#[^\s#]+)$/i).nullable() }).refine(edit => edit.to > edit.from, '请选择链接文字范围'),
  z.object({ type: z.literal('insertTable'), after: z.number().int().min(-1), rows: z.number().int().min(1).max(50), columns: z.number().int().min(1).max(20) }),
  z.object({ type: z.literal('tableRowHeight'), table: index, row: index,
    minHeightMm: z.number().min(0).max(558.8).describe('本行内容区最小高度（毫米），0 恢复自动行高。印刷高度另加上下内边距。'),
  }),
  z.object({ type: z.literal('tableColumnWidths'), table: index, widths: z.array(z.number().finite().min(5).max(558.8)).min(1).max(20), fixed: z.boolean().optional() }).refine(edit => edit.widths.reduce((total, width) => total + width, 0) <= 558.8, '表格总宽不能超过 558.8 毫米'),
  z.object({ type: z.literal('tableStructure'), table: index, action: z.enum(['insertRow', 'deleteRow', 'insertColumn', 'deleteColumn', 'mergeCells', 'splitCell']), row: index, column: index, rowCount: z.number().int().min(1).max(50).optional(), columnCount: z.number().int().min(1).max(20).optional() }),
  tableCellStyle,
  z.object({ type: z.literal('pageSetup'), section: index, width: z.number().min(50).max(558.8).optional(), height: z.number().min(50).max(558.8).optional(), orientation: z.enum(['portrait', 'landscape']).optional(), margins: z.object({ top: z.number().min(0).max(200).optional(), bottom: z.number().min(0).max(200).optional(), left: z.number().min(0).max(200).optional(), right: z.number().min(0).max(200).optional() }).optional() }),
])
export type DocxAdvancedEdit = z.infer<typeof docxAdvancedEditSchema>
export type DocxTableCellProperties = {
  colspan: number; rowspan: number; skip?: boolean; fill?: string
  height?: number; heightRule?: z.infer<typeof heightRule>; verticalAlign?: z.infer<typeof verticalAlign>
  border?: z.infer<typeof tableCellBorder>
  borders?: Partial<Record<z.infer<typeof borderSide>, z.infer<typeof tableCellBorder>>>
}
/** Millimeters from the existing tblGrid; conversion requires an explicit user action. */
export type DocxTableColumnSizing = { widths: number[]; editable: boolean; convertible?: boolean; message?: string }
export type DocxSectionStory = { kind: 'header' | 'footer'; variant: 'default' | 'first' | 'even'; text: string; pageNumber: boolean; present: boolean; inherited: boolean; editable: boolean; active: boolean; message?: string }
export type DocxSectionColumns = { count: number; space: number; separator: boolean; editable: boolean; message?: string }
export type DocxSectionSettings = { index: number; width: number; height: number; orientation: 'portrait' | 'landscape'; margins: { top: number; bottom: number; left: number; right: number }; columns?: DocxSectionColumns; stories?: DocxSectionStory[]; startParagraph?: number; endParagraph?: number; startType?: string }
export type DocxInlineImage = { index: number; name: string; part?: string; alt?: string; width: number; height: number; offset: number; order?: number; dataUrl: string }
