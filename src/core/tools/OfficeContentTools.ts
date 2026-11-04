import { z } from 'zod'
import { officeCreateContentSchema, officeEditContentSchema } from '../../shared/workbench/officeFiles'
import { officeObjectEditSchema, officeObjectSourceTargetSchema } from '../../shared/workbench/officeObjectEdit'
import { officeCandidateContentSchema } from '../../shared/workbench/officeCandidate'
import type { ModelJsonObject } from '../../shared/workbench/modelProvider'

const path = z.string().min(1).max(32767)
export const officeContentSchemas = {
  'office.inspect': z.object({ path, object: officeObjectSourceTargetSchema
    .optional().describe('底层修改前读取指定对象的原生内容。页、段落和表格索引从 0 开始。') }).strict(),
  'office.create': z.object({ path: path.optional(), name: z.string().min(1).max(200), content: officeCreateContentSchema }).strict(),
  'office.edit': z.object({ path, expectedVersion: z.string().min(1).max(256).optional(),
    onlySelection: z.boolean().optional().describe('Office 临时编辑卡中，用户明确要求只改选区时设为 true。'), content: officeEditContentSchema }).strict(),
  'office.deepEdit': z.object({ path, expectedVersion: z.string().min(1).max(256).optional(),
    onlySelection: z.boolean().optional().describe('用户明确要求只改选区时设为 true。'), content: officeObjectEditSchema }).strict(),
  'office.acceptCandidate': z.object({ path, expectedVersion: z.string().min(1).max(256),
    source: z.string().min(1).describe('原样采用本任务 compute/local/delegate 返回的 ready 成果 source；不能提供磁盘路径或自行拼接身份。'),
    onlySelection: z.boolean().optional().describe('用户明确要求只改选区时设为 true。'),
    content: officeCandidateContentSchema }).strict(),
} as const
export type OfficeContentToolName = keyof typeof officeContentSchemas
export const isOfficeContentTool = (name: string): name is OfficeContentToolName => Object.hasOwn(officeContentSchemas, name)
const cardMutationSchemas = new Map<string, ModelJsonObject>()

/** A bound card can edit one existing file. Omit other formats' parameter
 * branches without changing tool availability, authorizations or execution schemas. */
export function officeCardMutationSchema(name: string, format?: string): ModelJsonObject | undefined {
  if ((name !== 'office.edit' && name !== 'office.deepEdit') || !['docx', 'xlsx', 'pptx'].includes(format ?? '')) return
  const key = `${name}:${format}`
  let schema = cardMutationSchemas.get(key)
  if (!schema) {
    const content = name === 'office.edit'
      ? officeEditContentSchema.options.find(branch => branch.shape.format.safeParse(format).success)!
      : z.union(officeObjectEditSchema.options.filter(branch => branch.shape.format.safeParse(format).success)
        .map(branch => branch.extend({ format: z.literal(format!) })))
    schema = { ...(z.toJSONSchema(officeContentSchemas[name].extend({ content })) as ModelJsonObject), type: 'object' }
    cardMutationSchemas.set(key, schema)
  }
  return structuredClone(schema)
}
export const officeContentTools = (Object.keys(officeContentSchemas) as OfficeContentToolName[]).map(name => ({
  name,
  description: ({
    'office.inspect': '读取当前 DOCX、XLSX 或 PPTX 的共同草稿、表格、工作表、幻灯片对象、图表和动画。仅传path读取内容；列部件用object:{format:"xlsx",packageParts:true}，读取单个部件用object:{format:"xlsx",packagePart:"xl/workbook.xml"}，format须与文件一致。packageParts/packagePart放在object内。按返回的binding.fileVersion、部件版本及对象身份修改；Office修改后的回读继续使用本工具。',
    'office.create': '用内容新建并保存 Word、Excel 或 PowerPoint 原格式文件。content 提供段落/表格、工作表数据/公式或幻灯片内容；软件负责文件组装、登记和保存。path 为目标目录，省略时用会话所属位置；name 为文件名。',
    'office.edit': '局部修改 Office 内容，保全非目标结构，进入统一撤销历史。已打开的文件修改进入可编辑草稿，是否已写入原件以 saved 回执为准。先 office.inspect：DOCX支持正文、段落/字符格式、列表、表格、行内图片和页面设置。图片替代文字使用imageSize的alt，image沿用images[].index；只改alt时width/height沿用该图片的当前毫米值，不要改所在段落文字。XLSX支持单元格/公式及工作表管理，复杂依赖无法安全维护时拒绝；PPTX对象沿用零基slide、shapeId、part/partVersion。chartValue还须沿用chartPart/chartVersion及系列/点index，同步数值缓存和内嵌工作簿；animationTiming只修改inspect标为editable的已有行为时长。软件沿用本次读取的文件版本；不支持的公式保留并报告计算范围。不扩大文件写入授权。',
    'office.deepEdit': '当常规 office.edit 无法表达需要的修改时，按对象或原生 XML 部件修改已打开的 Office 草稿。可增删、重组原生节点并更新依赖关系。先用 office.inspect 读取位置及版本。修改直接进入当前草稿和统一撤销历史。发生实际冲突时，按报错位置读取最新稿并在本任务修正。',
    'office.acceptCandidate': '接受本任务已就绪的完整 DOCX/XLSX/PPTX 候选。先 office.inspect 读取原件版本及将修改的原生部件；用 compute.run 等既有工具在冻结输入副本上生成候选，原样传回 source。content.changes 声明目标部件、原部件版本和可选 XML 子树，未声明结构必须保全。软件校验实际差异、关系和选区，合并无关人工草稿，对最终 Excel 重算，并进入共同 History；打开的文件保持未保存。不要另行覆盖原件。冲突或无法证明保全时拒绝。路径声明错误且回执确认未修改时，按当前XML纠正声明后可重试同一ready候选；不得扩大目标范围或把拒绝回执报告为修改成功。',
  })[name],
  inputSchema: { ...(z.toJSONSchema(officeContentSchemas[name]) as ModelJsonObject), type: 'object' },
}))
