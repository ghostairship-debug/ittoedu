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
  'project.apply': '修改已读工程路径，由唯一正式事务提交，可撤销并进入恢复稿，不自动存盘。小改文字或JSON字段用{path,edits:[{old:已读唯一短原文,new:替换短原文}]}，省略intent；软件保留未改字段和内部身份，不重抄完整data。edits是字段，不是intent值；同项全部替换成功才提交。content/from/edits三选一。普通content保留原对象frame、顺序及邻居；style改外观/CSS，redo重做明确范围。insert向页面或容器添加HTML/CSS/SVG，或对象草稿JSON {kind:"objects",objects:[{definitionId,data,...}或{builtinKey,data?,...}]}；builtinKey支持guoling.text/formula/shape/table/chart/input，仅省略data时生成专业默认；提供的data须是完整正式结构，已有definitionId须配data。成组新内容用HTML/CSS的grid/flex表达排版，软件测量生成frame和身份；原生文字/表/图/选择题用有CSS尺寸的<guoling-native>JSON {nativeType:text/table/chart/choice,inputs:{text:…/table:…/chart:…/choice:…}}；页面需要选择反馈时，把同一题的声明放进本页排版，如 <guoling-native style="display:block;height:220px">{"nativeType":"choice","inputs":{"choice":{"options":[{"text":"…","correct":true},{"text":"…"}],"feedback":{"success":"…","failure":"…"}}}}</guoling-native>，已有题干可省略choice.prompt。必须原生的标题用text输入，可带appearance:{fontSize,bold,color}，普通h1/h2按可等价能力转换，得到独立可编辑对象。已有精确坐标或逐项修改用batch内object.insert/update；对象草稿frame为{width,height,transform}。children为子稿，无frame原生group可用grid/flex及普通CSS，文字随列宽增高。独立幕、场景或结局用正式命名页，场内变化用命名状态；它们可承载局部程序。整作需要同一连续时钟、相机或高频模拟且不要求场景独立编辑时，用entry.html + intent:program.set；该程序根不是creation Workflow的正式页面目标。已有程序可沿同一根实例增改；主Source enhance追加导出函数的JS/TS模块（如export default context=>{}），完整组件用content；.modules/路径直接局改一个Web作者模块，保留其他模块与组件实现。operations在同工程成批准备已有路径，可用项一次提交并一次撤销；普通失败保留可用兄弟项，必要候选链失败不提交该链。operations逐项返回operationIndex与committed/not_committed/unknown，只修失败项；unknown沿原operationId结算，不重放。canonical batch规划失败则全批不提交。人读呈现稿已带逐幕HTML时，用{path:"pages",intent:"surface.add",firstPage,pagesFrom:"作品/02-呈现脚本.md",assetBase:"素材目录"}整批采用；MD各幕标题下的html围栏提供该页自由构图，共用css围栏只写一次，围栏外讲者说明保在原稿。也可用顶层 pages+surface.add，每页直接放 content/from；firstPage 可采用 file.create 返回的首个空白页 path，sharedCss 只写一次；assetBase 给出内联页面相对素材所在的工作区目录，软件把引用的图片、字体等一起保存。线性讲演可在HTML按钮写data-guoling-nav="step.next"或"step.previous"沿正式状态和页序推进；本幕按步揭示用pages项reveals:[{title:"查阅来源",show:["馆方图注"]}]，show匹配独立对象的aria-label或作者名称。一次返回正式页面及其内容路径。from可直接采用计算或子任务同组来源，软件收齐依赖、资源和已有assetId；局部region/frame/viewport保人工定位。源码实例覆盖只作用当前实例，共享定义作用全部引用。project.json改作品设置，theme.css改主题，body改连续正文，spatial.json改旅程，container.json改容器；按需读取references中的布局/API示例。成功files给后续路径与提交版本，complete区分实际全文和目录；失败保留输入并给局部修复入口，staleSnapshot重读当前稿，unknown先查原操作。',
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
  name, description: `${descriptions[name]}${name === 'project.apply' ? ' surface.add 和 surface.title 成功时的 targets[] 给出页面 surfaceId、正式 path 和可直接用于原生操作的整页 target。source.imports 用 imports:{源码import名称:已读components共享Source主入口路径或null}连接/解除一个既有共享定义；仅改指定绑定，保留源码、资源与人工字段，真实编译和并发检查随同次事务完成。' : ''} project省略时使用本任务当前课件；明确file.create/file.open后接续该课件。显式project可参考或修改另一课，不改变当前课件。`, inputSchema: projectFileToolSchemas[name],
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
