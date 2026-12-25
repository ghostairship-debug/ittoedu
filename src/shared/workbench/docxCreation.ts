import { z } from 'zod'
import { docxParagraphStyleSchema } from './docxFormatting'

const paragraphStyle = docxParagraphStyleSchema.pick({
  fontSize: true, bold: true, italic: true, color: true, alignment: true, spaceAfter: true, lineSpacing: true,
})
const textRun = paragraphStyle.pick({ fontSize: true, bold: true, italic: true }).extend({ text: z.string(), color: z.string().optional() })
const paragraph = paragraphStyle.extend({
  type: z.literal('paragraph'), text: z.string().optional(), runs: z.array(textRun).optional(),
  heading: z.enum(['title', 'heading1', 'heading2', 'heading3']).optional(),
  pageBreakBefore: z.boolean().optional(),
  writingLines: z.number().int().min(0).max(50).optional().describe('在本段下方留几行手写横线。每行至少 14 毫米，生成可编辑的单列表格，无需另打下划线。'),
})
// Accept native style names and numbered heading blocks at the creation boundary.
const paragraphInput = z.preprocess(raw => {
  if (!raw || typeof raw !== 'object' || !('type' in raw)) return raw
  if (raw.type === 'heading' && 'level' in raw && typeof raw.level === 'number')
    return { ...raw, type: 'paragraph', heading: 'heading' + raw.level }
  if (raw.type === 'paragraph' && !('heading' in raw) && 'style' in raw && typeof raw.style === 'string') {
    const heading = paragraph.shape.heading.safeParse(raw.style.toLowerCase())
    if (heading.success) return { ...raw, heading: heading.data }
  }
  return raw
}, paragraph)
const cell = paragraphStyle.extend({ text: z.string(), fill: z.string().regex(/^[0-9A-Fa-f]{6}$/).optional() })
const table = z.object({
  type: z.literal('table'),
  rows: z.array(z.array(z.union([z.string(), cell]))).min(1),
  columnWeights: z.array(z.number().positive()).optional().describe('各列宽度比例，按正文宽度分配。如 [1,1] 两栏等宽。'),
  paddingMm: z.number().nonnegative().optional().describe('单元格每边内边距，打印排版默认 2 毫米。'),
  minRowHeightsMm: z.array(z.number().nonnegative()).optional().describe('各行内容区最小高度（毫米），0 随文字撑高。印刷高度另加上下内边距。'),
  borders: z.enum(['grid', 'columns', 'rows', 'none']).optional().describe('网格、仅列间虚线、仅行间虚线或无框。'),
})
const flow = z.object({
  type: z.literal('flow'),
  steps: z.array(z.union([z.string(), z.object({
    text: z.string(),
    branch: z.object({ text: z.string(), label: z.string().optional() }).optional(),
  })])).min(2).describe('按顺序写步骤或地点。某一步有旁支时，用 {text, branch:{text,label}} 写出分支终点和连线标注。'),
  labels: z.array(z.string()).optional().describe('按顺序标在相邻两步之间，例如距离或用时。空串表示只画箭头。'),
  loop: z.boolean().optional().describe('从末步回到首步。首步只写一次，回程标注放在 labels 最后一项。'),
  bidirectional: z.boolean().optional().describe('所有连线（含旁支）双向通行。默认沿步骤顺序单向。'),
}).refine(flow => (flow.labels?.length ?? 0) <= flow.steps.length - (flow.loop ? 0 : 1),
  { path: ['labels'], message: '标注多于连线。每两步之间放一项，闭环的回程标注需同时设 loop:true。' })
  .describe('用原生可编辑表格画短流程、时间线或路线。软件负责节点、箭头和标注对齐，无需空格拼图。')

export const docxCreate = z.object({
  format: z.literal('docx'), operation: z.literal('create'), title: z.string().optional(),
  page: paragraphStyle.pick({ fontSize: true, lineSpacing: true }).extend({
    orientation: z.enum(['portrait', 'landscape']).optional(),
    marginMm: z.number().min(0).lt(105).optional(),
    fitOnePage: z.boolean().optional().describe('单页工作单按纸面余高分配作答空间。含空单元格的记录行省略 minRowHeightsMm 即可，也支持 writingLines 和独占一段的下划线。保留指定行高下限，放不下时仍自然分页。'),
  }).optional().describe('A4 打印排版。{} 为纵向、四边各 12 毫米、正文 11 磅单倍行距、黑色标题、表格等宽列。'),
  blocks: z.array(z.union([paragraphInput, table, flow])).min(1),
})
