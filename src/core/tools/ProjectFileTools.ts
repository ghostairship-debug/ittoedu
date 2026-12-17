import { z } from 'zod'
import { componentProjectFileSchemas } from '../projectFiles/componentPlatform'
import type { ToolResult } from '../../shared/workbench/tools'
import { hasRunDocument, hasRunWrite, projectToolTarget, toolRegistrationFor } from './ToolRegistration'

/** Optional: the course file name/path or document handle; omission uses the task's current course. */
const project = z.string().min(1).max(1000).optional()
const path = z.string().min(1).max(500)

export const projectFileToolSchemas = {
  'project.list': componentProjectFileSchemas['project.list'],
  'project.read': componentProjectFileSchemas['project.read'],
  'project.apply': componentProjectFileSchemas['project.apply'],
  'project.write': z.union([
    z.object({ project, path, content: z.string() }).strict(),
    /** Copy an image into assets/: a workspace file path or an image resource of this task. */
    z.object({ project, path, from: z.string().min(1).max(1000) }).strict(),
  ]),
  'project.edit': z.object({ project, path, edits: z.array(z.object({ old: z.string().min(1), new: z.string() }).strict()).min(1) }).strict(),
  'project.move': z.object({ project, from: path, to: path }).strict(),
  'project.delete': z.object({ project, path }).strict(),
  'project.save': z.object({ project }).strict(),
} as const
export type ProjectFileToolName = keyof typeof projectFileToolSchemas
export const isProjectFileToolName = (name: string): name is ProjectFileToolName => Object.hasOwn(projectFileToolSchemas, name)

const descriptions: Record<ProjectFileToolName, string> = {
  'project.apply': [
    '修改已读工程路径，可撤销并进入恢复稿，不自动存盘。小改文字或JSON用{path,edits:[{old:已读唯一短原文,new:替换短原文}]}，省略intent。content/from/edits三选一，edits是字段，同项全部替换成功才提交。普通content保留原对象frame、顺序及邻居。style改外观/CSS，redo重做明确范围。',
    '多幕成稿用{path:"pages",intent:"surface.add",firstPage,pagesFrom:"作品/02-呈现脚本.md",assetBase:"素材目录"}。各幕标题下用html围栏，共用css一次，围栏外说明留在原稿。也可顶层pages给content/from，共用sharedCss。firstPage用file.create首个空白页path。assetBase是相对素材所在目录，软件保存依赖。from可用计算或子任务同组来源。',
    '独立场景用命名页，场内变化用命名状态。按钮data-guoling-nav="step.next"或"step.previous"沿状态和页序推进。pages项可给reveals:[{title:"查阅来源",show:["馆方图注"]}]，show匹配独立对象aria-label或作者名称。单根静态流式页可用data-guoling-fit="page"按高试排。等分周期用data-guoling-repeat="总格数"包一轮静态子元素。',
    'insert添加HTML/CSS/SVG，软件测量grid/flex。from为.xlsx时内嵌原表。向页面插入显示表格，向entry.html或.content.html插入时content给JSON字符串{"sheet":"表名","read":["B2","同本另一表!C3"]}，用workbook.sheet("表名").cell("B2")读取。要跟随工作空间原表的保存，content加"live":true。另加一本在content中加"append":true，省略会替换原关联。已内嵌时用该本工程路径，content另给program网页路径，project.read可查用法。tools/*.py 可直接新建工程脚本。原生文字/表/图/选择题用有CSS尺寸的<guoling-native>及JSON {nativeType:text/table/chart/choice,inputs:{text:…/table:…/chart:…/choice:…}}。choice给options:[{text,correct:true},{text}]和feedback:{success,failure}，已有题干省prompt。原生标题用text加appearance:{fontSize,bold,color}，h1/h2按能力转换。',
    '对象草稿用{kind:"objects",objects:[{definitionId,data}或{builtinKey,data?}]}。builtinKey支持guoling.text/formula/shape/table/chart/input，省略data取默认，提供时须完整。frame为{width,height,transform}，children为子稿。无frame原生group可用grid/flex。精确定位用batch内object.insert/update。',
    '跨场景连续时钟或相机且无需分场编辑时用entry.html + intent:program.set，不作creation Workflow正式页面目标。主Source enhance追加导出函数的JS/TS模块，完整组件用content，.modules/路径局改单个模块。实例覆盖只改当前实例，共享定义影响全部引用。设置/主题/正文/旅程/容器用project.json/theme.css/body/spatial.json/container.json。',
    'operations批改已有路径，可用项一次提交撤销，普通失败保留兄弟项，必要候选链失败不提交该链。按operationIndex查committed/not_committed/unknown，只修失败项。unknown沿原operationId结算不重放，staleSnapshot重读。canonical batch规划失败全批不提交。成功files给路径和提交版本，complete区分全文与目录。',
  ].join(' '),
  'project.list': '在需要内容地图时列出当前工程虚拟路径、语义摘要、typed入口与正式frame。project.list/read返回的target是所属页面或对象的已观察句柄，可直接供原生工具使用；path继续用于project工具。已有精确目标可直接project.read，无需先列目录。project可用已读文档/页面/对象/空间关系target限定范围。共享API是单独reference路径，按需读取；Source和原始工作区文件完整可读。nextOffset配原project续读固定目录。',
  'project.read': '直接读取已知工程虚拟路径的当前正式内容及人工修改；无需先project.list。query按字面查找当前未保存正文，返回命中附近/行列/offset/版本；limit是命中数。普通读取limit是字符数，full:true请求完整来源，超过本轮容量仍complete:false/nextOffset固定版本分页。complete仅表示本次从零完整交付全文件，hasMore:false表示当前读取已到末尾；nextOffset续读固定来源，省略offset新读当前稿；refresh:true可在给定offset局部读取当前稿，亦可明确重新绑定已改名/重排后的当前自然路径。返回basis/revision/currentRevision区分固定来源与当前稿。frame/viewport是正式外框及内部尺寸，内容续改保外框。共享API按references路径读一次；完整Source/依赖仍可直接按实际路径读取。',
  'project.write': '整份写入一个工程文件：写已有文件前须先读取，读取后若被人改过会失败并提示重读；写新路径即新建（slides/03-名称.html 插入为第 3 页；首次写 slides/01 新标题复用初始空白页）。页面写普通 HTML/CSS/SVG。导航默认复用教师控制台；用户明确自定义时可深改 controller/教师控制台.js，或删除默认控制台后自写独立导航。含脚本页面整体保真并经准入后提交。spaces/<名称>.html 中 .step 是停靠区块，data-x/y 为中心，data-scale 为正比例、data-rotate 为角度；显式像素宽高或简单 class/id/tag CSS 决定区块大小，否则使用课件画布；.fragment 为停靠点内步骤。带位置属性而无 .step 的区块仅作布景，普通 HTML/CSS 保留；含脚本空间整体承载，不拆脚本旅程。docs/<名称>.html 是连续讲义（标题即导航位置，至少一个；图片用 ../assets/…，互动用 <iframe src="../components/<名称>.html" title height>）；theme.css 是整课主题；components/<名称>.html 经准入后所有引用处一起更新，未通过存草稿并返回原因。assets/<名称>.svg 写 SVG 文本；图片也可用 from 从工作区文件或本任务图片结果复制。软件对齐身份，一次可撤销修改；写入不自动存盘。',
  'project.edit': '局部替换工程文件中的原文：每处 old 必须在当前文件中唯一出现，否则失败，请重新读取后给出更长的原文。多处替换按顺序一次提交、一次撤销。',
  'project.move': '改名或移动工程文件：页面可改名或改序号调整顺序（只在同一演示表面内）；讲义、空间改名即改表面名称，保留位置与对象身份；普通文件链接与组件、素材引用一并更新。',
  'project.save': '把课件保存到它的文件。只在用户明确要求保存时调用：修改默认留在编辑器中，由用户保存，关闭时会提示；只读任务不能保存。',
  'project.delete': '删除工程文件：页面删除场景，讲义或空间删除对应表面，按正式规则清理导航与引用（整课至少一个位置）。删除 controller/教师控制台.js 只移除默认教师控制器，保留独立导航组件和素材。删除组件或素材后引用处显示待填占位；仍被其他对象使用的素材不能删除。',
}

