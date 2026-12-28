import { z } from 'zod'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { studioTargetFileSchema } from '../../../shared/workbench/studioPlan'

export const tableMethod = 'builtin.table@1'
export const documentMethod = 'builtin.document@1'
const tableDescription = '仅在用户要求用当前数据表新建以下文件时直接调用。系统自动读全表及未保存的修改，按原话完成分析和制作，无需先 file.read。Word 摘要、可编辑原表与打印排版用 builtin.document@1。Excel 原表导入、公式、冻结和筛选用 builtin.table@1。'
export const tableWorkflowHint = tableDescription + '每个文件提交一项 goals，kind 选 xlsx 或 docx，use 填对应方法。两种文件可各做一件。'
const quickTable = z.strictObject({ method: z.enum([tableMethod, documentMethod]), targetFile: studioTargetFileSchema.optional(),
  companionFile: studioTargetFileSchema.optional().describe('同时要求 Excel 和 Word 时填另一种文件名。'),
  shared: z.string().trim().optional().describe('仅补充本轮未写出的前文要求。') })

// Avoid publishing the full composition schema just to select one method.
export function tableTool(history: boolean): ModelToolDefinition {
  const schema = history ? quickTable : quickTable.omit({ shared: true })
  return { name: 'workflow', description: tableDescription,
    inputSchema: z.toJSONSchema(schema) as ModelToolDefinition['inputSchema'] }
}
export const tableWithPlan = quickTable.extend({ plan: z.record(z.string(), z.unknown()).optional() })
// Only surfaces with an explicit publication range may offer an HTML companion.
export const tableWithPage = tableWithPlan.extend({
  companionFile: studioTargetFileSchema.optional().describe('另一份 Word 或 Excel 的文件名。同源网页填 .html 文件名并用 embed 指定网页发布范围。'),
})

export const recordOfficeInstructions = tableDescription + 'Word 作者会自行读取全表并按原话合并统计、核算和排版，只需文件名。双件加 companionFile。Word 要用 Excel 计算结果时在同一次调用交公式 plan，软件先存表再交实算值给 Word。两件独立时省略 plan。Excel 自动导入原列和类型、设置表头筛选与列宽。单做 Excel 或联动时按表头交 plan，如 {"表名":{"add":{"新列":"=B2*C2"},"format":{"原列名":"0.00","新列":"0.00"}}}。第2行英文公式依次加列填至末行，四舍五入用 ROUND。跨行汇总按实际首末行用 $ 锁定范围，避免整列引用。format 要覆盖所有要求的原列和新增列。无需计算和格式填 {}。'
