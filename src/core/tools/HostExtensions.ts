import type { z } from 'zod'
import type { ToolResult } from '../../shared/workbench/tools'
import { toolRegistrationFor, handleToolTarget } from './ToolRegistration'
import { hostImageSchemas as schema, type HostToolCoordinator, type HostToolName } from './HostToolServices'
import { officeContentSchemas, type OfficeContentToolName } from './OfficeContentTools'

const descriptions: Record<Exclude<HostToolName, 'image.status'>, string> = {
  'image.generate': '通过任务开始时冻结的 GPT OAuth 或已显式启用的 OpenAI Images API 连接生成图片。target 只绑定获授权文档，不代表应用；省略返回工作空间候选。用户明确生成并插入或替换时，传 application:{mode:insert|replace,target:已观察句柄}，软件冻结目标，生成后一次正式应用并返回独立 generation/application/save 结果；人工同目标变更或停止不覆盖，图片保留，无需再生成。候选可用 file.save 保存，也可将 htmlSource 用作局部 HTML 图片或 CSS URL。当前请求 PNG、auto/low/medium/high 画质。',
  'image.edit': '编辑图片，或用一张/多张真实参考图创作下一幅。references 原样传已授权的 source/resource、材料或工程整张图片句柄；参考与 target 独立。省略 application 返回候选；用户明确编辑并插入/替换时传 application:{mode:insert|replace,target:已观察句柄}，软件冻结目标并正式应用，保全同期人工修改与晚到候选。宿主读取原字节并使用冻结图片连接，不承诺绝对一致，未知结果不自动重发。',
}
interface HostImageToolHandler {
  run(name: HostToolName, input: z.infer<(typeof schema)[HostToolName]>): Promise<ToolResult>
}
const registerImage = toolRegistrationFor<HostImageToolHandler>()
export const hostToolCatalog = (['image.generate', 'image.edit'] as const).map(name => registerImage({ name, description: descriptions[name], inputSchema: schema[name],
  manual: { label: name, group: 'edit', targetKinds: ['document', 'course-surface'] },
}, {
  capability: 'resource', effect: 'image-generation', family: 'media', exposure: 'direct',
  supports: context => context.images !== false
    && context.imageRoles?.[name === 'image.generate' ? 'generate' : 'edit'].status !== 'unavailable'
    && context.fileAccess !== 'read'
    && (context.standaloneImage === true || context.scopes === undefined
      || context.scopes.some(scope => scope.glxV2 && scope.wholeDocumentWritable)),
  targets: (input, resolver) => 'application' in input && input.application ? handleToolTarget({ target: input.application.target }, resolver)
    : 'target' in input && input.target ? handleToolTarget({ target: input.target }, resolver) : [],
  handler: (context, input) => context.run(name, input),
}))

const officeContentTools = (Object.keys(officeContentSchemas) as OfficeContentToolName[]).map(name => ({
  name,
  description: ({
    'office.save': '保存本任务刚改过的 Office 草稿。用户明确要保存原件时用 action:"original"。保留原件另交新表用 action:"copy" 和新文件路径 destination，源草稿保留。GLX 实时关联跟随已保存文件，换表要另关联新路径。',
    'office.inspect': '读取当前 DOCX、XLSX 或 PPTX 的共同草稿（工程内原件用 project:相对路径）、表格、工作表、幻灯片对象、图表和动画。传 path 读取内容，加 preview:true 取得实际印样及定位线索，office.edit 自动绑定此次观察到的版本。XLSX 可用 trial:{sheet,inputs:{C3:10},read:["D3"]} 在副本试算。传 find:{text,sheets?:"all"|表名数组,areas?,caseSensitive?,exact?,formulas?} 仅返回可见命中 matches。底层编辑可用object:{format:"xlsx",packageParts:true}列部件，用object:{format:"xlsx",packagePart:"xl/workbook.xml"}读部件，format须与文件一致。',
    'office.create': '用内容新建并保存 Word、Excel 或 PowerPoint 原格式文件。content 提供段落/表格、工作表数据/公式或幻灯片内容；软件负责文件组装、登记和保存。path 为目标目录，省略时用会话所属位置；name 为文件名。最外层加 preview:true 同时返回印样和可编辑位置。',
    'office.edit': '工程内原件用 project:相对路径。沿用本任务最近一次读取或写入回执中的版本和位置，未观察时先 office.inspect。最外层加 preview:true 同时查看修改后印样。局部修改进入统一撤销历史，已打开文件保留可编辑草稿，写盘以 saved 为准。DOCX 的 tableRowHeight 用 table、row、minHeightMm 改行高，0 恢复自动。insertImage 在 after 段落后插图，PPTX replaceImage 原位换图，两者直接传本任务图片 source 或 resource 到 source 字段。imageSize 用 images[].index 定位，单改替代文字只填 image 和 alt。XLSX 公式编辑用 {sheet,cell,value:{formula:"A1+B1"}}，字符串不计算。支持工作表、chartAdd 图表、crossSummary 可见行交叉汇总到新表、replaceText 跨表替换可见文本常量。不支持的公式保留并报告计算范围。PPTX 沿用零基 slide、shapeId，软件补齐幻灯片及图表部件和版本。replacePhrase 用 from、to 原位换唯一短语。chartValue 给出 series、point 和 value，同步数值缓存和内嵌工作簿。notes 用 slide 和 text 整页改已有演讲者备注，可与 chartValue 同批提交。animationTiming 仅改可编辑行为时长。',
    'office.deepEdit': '当常规 office.edit 无法表达需要的修改时，按对象或原生 XML 部件修改已打开的 Office 草稿。可增删、重组原生节点并更新依赖关系。先用 office.inspect 读取目标，PPT 对象给 slide 和 shapeId，原生部件给 part，软件沿用观察版本。修改进入当前草稿和统一撤销历史。冲突时按报错位置读取最新稿并修正。',
    'office.acceptCandidate': '把已就绪的完整 DOCX/XLSX/PPTX 成果接回本任务读取的原件。给出原件 path 和成果 source 即可。按生成时的原稿合并，保留异处手改。已打开的原件只更新当前稿。可用 content.changes 进一步限定部件范围。',
  })[name],
}))

const registerOffice = toolRegistrationFor<{ runId: string; operationId: string; host: HostToolCoordinator }>()
export const officeToolRegistrations = officeContentTools.map(tool => registerOffice({ name: tool.name,
  description: tool.description, inputSchema: officeContentSchemas[tool.name],
  manual: { label: tool.name, group: tool.name === 'office.inspect' ? 'read' : 'edit', targetKinds: [] },
}, { capability: tool.name === 'office.inspect' ? 'read' : 'write', effect: tool.name === 'office.inspect' ? null : 'office-write',
  family: 'office', supports: context => context.office !== false && context.workbenchServices !== false
    && (tool.name === 'office.inspect' || context.fileAccess !== 'read'), targets: () => [],
  handler: (context, input) => context.host.executeOffice(context.runId, context.operationId, tool.name, input),
}))
export function officeToolRegistration(name: string) { return officeToolRegistrations.find(tool => tool.name === name) }