/** Current public tools; legacy file mutation parsers above are not advertised as canonical writers. */
const publicProjectFileNames = ['project.list', 'project.read', 'project.apply'] as const
export type PublicProjectFileToolName = typeof publicProjectFileNames[number]
export interface ProjectFileToolHandlers {
  /** The existing project-file owner and document delivery, including captured-path planning. */
  projectFiles(name: PublicProjectFileToolName, input: unknown): Promise<ToolResult>
}
const registerProject = toolRegistrationFor<ProjectFileToolHandlers>()
export const projectFileRegistrations = publicProjectFileNames.map(name => registerProject({
  name, description: `${descriptions[name]}${name === 'project.apply' ? ' surface.add/surface.title的targets[]给surfaceId、path和整页target。source.imports用imports:{导入名称:已读components共享Source主入口路径或null}连接或解除指定绑定。' : ''} project省略时使用本任务当前课件；明确file.create/file.open后接续该课件。显式project可参考或修改另一课，不改变当前课件。`, inputSchema: projectFileToolSchemas[name],
  manual: { label: { 'project.list': '列出工程文件', 'project.read': '读取工程文件', 'project.write': '写入工程文件', 'project.edit': '局部修改工程文件',
    'project.move': '移动工程文件', 'project.delete': '删除工程文件', 'project.save': '保存课件', 'project.apply': '应用工程内容' }[name],
    group: (name === 'project.list' || name === 'project.read' ? 'read' : 'edit') as 'read' | 'edit', targetKinds: ['document'] as ['document'] },
}, {
  capability: name === 'project.apply' ? 'write' : 'read',
  effect: name === 'project.apply' ? 'document-edit' : null,
  family: 'content',
  exposure: 'direct',
  supports: context => context.componentContent !== false
    && (name === 'project.apply'
      ? context.fileAccess !== 'read' && (hasRunWrite(context, ['course-instance', 'course-surface', 'spatial-graph'], 'course-v10') || context.projectFilesAccess === 'write')
      : hasRunDocument(context, 'course-v10') || context.projectFilesAccess !== undefined),
  targets: async (input, resolver) => {
    if ('operations' in input) {
      const targets = await Promise.all(input.operations.map(operation => projectToolTarget({ project: input.project, path: operation.path }, resolver)))
      return targets.every(Boolean) ? targets.flatMap(value => value!) : undefined
    }
    return projectToolTarget(input, resolver)
  },
  handler: (context, input) => context.projectFiles(name, input),
}))
export const projectFileTools = projectFileRegistrations
export function projectFileRegistration(name: string) { return projectFileRegistrations.find(tool => tool.name === name) }
