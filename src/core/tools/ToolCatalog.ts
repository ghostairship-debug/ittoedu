import { hostToolCatalog, type HostToolCoordinator } from './HostToolServices'
import { officeContentSchemas, officeContentTools } from './OfficeContentTools'
import { materialToolRegistrations } from './MaterialTools'
import { hostArtifactSaveRegistration } from './HostArtifactTools'
import { htmlActionToolRegistrations } from './HtmlActionTools'
import { pptxImportRegistration } from './CourseImportTools'
import { workbenchServiceToolCatalog, workbenchServiceSchemas } from './WorkbenchServiceTools'
import { agentFileRegistrations, namedFile, sourceDraft, fileReadDescription, isAgentFileTool } from './AgentFileTools'
import { programmaticToolRegistrations } from './ProgrammaticTools'
import { taskNoteInputSchema } from './TaskNoteTools'
import { skillReadTool, skillListTool } from './SkillTools'
import { projectFileRegistrations, projectFileToolSchemas } from './ProjectFileTools'
import { documentDeliveryTools } from './DocumentDeliveryTools'
import { viewObserveTool } from './ViewObserveTools'
import { viewActionToolRegistrations, viewCheckRegistration } from './ViewActionTools'
import { nativeContentInputSchemaByType } from '../../shared/contracts/native-v1/schema'
import { z } from 'zod'
import type { ModelToolCall, ToolDefinition, ToolResult } from '../../shared/workbench/tools'
import type { TaskCapabilityProfile } from '../../shared/workbench/taskCapabilities'
import { contentDependenciesSchema, textFormatInputSchema, objectUpdateInputSchema, objectConvertInputSchema, courseConfigureInputSchema, surfaceConfigureInputSchema, objectStructureInputSchema, objectPlaceInputSchema, objectAuthorInputSchema, interactionUpdateInputSchema, courseLogicInputSchema, courseMediaInputSchema, surfaceRecipeInputSchema, courseProductivityInputSchema, surfaceDuplicateInputSchema, surfaceRemixInputSchema, objectInsertInputSchema, objectLayoutInputSchema, teacherEnsureInputSchema } from './toolSchemas'
import { coursePresentationInputSchema } from './coursePresentationEdits'
import { componentComposeDescription, componentComposeInputSchema } from './ComponentComposeTool'
import { componentFrameSchema } from '../../shared/contracts/component-platform/schema'
import { htmlPropertyPatchSchema } from '../../shared/html/sourceEditCommands'
import { handleToolTarget, hasRunDocument, hasRunWrite, hasRunDelivery, projectToolTarget, registeredEffectNames,
  toolRegistrationFor, type ResolvedToolTarget, type RunToolScope, type ToolFamily, type ToolSupportContext, type ToolTargetResolver } from './ToolRegistration'
export { toolFamilies } from './ToolRegistration'
export type { RunToolScope, ToolFamily } from './ToolRegistration'

const target = z.string().min(1).max(100)
const imageFitSchema = nativeContentInputSchemaByType.image.shape.fit
const mediaApplyInputSchema = z.union([
  z.object({ target, source: z.string().min(1), fit: imageFitSchema.optional() }).strict(),
  z.object({ target, resource: z.string().min(1), fit: imageFitSchema.optional() }).strict(),
  z.object({ target, asset: target, fit: imageFitSchema.optional() }).strict(),
])
/** Bind these to the existing Gateway transaction owner. */
export interface CanonicalToolHandlers {
  mutate(call: ModelToolCall): Promise<ToolResult>
}
const registerCanonical = toolRegistrationFor<CanonicalToolHandlers>()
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
export const canonicalMutationTools = [
  registerCanonical({ name: 'html.update', description: '修改独立 HTML 拾取的元素。只传要改的行内样式 style、属性 attributes 或直接文字 text，软件负责合并、转义及保留子元素。style 用 CSS 属性名和值，attributes 可用字段见 editableAttributes，null 移除单项。仅当选区给出 text 时可用 text。需要重写结构时，read 读取完整选中源码后用 text.replace。',
    inputSchema: z.object({ target: target.optional().describe('省略时修改当前卡片选中的元素。'),
      style: htmlPropertyPatchSchema.optional(), attributes: htmlPropertyPatchSchema.optional(), text: z.string().optional() }).strict(),
    manual: { label: '修改网页元素', group: 'edit', targetKinds: ['markdown-range'] } },
  { capability: 'write', effect: 'document-edit', supports: context => (context.htmlElement ?? !context.scopes) && hasRunWrite(context, ['markdown-range'], 'text'),
    targets: (input, resolver) => input.target ? handleToolTarget({ target: input.target }, resolver) : undefined,
    handler: (context, input) => context.mutate({ name: 'html.update', input }) }),
  registerCanonical({ name: 'text.replace', description: '替换已授权文字字段或精确范围；保留范围外文字及富文本格式。Project V11 使用宿主捕获的组件文字字段句柄，展示状态仍固定在原目标。对象样式使用 object.update；纯文本文档保持纯文本。',
    inputSchema: z.object({ target: target.optional().describe('省略时使用本次文字卡由宿主固定的默认目标；其它任务必须提供。'), content: z.string(), finish: z.boolean().optional(), dependsOn: contentDependenciesSchema, format: z.enum(['text', 'html']).optional().describe('原生富文本省略时，普通正文沿用选区文字格式，HTML 标记或实体按 HTML 替换；text 将内容视为纯文字并沿用选区格式，html 按内容所带格式替换。') }).strict(), manual: { label: '替换正文', group: 'edit', targetKinds: ['markdown-range', 'html-author-field', 'course-instance', 'text-selection'] } },
  { capability: 'write', effect: 'document-edit', supports: context => hasRunWrite(context, ['markdown-range', 'html-author-field', 'course-instance', 'text-selection']), targets: (input, resolver) => input.target ? handleToolTarget({ target: input.target }, resolver) : undefined,
    handler: (context, input) => context.mutate({ name: 'text.replace', input }) }),
  registerCanonical({ name: 'text.format', description: '对已观察且获授权的 Markdown 或课件原生正文范围设置加粗、斜体、字号、字体、颜色等真实文字格式，保留原文、范围外格式和对象位置。style 只应用提供字段。纯文本文件没有格式；普通 HTML 源文件的范围格式当前不支持，不扩大为父元素样式。',
    inputSchema: textFormatInputSchema, manual: { label: '设置文字格式', group: 'edit', targetKinds: ['markdown-range', 'course-instance', 'text-selection'] } },
  { capability: 'write', effect: 'document-edit', supports: context => hasRunWrite(context, ['markdown-range', 'text-selection'], 'markdown')
      || hasRunWrite(context, ['course-instance', 'text-selection'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'text.format', input }) }),
  registerCanonical({ name: 'object.update', description: '修改获授权整对象的公开属性。使用 target 句柄，或使用 project.list/read 返回的对象 path；project 可选。复制 A 的颜色或阴影到 B 时优先 properties.appearanceFrom:{target:已观察来源整对象只读句柄,fields:["color","shadows"]}，软件确定性读取指定字段，此例保留正文、字号和位置。properties.appearance 直接修改专业外观，显式字段覆盖来源同名字段；文字阴影 shadows 是对象数组，每项 x/y/blur/color。不需要猜 data.appearance，不补省略项默认值。data/style 保留高级局部路径，数组和正文仍使用该字段完整值。implementation 是实例源码覆盖或 null 恢复默认，不能充当专业类型转换；frame 可局部调位置尺寸。文字范围格式使用 text.format，不能扩大为整对象。',
    inputSchema: objectUpdateInputSchema, manual: { label: '修改属性', group: 'edit', targetKinds: ['course-instance'] } },
  { capability: 'write', effect: 'document-edit', exposure: 'direct', family: 'layout', supports: context => hasRunWrite(context, ['course-instance'], 'course-v10'),
    targets: (input, resolver) => 'target' in input ? handleToolTarget(input, resolver) : projectToolTarget(input, resolver),
    handler: (context, input) => context.mutate({ name: 'object.update', input }) }),
  registerCanonical({ name: 'media.apply', description: '使用来源返回的 source 或已授权文件路径，原位替换同类型图片、音频或视频；软件读取实际字节并登记资源。保留对象身份、frame、专业效果与未指定字段；asset 可引用当前文档已有图片句柄。',
    inputSchema: mediaApplyInputSchema, manual: { label: '替换媒体', group: 'edit', targetKinds: ['course-instance'] } },
  { capability: 'write', effect: 'document-edit', exposure: 'direct', family: 'media', supports: context => hasRunWrite(context, ['course-instance'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'media.apply', input }) }),
  registerCanonical({ name: 'media.insert', description: '把来源返回的 source 或已授权文件路径插入已授权页面，支持图片、音频和视频；target 为页面句柄，或用 project.list/read 返回的页面 path（project 可选）。软件读取字节、登记资源并分配组件身份。frame 可省略，由宿主按媒体尺寸放置；一次正式事务可撤销。',
    inputSchema: z.union([
      z.object({ target, source: z.string().min(1), fit: imageFitSchema.optional(), frame: componentFrameSchema.optional() }).strict(),
      z.object({ target, resource: z.string().min(1), fit: imageFitSchema.optional(), frame: componentFrameSchema.optional() }).strict(),
      z.object({ path: z.string().min(1), project: z.string().min(1).optional(), source: z.string().min(1), fit: imageFitSchema.optional(), frame: componentFrameSchema.optional() }).strict(),
      z.object({ path: z.string().min(1), project: z.string().min(1).optional(), resource: z.string().min(1), fit: imageFitSchema.optional(), frame: componentFrameSchema.optional() }).strict(),
    ]),
    manual: { label: '插入媒体', group: 'edit', targetKinds: ['course-surface'] } },
  { capability: 'write', effect: 'document-edit', exposure: 'direct', family: 'media', supports: context => hasRunWrite(context, ['course-surface'], 'course-v10'),
    targets: (input, resolver) => 'target' in input ? handleToolTarget(input, resolver) ?? projectToolTarget({ path: input.target }, resolver) : projectToolTarget(input, resolver),
    handler: (context, input) => context.mutate({ name: 'media.insert', input }) }),
  registerCanonical({ name: 'object.convert', description: '将当前表格转换为可编辑专业图表，保留对象身份、位置、样式和其它对象。用已观察的 target 或 path，to=chart；chartType 可选 bar/line/area/pie/donut。categoryColumn/valueColumns 按列从1计数，默认首列类别、其余列数值。软件读取当前表格及声明表头、产生图表身份并一次提交；不要求复制原表格数据或内部编号。',
    inputSchema: objectConvertInputSchema, manual: { label: '转换对象类型', group: 'edit', targetKinds: ['course-instance'] } },
  { capability: 'write', effect: 'document-edit', family: 'layout', supports: context => hasRunWrite(context, ['course-instance'], 'course-v10'),
    targets: (input, resolver) => 'target' in input ? handleToolTarget(input, resolver) : projectToolTarget(input, resolver),
    handler: (context, input) => context.mutate({ name: 'object.convert', input }) }),
  registerCanonical({ name: 'presentation.update', description: '修改已授权演示页的命名状态：add、rename、duplicate、delete、set-initial、set-thumbnail、clear-overrides、clear-object-overrides、background。target为整页面句柄。add/duplicate 的回执 states[] 给出 operationIndex、surfaceId、stateId、title、整页 pageTarget 与命名状态 target。管理状态沿用 pageTarget，向该状态插入对象用 target，编写动作引用 stateId。初始/缩略图可用null恢复母版。background可局部改颜色/图片，inherit恢复指定背景字段；objects只清指定对象覆盖。一次事务可撤销。',
    inputSchema: coursePresentationInputSchema, manual: { label: '修改演示状态', group: 'edit', targetKinds: ['course-surface'] } },
  { capability: 'write', effect: 'document-edit', family: 'navigation', supports: context => hasRunWrite(context, ['course-surface'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'presentation.update', input }) }),
  registerCanonical({ name: 'course.configure', description: '修改整课名称、背景、设计主题参数或播放与翻页笔设置。target 使用整文档句柄，settings 只更改提供的字段；背景和播放可用 null 恢复默认。playback.controls 控制作者控制台显示；playback.hostNavigation=intentionally-hidden 明确关闭宿主补充导航，auto 恢复自动补充，已有内容与导航保持。人工设置与此工具使用同一语义规划和一次可撤销事务。',
    inputSchema: courseConfigureInputSchema, manual: { label: '整课设置', group: 'edit', targetKinds: ['document'] } },
  { capability: 'write', effect: 'document-edit', family: 'layout', supports: context => hasRunWrite(context, ['document'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'course.configure', input }) }),
  registerCanonical({ name: 'surface.configure', description: '修改页面名称、背景、讲义宽度或演示画布尺寸。target 使用页面句柄；resize preserve 保留原几何，contain 等比适配并保留各展示状态和共享层语义。settings 只更改提供的字段。',
    inputSchema: surfaceConfigureInputSchema, manual: { label: '页面设置', group: 'edit', targetKinds: ['course-surface'] } },
  { capability: 'write', effect: 'document-edit', family: 'layout', supports: context => hasRunWrite(context, ['course-surface'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'surface.configure', input }) }),
  registerCanonical({ name: 'object.structure', description: '删除、复制、移动或调层序。target为整对象句柄；复制保持全部展示状态、局部规则、判题反馈和资源引用；移动调整当前页或全局平面内的父子归属，用已观察容器destination句柄并保持世界几何。软件维护对象身份、父子关系和一次撤销，不接受手写childIds。',
    inputSchema: objectStructureInputSchema, manual: { label: '对象结构', group: 'edit', targetKinds: ['course-instance'] } },
  { capability: 'write', effect: 'document-edit', exposure: 'direct', family: 'layout', supports: context => hasRunWrite(context, ['course-instance'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'object.structure', input }) }),
  registerCanonical({ name: 'object.place', description: '调整全局对象平面/显隐范围，或讲义正文/浮层载体。正文保留阅读顺序、宽度、环绕和题注；浮层保留space/plane/段落锚与frame。parent使用已观察容器句柄；null回到当前页。只更改提供字段。',
    inputSchema: objectPlaceInputSchema, manual: { label: '对象归属与讲义排版', group: 'edit', targetKinds: ['course-instance'] } },
  { capability: 'write', effect: 'document-edit', family: 'layout', supports: context => hasRunWrite(context, ['course-instance'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'object.place', input }) }),
  registerCanonical({ name: 'object.author', description: '按专业语义修改表格、图表、正文范围互动或填空判题。table 支持单元格/行列/合并/样式；chart 支持数据/样式/图型；input-rules 同步答案/反馈。text-interaction 使用已观察正文选区target及intent:{kind:annotation,content,label?}添加范围注释，或{kind:input,label?,placeholder?,acceptedAnswers?}在选区/光标加入行内填空；软件生成范围与组件身份、保邻文并统一映射改字，一次撤销。不要手填范围编号或DOM地址。',
    inputSchema: objectAuthorInputSchema, manual: { label: '专业内容编辑', group: 'edit', targetKinds: ['course-instance'] } },
  { capability: 'write', effect: 'document-edit', family: 'layout', supports: context => hasRunWrite(context, ['course-instance'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'object.author', input }) }),
  registerCanonical({ name: 'interaction.update', description: '编辑页面或全局互动规则：add/update/remove/duplicate；reveal 同时设置依次出现的初始隐藏。节点、页面和命名状态引用可使用已观察句柄；规则和动作新身份由软件生成，更新引用使用已观察 ruleId/动作id。click 可在对象上设置播放声音、跳转已观察页面路径/句柄，或scene.next/scene.previous相对导航（无需value）。命名状态须使用该状态的页面句柄。',
    inputSchema: interactionUpdateInputSchema, manual: { label: '互动与动画', group: 'edit', targetKinds: ['document', 'course-surface', 'course-instance'] } },
  { capability: 'write', effect: 'document-edit', family: 'interaction', supports: context => hasRunWrite(context, ['document', 'course-surface', 'course-instance'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'interaction.update', input }) }),
  registerCanonical({ name: 'course.logic', description: '编辑课程状态、导航守卫或课程网络声明。使用整文档句柄；状态改名同步当前规则和命名状态里的引用，删除被引用状态给出可修原因；软件维护新守卫身份。网络声明不赋予凭据或宿主权限。',
    inputSchema: courseLogicInputSchema, manual: { label: '课程逻辑', group: 'edit', targetKinds: ['document'] } },
  { capability: 'write', effect: 'document-edit', family: 'navigation', supports: context => hasRunWrite(context, ['document'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'course.logic', input }) }),
  registerCanonical({ name: 'course.media', description: '修改整课音量、声道、旁白压低及声音库。import-sounds 使用工程已有音频素材身份，软件分配声音身份；sound 修改已有声音，settings=null 删除声音。资源字节继续由现有素材服务管理。',
    inputSchema: courseMediaInputSchema, manual: { label: '课程媒体', group: 'edit', targetKinds: ['document'] } },
  { capability: 'write', effect: 'document-edit', family: 'media', supports: context => hasRunWrite(context, ['document'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'course.media', input }) }),
  registerCanonical({ name: 'surface.duplicate', description: '复制已观察页面及完整对象、展示状态、规则、判题、空间镜头和内部引用；共享素材/定义继续复用，全局可见范围继承原页。可同次指定新页 title 与 placement=end，省去复制后的改名和移动；省略时仍放在参考页后。软件维护新页面和对象身份，一次可撤销事务；需要整课写入授权。',
    inputSchema: surfaceDuplicateInputSchema, manual: { label: '复制页面', group: 'edit', targetKinds: ['course-surface'] } },
  { capability: 'write', effect: 'document-edit', family: 'navigation', supports: context => hasRunWrite(context, ['document'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'surface.duplicate', input }) }),
  registerCanonical({ name: 'surface.recipe', description: '应用 course.recipes 实际返回的可深改预置。选择反馈、分步揭示、拖拽分类/匹配/排序、continuous-variable-v1连续变量可用placement=current-page插入已观察基础演示/空间页：独立题干和完整可编辑互动Source，保留旧对象、页面及布局；可给x/y/width/height组合区域。省略placement仍在原页后新建配方页。static-background-v1/dynamic-background-v1保持添加单份全局底层，不新建页，省略placement，用slots.scope选择current/include/exclude/all范围。软件装配组件、依赖和身份，一次撤销；局部插入需页面写授权，新增共享状态、新页及全局背景仍需整课授权。',
    inputSchema: surfaceRecipeInputSchema, manual: { label: '应用互动预置', group: 'edit', targetKinds: ['course-surface'] } },
  { capability: 'write', effect: 'document-edit', family: 'content', supports: context => hasRunWrite(context, ['course-surface'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'surface.recipe', input }) }),
  registerCanonical({ name: 'course.productivity', description: '批量修改文字或项目颜色。模板副本已有定稿 Markdown 对照表时，用副本文档 target，request 填 {kind:"fields",scope:"course",table:{from,columns:{page,original,replacement}}}，列名使用原表名称。回执 templateRows 给出匹配行数及问题行。手填时用 surface.remix.inspect(scope=course) 返回的 target，request 中以 replacements 提供字段引用与新文字。普通查找替换及颜色在 course 范围可用文档或页面 target；page 改本页，surface 包含全局层，course 与 surface 需要整课授权。',
    inputSchema: courseProductivityInputSchema, manual: { label: '批量内容与颜色', group: 'edit', targetKinds: ['document', 'course-surface'] } },
  { capability: 'write', effect: 'document-edit', family: 'content', supports: context => hasRunWrite(context, ['course-surface'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'course.productivity', input }) }),
  registerCanonical({ name: 'surface.remix', description: '完整复制已观察参考页，再替换 surface.remix.inspect 返回的正文槽位。可同次指定新页 title 与 placement=end，省去复制后的改名和移动；省略时仍放在参考页后。保留人工布局、富文本、互动、展示状态与内部引用，软件维护复制身份；需要整课写入授权。',
    inputSchema: surfaceRemixInputSchema, manual: { label: '参考页面改写', group: 'edit', targetKinds: ['course-surface'] } },
  { capability: 'write', effect: 'document-edit', family: 'content', supports: context => hasRunWrite(context, ['document'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'surface.remix', input }) }),
  registerCanonical({ name: 'object.insert', description: '向已观察页面或容器插入专业元素或独立choice/reveal/sort/variable互动，不新建页面或额外标题。target用句柄或project.list/read页面path。choice:{options:[{text,correct:true?}],prompt?,feedback?}只表达一次答案，非评分用graded:false；其余互动用同名业务字段，细节见schema。table/chart用短业务数据，软件生成身份、默认样式和无坐标放置，空间不足明确诊断。多对象共同排版可用project.apply的HTML/CSS测量装配，guoling-native沿用text/table/chart/choice业务输入；必须原生的标题用nativeType:text，inputs:{text,appearance?:{fontSize,bold,color}}并生成独立可编辑对象。ACK products返回可续改target。显式尺寸/位置保持；index/after/at择一，Flow at为正文光标，destination=document正文、paper浮层。appearance用实际专业样式字段，互动通过Source/style调整。click可同次绑定正式规则；沿ACK接续，无需整页遍历。',
    inputSchema: objectInsertInputSchema, manual: { label: '插入专业元素', group: 'edit', targetKinds: ['course-surface', 'course-instance'] } },
  { capability: 'write', effect: 'document-edit', exposure: 'direct', family: 'content', supports: context => hasRunWrite(context, ['course-surface', 'course-instance'], 'course-v10'),
    targets: (input, resolver) => 'target' in input ? handleToolTarget(input, resolver) ?? projectToolTarget({ path: input.target }, resolver) : projectToolTarget(input, resolver),
    handler: (context, input) => context.mutate({ name: 'object.insert', input }) }),
  registerCanonical({ name: 'object.layout', description: '对同页同展示状态的已观察对象做一次对齐、等距分布、普通组合/解组或Flow正文分栏。reflow在母版使用临时HTML/CSS，空div data-layout-ref="0"、"1"按targets顺序引用当前对象，每个一次；文字/公式注入当前正文，其余对象按现有外框测量，内部内容由原组件保持。卡片改尺寸不会自动改子对象外框，可分层选择子对象重排，父子不能同次选；保留父级描边，无需先解组。软件保留身份/数据/Source/父级，只应用几何。重排期间无关人改合并，正文或字体变化自动重测，几何冲突保留当前稿。group/ungroup在母版修改一层共同父级关系，需父级结构授权，保持成员身份与画面几何；已知成员直接使用句柄，无需模拟UI先选组。普通组默认自由，复杂组件与共同效果不强拆。targets用对象句柄；intent.kind=columns将同一正文父级内对象编入分栏，可用columns按这些句柄分列、ratios设列宽、gap设间距。软件保留对象身份、内容和人工样式，准备布局及正式事务，一次撤销。对齐与分布复用世界坐标、父级逆变换和锁定规则，无需逐个计算frame。',
    inputSchema: objectLayoutInputSchema, manual: { label: '布局与组合', group: 'edit', targetKinds: ['course-instance'] } },
  { capability: 'write', effect: 'document-edit', exposure: 'direct', family: 'layout', supports: context => hasRunWrite(context, ['course-instance'], 'course-v10'),
    targets: (input, resolver) => { const resolved = input.targets.map(target => resolver.resolveHandle(target)); return resolved.every(value => value !== undefined) ? resolved : undefined },
    handler: (context, input) => context.mutate({ name: 'object.layout', input }) }),
  registerCanonical({ name: 'teacher.ensure', description: '为已观察页面创建同源导航组件。placement=content可插入directory/top/side/progress内容导航；默认placement=global复用或创建整课控制台。presentation选择呈现，位置/当前章节/动作沿同一正式服务，绑定和合法禁用由软件处理。全局层需要整课授权，内容导航只需要页面插入权限。一次事务可撤销，参数可编辑。',
    inputSchema: teacherEnsureInputSchema, manual: { label: '准备全局控制台', group: 'edit', targetKinds: ['course-surface'] } },
  { capability: 'write', effect: 'document-edit', family: 'navigation', supports: context => hasRunWrite(context, ['course-surface'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'teacher.ensure', input }) }),
  registerCanonical({ name: 'object.compose', description: componentComposeDescription,
    inputSchema: componentComposeInputSchema, manual: { label: '围绕对象编辑', group: 'edit', targetKinds: ['course-instance'] } },
  { capability: 'write', effect: 'document-edit', family: 'content', exposure: 'direct',
    supports: context => hasRunWrite(context, ['course-instance'], 'course-v10'), targets: handleToolTarget,
    handler: (context, input) => context.mutate({ name: 'object.compose', input }) }),
] as const
export const projectApplyTool = projectFileRegistrations.find(tool => tool.name === 'project.apply')!
export const canonicalToolRegistrations = [...canonicalMutationTools]
export function canonicalToolRegistration(name: string) { return canonicalToolRegistrations.find(tool => tool.name === name) }
type CallSchemas<T extends readonly { callSchema: z.ZodType }[]> = { [Index in keyof T]: T[Index]['callSchema'] }
const mutationSchemas = canonicalMutationTools.map(tool => tool.callSchema) as unknown as CallSchemas<typeof canonicalMutationTools>
export const mutationCallSchema = z.discriminatedUnion('name', mutationSchemas)
export type MutationCall = z.infer<typeof mutationCallSchema>
export const batchMutationCallSchema = mutationCallSchema
export type BatchMutationCall = z.infer<typeof batchMutationCallSchema>
function inputAccepts(schema: z.ZodType, key: string): boolean {
  if (schema instanceof z.ZodObject) return key in schema.shape
  if (schema instanceof z.ZodUnion) return schema.options.some(option => inputAccepts(option as z.ZodType, key))
  return false
}
/** Expand only fields owned by the selected canonical parser; paths and plural targets keep their meaning. */
function batchSchema(operation: z.ZodType<MutationCall>) {
  return z.object({ target: target.optional(), dependsOn: contentDependenciesSchema,
    operations: z.array(z.object({ name: z.string(), input: z.record(z.string(), z.unknown()) }).strict()).min(1),
  }).strict().transform((input, context) => {
    const expanded = { operations: input.operations.map(call => {
    const schema = canonicalToolRegistration(call.name)?.inputSchema
    if (!schema) return call
    const fields = { ...call.input }
    if (input.target !== undefined && !Object.hasOwn(fields, 'target') && !Object.hasOwn(fields, 'path')
      && inputAccepts(schema, 'target') && !inputAccepts(schema, 'targets')) fields.target = input.target
    if (input.dependsOn !== undefined && inputAccepts(schema, 'dependsOn')) {
      // Invalid item dependencies still reach the canonical parser unchanged.
      if (fields.dependsOn === undefined || Array.isArray(fields.dependsOn))
        fields.dependsOn = [...new Set([...input.dependsOn, ...(fields.dependsOn as unknown[] | undefined ?? [])])]
    }
    return { ...call, input: fields }
    }) }
    const parsed = z.object({ operations: z.array(operation).min(1) }).strict().safeParse(expanded)
    if (!parsed.success) { for (const issue of parsed.error.issues) context.addIssue({ ...issue }); return z.NEVER }
    return parsed.data
  })
}
export const batchInputSchema = batchSchema(batchMutationCallSchema)
const batchDescription = '同一文档多项普通编辑可用 batch；可给公共 target、dependsOn。项级target/path优先，targets数组不继承标量；公共依赖与支持dependsOn的项级依赖取并集，空数组不清除公共依赖。展开后每项仍按原工具合同、权限和观察事实规划，规划失败全部不提交；一次提交与撤销。目标沿本任务ACK续用，不逐对象重新遍历。单项正文直接调用 text.replace 可逐步显示生成内容。'
const batchEndDescription = '跨文档须分别调用。'

/** A run projects its batch from the same canonical mutation parsers. */
export function batchInputSchemaFor(mutationNames: readonly string[]): z.ZodType {
  const selected = mutationSchemas.filter(schema => mutationNames.includes(schema.shape.name.value))
  if (!selected.length) throw new Error('批量工具至少需要一项可用修改')
  const operation = selected.length === 1 ? selected[0] : z.union(selected as unknown as [z.ZodType, z.ZodType, ...z.ZodType[]])
  return batchSchema(operation as z.ZodType<MutationCall>)
}
export function mutationNamesIn(names: readonly string[]): string[] {
  return mutationSchemas.map(schema => schema.shape.name.value).filter(name => names.includes(name))
}
export function toolEffectNames(call: ModelToolCall): string[] {
  if (call.name !== 'batch') return registeredEffectNames(toolRegistrations, call)
  const parsed = batchInputSchema.safeParse(call.input)
  if (!parsed.success) return registeredEffectNames(toolRegistrations, { name: 'text.replace', input: {} })
  return [...new Set(parsed.data.operations.flatMap(operation => registeredEffectNames(toolRegistrations, operation)))]
}
/** Resolve captured targets for diagnostics/recovery; permissions and final CAS stay in the Gateway. */
export async function toolEffectTargets(call: ModelToolCall, resolver: ToolTargetResolver): Promise<ResolvedToolTarget[] | undefined> {
  const parsed = call.name === 'batch' ? batchInputSchema.safeParse(call.input) : null
  if (parsed && !parsed.success) return undefined
  const calls = parsed?.success ? parsed.data.operations : [call]
  const targets: ResolvedToolTarget[] = []
  for (const operation of calls) {
    const registration = toolRegistration(operation.name)
    if (!registration) return undefined
    try {
      const resolved = await registration.targets(operation.input, resolver)
      if (!resolved) return undefined
      targets.push(...resolved)
    } catch { return undefined }
  }
  return targets
}
/** Model discovery is a run projection; it never changes the canonical MCP catalog. */
export function selectRunToolNames(scopes: readonly RunToolScope[], options: { standaloneImage?: boolean; projectFiles?: 'read' | 'write' } = {},
  context: ToolSupportContext = {}): string[] {
  const frozenContext = { ...context, scopes, standaloneImage: options.standaloneImage, projectFilesAccess: options.projectFiles }
  return toolCatalog.filter(tool => tool.supports(frozenContext)).map(tool => tool.name)
}
/** Authoring uses project files; other tasks keep the canonical editing catalog. */
export function isCourseAuthoringTool(name: string): boolean {
  return toolRegistration(name)?.supports({ courseAuthoring: true }) ?? false
}
export const toolFamilyDescriptions: Record<ToolFamily, string> = {
  content: '组件专业内容与文档正文', layout: '组件属性与表面布局', navigation: '页面、表面、状态与位置结构',
  interaction: '交互规则、输入题和答案', media: '图片、视频、声音与图像生成', build: '文档导出',
  jobs: '受限计算、子任务协作与作业状态、等待、日志和取消', office: 'Word、Excel、PowerPoint 原格式内容创建、读取和局部编辑；软件组装与保存',
  external: '公开网页搜索与读取、已授权外部 MCP 工具和资源；配置及调用权限以真实回执为准',
}
/** Describe connected registered capabilities; execution still enforces the run's frozen grant. */
export function describeToolFamily(family: ToolFamily, allowedNames: readonly string[], _scopes: readonly RunToolScope[] = []): string {
  const names = allowedNames.filter(name => toolRegistration(name)?.family === family)
  const collaboration = family === 'jobs' && names.includes('delegate.agent')
    ? ' 能独立交付、可与主线重叠的工作优先尽早用 delegate.agent；父任务继续独立主线并审阅采用封存成果。单步或强依赖修改直接完成。' : ''
  return `${toolFamilyDescriptions[family]}。可用工具：${names.join('、')}。${collaboration}具体参数见已加载的工具定义，所需正文、Source与共享API可直接按实际路径读取。`
}
export function familyOfTool(name: string): ToolFamily | null { return toolRegistration(name)?.family ?? null }
export type InitialToolProfile = TaskCapabilityProfile | 'text' | 'content-edit' | 'glx-page'
const glxFamilies = new Set<ToolFamily>(['content', 'layout', 'navigation', 'interaction', 'build'])
const glxCatalogNames = new Set(['course.createFromHtml'])
// Host-bound pages start with their current project paths, semantic edits and
// preview. Specialized native parameters remain discoverable by exact name;
// they are not repeated in every independent page worker's first request.
const glxPageInitialTools = new Set(['project.list', 'project.read', 'project.apply', 'object.compose', 'asset.search', 'asset.use'])
/** Classification of registered capabilities, never of a user's words or of permission. */
export function toolCapabilityProfile(name: string): TaskCapabilityProfile {
  const registration = toolRegistration(name)
  if (registration?.family === 'office') return 'office'
  if (registration?.family && glxFamilies.has(registration.family) || glxCatalogNames.has(name)
    || canonicalMutationTools.some(tool => tool.name === name && 'family' in tool && tool.family === 'media')) return 'glx'
  return 'general'
}
export function familyCapabilityProfile(family: ToolFamily): TaskCapabilityProfile {
  return family === 'office' ? 'office' : glxFamilies.has(family) ? 'glx' : 'general'
}
export function isFocusedToolProfile(profile: InitialToolProfile): boolean {
  return profile === 'text' || profile === 'content-edit'
}
/** Engine and MCP supply their own connected host tools, outside the document catalog. */
export function initialHostToolVisible(name: string, profile: InitialToolProfile): boolean {
  if (name === 'file.versions' || name === 'file.archive') return false
  if (isFocusedToolProfile(profile) && (name === 'workflow' || isAgentFileTool(name))) return name === 'file.read'
  const capability = toolCapabilityProfile(name)
  return capability === 'general' || capability === profile
}
export function visibleRunToolNames(allowed: readonly string[], loadedFamilies: ReadonlySet<ToolFamily>, profile: InitialToolProfile = 'general', loadedNames: ReadonlySet<string> = new Set()): string[] {
  const core = new Set(['read', 'inspect', 'listChildren', 'text.replace', 'text.format', 'html.update', 'batch', 'file.save', 'object.compose',
    ...(profile === 'content-edit' ? ['project.read', 'project.apply'] : [])])
  const direct = allowed.filter(name => {
    if (name === 'batch') return false
    const registration = toolRegistration(name)
    const exposure = registration && 'exposure' in registration ? registration.exposure : undefined
    if (!registration) return false
    if (loadedNames.has(name) || registration.family && loadedFamilies.has(registration.family)) return true
    const capabilityProfile = toolCapabilityProfile(name)
    if (capabilityProfile === 'office') return profile === 'office'
    if (capabilityProfile === 'glx' && profile === 'glx-page') return glxPageInitialTools.has(name)
    if (capabilityProfile === 'glx') return profile === 'glx'
      ? exposure === 'direct' || !registration.family && exposure !== 'deferred' : isFocusedToolProfile(profile) && core.has(name)
    if (isFocusedToolProfile(profile)) return core.has(name) || name === 'delegate.agent' || name === 'delegate.read' || name === 'job.wait'
    if (registration.family === 'jobs' || registration.family === 'external') return true
    return core.has(name) || !registration.family && exposure !== 'deferred' || exposure === 'direct'
  })
  const canBatch = allowed.includes('batch') && mutationNamesIn(direct).length > 0
  return allowed.filter(name => direct.includes(name) || name === 'batch' && canBatch)
}
const page = { target, state: z.string().min(1).nullable().optional().describe('页面或对象的展示状态名称或身份；null读取母版。返回句柄固定此状态，不改变编辑器选择。'), cursor: z.string().min(1).optional(), limit: z.number().int().min(1).optional() }
const readableKinds: ToolDefinition['manual']['targetKinds'] = ['document', 'markdown-range', 'html-author-field', 'course-instance', 'text-selection', 'course-surface', 'course-asset']
/** These callbacks bind the existing Gateway readers, service owners and single batch transaction. */
export interface GatewayToolHandlers {
  readTarget(name: 'read' | 'inspect' | 'listChildren', input: { target: string; detail?: 'semantic' | 'object'; state?: string | null; cursor?: string; limit?: number }): Promise<ToolResult>
  readRecipes(): Promise<ToolResult>
  inspectRemix(input: { target: string; scope?: 'course' }): Promise<ToolResult>
  readSkill(input: unknown): Promise<ToolResult>
  listSkills(input: unknown): Promise<ToolResult>
  observe(input: unknown): Promise<ToolResult>
  deliverDocument(name: 'file.save' | 'document.export', input: unknown): Promise<ToolResult>
  batch(operations: BatchMutationCall[]): Promise<ToolResult>
}
const registerGateway = toolRegistrationFor<GatewayToolHandlers>()
export const gatewayToolRegistrations = [
  registerGateway({ name: 'course.recipes', description: '读取现有教学配方及各正文槽位的名称、说明和默认示例；与人工界面共用同一目录。', inputSchema: z.object({}).strict(), manual: { label: '教学配方目录', group: 'read', targetKinds: ['document'] } },
    { capability: 'read', effect: null, family: 'content', supports: context => hasRunDocument(context, 'course-v10'), targets: () => [],
      handler: context => context.readRecipes() }),
  registerGateway({ name: 'surface.remix.inspect', description: '用文档或页面 target 和 scope=course 一次读取全课原生文字和可定位的网页正文，返回 target 与 fields 供 course.productivity 的 fields 请求填写。程序动态文字需用画布选区或 Source 工具。省略 scope 时读取单个参考页的正文槽位，用于 surface.remix 另建改写页。capacity 说明原框尺寸或原排版。', inputSchema: z.object({ target, scope: z.literal('course').optional() }).strict(), manual: { label: '读取参考文字字段', group: 'read', targetKinds: ['document', 'course-surface'] } },
    { capability: 'read', effect: null, family: 'content', supports: context => hasRunDocument(context, 'course-v10'), targets: handleToolTarget,
      handler: (context, input) => context.inspectRemix(input) }),
  registerGateway({ name: 'read', description: '直接读取已知目标的语义正文，省略detail不附工程目录或源码；detail=object显式读取完整目标属性。返回 data.target 对应本次读取的当前基线。nextCursor 续读仍配原调用的 target。本任务已回执的修改由软件续接既有目标，目标未改变、未冲突时不需为每次操作重读或刷新句柄；外部修改仍明确冲突。', inputSchema: z.object({ ...page, detail: z.enum(['semantic', 'object']).optional() }).strict(), manual: { label: '读取', group: 'read', targetKinds: readableKinds } },
    { capability: 'read', effect: null, supports: context => hasRunDocument(context), targets: handleToolTarget,
      handler: (context, input) => context.readTarget('read', input) }),
  registerGateway({ name: 'inspect', description: '读取目标类型、可用操作及小范围摘要；返回 data.target 对应本次读取的当前基线。本任务已回执的修改由软件续接既有目标，目标未改变、未冲突时不需逐对象重新遍历或刷新句柄；外部修改仍明确冲突。', inputSchema: z.object({ target, state: page.state }).strict(), manual: { label: '检查目标', group: 'read', targetKinds: readableKinds } },
    { capability: 'read', effect: null, supports: context => hasRunDocument(context), targets: handleToolTarget,
      handler: (context, input) => context.readTarget('inspect', input) }),
  registerGateway({ name: 'listChildren', description: '分页列出文档、表面或组件的直接子项，并取得短句柄；写权限仍按冻结目标逐项判定。', inputSchema: z.object(page).strict(), manual: { label: '列出子项', group: 'read', targetKinds: ['document', 'course-surface', 'course-instance'] } },
    { capability: 'read', effect: null, supports: context => hasRunDocument(context), targets: handleToolTarget,
      handler: (context, input) => context.readTarget('listChildren', input) }),
  registerGateway(skillReadTool(), { capability: 'read', effect: null, supports: context => context.skills !== false,
    targets: () => [], handler: (context, input) => context.readSkill(input) }),
  registerGateway(skillListTool, { capability: 'read', effect: null, supports: context => context.skills !== false,
    targets: () => [], handler: (context, input) => context.listSkills(input) }),
  registerGateway(viewObserveTool, { capability: 'read', effect: null, supports: context => context.observations !== false || context.htmlActions !== false,
    targets: (input, resolver) => 'target' in input ? handleToolTarget(input, resolver) : 'path' in input ? projectToolTarget(input, resolver) : [], handler: (context, input) => context.observe(input) }),
  ...documentDeliveryTools.map(tool => registerGateway(tool, {
    capability: 'save', effect: tool.name === 'file.save' ? 'document-save' : 'document-export', exposure: 'direct', family: tool.name === 'document.export' ? 'build' : null,
    supports: context => context.deliveries !== false && hasRunDelivery(context, tool.name === 'document.export' ? 'course-v10' : undefined),
    targets: handleToolTarget, handler: (context, input) => context.deliverDocument(tool.name, input),
  })),
  registerGateway({ name: 'batch', description: batchDescription + batchEndDescription, inputSchema: batchInputSchema, manual: { label: '批量修改', group: 'edit', targetKinds: ['markdown-range', 'html-author-field', 'course-instance', 'text-selection'] } },
    { capability: 'write', effect: 'document-edit', supports: context => canonicalMutationTools.some(tool => tool.supports(context)),
      targets: (input, resolver) => toolEffectTargets({ name: 'batch', input }, resolver), handler: (context, input) => context.batch(input.operations) }),
] as const
export function gatewayToolRegistration(name: string) { return gatewayToolRegistrations.find(tool => tool.name === name) }
/** One item owns each current tool's parser, support, effects, targets and actual owner handler. */
export const toolCatalog = [...hostToolCatalog, ...workbenchServiceToolCatalog, ...projectFileRegistrations, ...gatewayToolRegistrations, ...canonicalMutationTools,
  ...officeToolRegistrations, ...materialToolRegistrations, ...htmlActionToolRegistrations, ...viewActionToolRegistrations, viewCheckRegistration, hostArtifactSaveRegistration, pptxImportRegistration]
export const toolRegistrations = [...toolCatalog, ...agentFileRegistrations, ...programmaticToolRegistrations]
export function toolRegistration(name: string) { return toolRegistrations.find(tool => tool.name === name) }
/** Model and MCP schemas are projected from the actual canonical parsers. */
function compactSchemaUnions(schema: Record<string, any>): void {
  // Merge only disjoint literal-tagged variants with otherwise identical
  // constraints. Runtime Zod parsers and the accepted parameter set stay intact.
  for (const key of ['properties', 'patternProperties', '$defs', 'dependentSchemas'])
    for (const child of Object.values(schema[key] ?? {}))
      if (child && typeof child === 'object') compactSchemaUnions(child as Record<string, any>)
  for (const key of ['oneOf', 'anyOf', 'allOf', 'prefixItems']) for (const child of schema[key] ?? [])
    if (child && typeof child === 'object') compactSchemaUnions(child)
  for (const key of ['items', 'additionalProperties', 'unevaluatedProperties', 'not', 'if', 'then', 'else', 'contains', 'propertyNames'])
    if (schema[key] && typeof schema[key] === 'object') compactSchemaUnions(schema[key])
  for (const union of ['oneOf', 'anyOf']) {
    if (!Array.isArray(schema[union])) continue
    const groups = new Map<string, { discriminator: string; items: Record<string, any>[] }>()
    for (const variant of schema[union]) {
      if (variant.type !== 'object') continue
      for (const discriminator of ['type', 'kind']) {
        const value = variant.properties?.[discriminator]
        if (value?.type !== 'string' || typeof value.const !== 'string' || !variant.required?.includes(discriminator)
          || Object.keys(value).some(key => key !== 'type' && key !== 'const')) continue
        const shape = { ...variant, properties: { ...variant.properties, [discriminator]: { type: 'string' } } }
        const key = discriminator + JSON.stringify(shape), group = groups.get(key) ?? { discriminator, items: [] }
        group.items.push(variant); groups.set(key, group)
        break
      }
    }
    for (const { discriminator, items } of groups.values()) {
      const values = items.map(item => item.properties[discriminator].const)
      if (items.length < 2 || new Set(values).size !== values.length) continue
      const first = items[0]!
      first.properties[discriminator] = { type: 'string', enum: values }
      schema[union] = schema[union].filter((item: Record<string, any>) => item === first || !items.includes(item))
    }
  }
}
function describeInput(inputSchema: z.ZodType): Record<string, unknown> {
  const schema = z.toJSONSchema(inputSchema, { io: 'input', reused: 'ref' })
  compactSchemaUnions(schema)
  const variants = schema.oneOf ?? schema.anyOf
  const isObject = (value: unknown) => {
    if (!value || typeof value !== 'object') return false
    const variant = value as { type?: string; $ref?: string }
    if (variant.type === 'object') return true
    const name = variant.$ref?.startsWith('#/$defs/') ? variant.$ref.slice('#/$defs/'.length) : undefined
    return name !== undefined && schema.$defs?.[name]?.type === 'object'
  }
  if (schema.type === undefined && Array.isArray(variants)
    && variants.every(isObject)) schema.type = 'object'
  return schema
}
export function describeTools(names?: readonly string[], options?: { batchMutationNames: readonly string[]; compactBatch?: boolean }): ToolDefinition[] {
  return toolCatalog.filter(tool => !names || names.includes(tool.name)).map(tool => ({
    name: tool.name, description: tool.name === 'batch' ? batchDescription + '条目的 name 使用下列规范工具名，input 使用该工具定义的实际参数；执行时每项仍经规范解析器校验。' + batchEndDescription : tool.description,
    schema: tool.name === 'batch' ? {
      type: 'object', properties: { target: { type: 'string', description: '仅补充未提供target/path的标量目标项。' },
        dependsOn: { type: 'array', items: { type: 'string' }, description: '与支持依赖的项级dependsOn去重取并集。' }, operations: { type: 'array', minItems: 1, items: {
        type: 'object', properties: {
          name: { type: 'string', enum: options?.batchMutationNames ?? mutationNamesIn(toolCatalog.map(tool => tool.name)) },
          input: { type: 'object', additionalProperties: true, description: '对应 name 的规范工具输入。' },
        }, required: ['name', 'input'], additionalProperties: false,
      } } }, required: ['operations'], additionalProperties: false,
    } : describeInput(tool.inputSchema),
    manual: structuredClone(tool.manual),
  }))
}

const generalToolDescriptions: Readonly<Record<string, string>> = {
  'workflow': '复杂任务用action=start,plan:{shared?,materials?,tasks:[{name,task,after?,materials?,output?}]}；简单任务直接完成。name/after为业务任务名，materials点名必要已授权来源，output.path为交付相对文件，可声明JSON requiredKeys。软件生成图、来源冻结、依赖交接、等待、格式检查与保存，不手填内部身份或结果路径。task说明完整局部业务要求；共享约定用shared。status看真实回执；revise带plan/revision/reason调整未开始任务。失败检查可用revise/revision/reason和repairs:[{task:原业务名,check:{name,input}}]修正，软件只替代原回执已证明无副作用的失败检查，生成新身份并保留旧失败。已执行历史保留，写入与未知副作用不重放。高级图和旧预设可用describe detail=graph按需展开。工具披露不增加权限，运行结束、保存和成果合格分别判断。',
  'text.replace': '替换已授权文字字段或精确范围，保留范围外文字与已有富文本格式。使用宿主返回的可写 target；仅本任务明确提供默认文字目标时可省略。content 只填写要写入的正文，纯文本保持纯文本。',
  'text.format': '对已观察且获授权的文字范围设置明确提供的字符格式，保留原文和范围外格式。纯文本文件没有富文本格式；目标是否支持以及可写范围由原文档服务核验。',
  'batch': '把多项已加载的文档修改作为同一逻辑操作提交。operations[].name 使用当前公开的规范工具名，input 使用该工具的真实参数；每项仍由原解析器与文档权限校验，失败不扩大目标范围。',
  'listChildren': '分页读取已授权文档或对象的直接子项及短句柄；读取范围不增加写权限。',
  'file.open': '打开 Markdown、UTF-8 数据与源文件（含 JSON、CSV、代码和无后缀文件）或 HTML，取得正式文档句柄；保留当前未保存稿与 History，不执行源代码。其他文件格式按需展开对应能力。当前任务权限决定可否修改。',
  'file.create': '用 kind 和 content 新建并打开可编辑的未存稿，无需 name 或 path。磁盘空文件用 name。kind 可省略并由扩展名识别；markdown/html 无后缀时补标准后缀，text 适用普通 UTF-8 数据与源码。已有完整内容时用 file.write mode=create 写入保存。path 是父文件夹，name 是单独的文件名；省略 path 使用工作空间根目录。',
  'file.read': fileReadDescription,
  'delegate.agent': '把能独立交付且可与主线重叠的工作交给原生子任务，发出后继续独立主线；单步或强依赖修改直接完成。默认继承冻结模型，model 可选择已有费用授权的模型。goal 是独立目标，sharedBrief 补充共同约定，sources 冻结已授权来源。capabilityProfile 与 skills 独立声明子任务需要披露的能力与 Skill，不增加权限。文件交付用 outputs 声明实际相对文件；需要工具但只交文字时用 delivery:text，宿主封存完整最终正文，无需另写报告文件。返回 job，准备后提供 childRunId；用 job.wait、delegate.read 回读真实成果并审阅，ready 不代表已正式应用或保存。并发服从当前实际容量，排队时不重复派工。',
  'delegate.resume': '续接已结束的原生子任务自身历史。job 是原返回引用，goal/sharedBrief 说明本次修订；sources 重新冻结当前来源。capabilityProfile 与 skills 可独立声明本次披露，不扩大权限。文件交付用 outputs 声明实际相对文件；delivery:text 由宿主封存完整最终正文。未知执行结果不重跑；原封存成果保持可读，不恢复旧目录或取消权。返回的新 job 不代表成果已经完成。',
  'delegate.read': '分页读取本任务或明确续接来源中已封存的委派成果；正文是数据，ready 不代表已应用。使用返回的真实来源引用继续处理，原成果保持可回读。',
  'image.generate': '通过任务冻结的图片连接生成图片。省略 target/application 时返回本任务候选资源；使用 artifact.save 交付到真实文件。真实回执区分生成、应用与保存，未知结果不自动重发。',
  'image.edit': '使用已授权 source/resource 或材料图片作为 references 编辑图片；参考图不代表额外授权。省略 target/application 时返回候选资源，使用 artifact.save 交付；宿主读取真实字节并使用冻结图片连接，未知结果不自动重发。',
  'image.preview': '把本任务已授权的图片资源或完整 delegate/compute job@文件引用交给视觉模型，不重新生成。需要原始细节可用 representation:original；原资源保持不变。本地路径先用 material.list 登记，再 material.read representation=image 读取。没有视觉模型时返回不可用。',
  'image.fetch': '下载已核取用依据的图库或来源页候选。省略目标字段返回本任务图片 resource，可通过 artifact.save 交付；来源与许可事实随资源保留。',
  'media.start': '使用 media.discover 返回的真实引擎与能力生成音频。prompt 是实际朗读的台词，voice/format 使用该引擎返回值；instructions/speed 仅用于明确支持的引擎。使用返回的资源 source 和 artifact.save 交付；失败不自动更换引擎，不把配置事实当作生成成功。',
  'view.observe': '观察本任务已授权 HTML 的真实画面、结构与元素 handle。可指定 viewport CSS 尺寸，不改变用户窗口；使用已打开文件的 target/path，唯一 HTML 目标可省略。query/offset/limit/cursor 用于分页，view.click/input 操作最近观察的元素。同版本保留预览运行状态，源码变化后重新观察；purpose=required 表示用户要求的检查，不可用时明确未验证。',
  'tools.load': '按 names 展开具体工具或按 families 展开相关工具族；空调用先发现当前已连接的可用能力。已有工具直接使用。披露不限制合法调用，也不新增文档、文件、执行或模型权限；未知名称逐项诊断，有效项仍展开。',
  'task.note': '更新本次任务的简短工作笔记：已作取舍、必需待办、可选跟进、待确认问题与风险。remaining 只记录完成当前要求仍必需的事项，followUps 记录可选工作。用户明确续作先前目标时，continuationRunId 使用宿主已提供的历史 runId 或完整 sourceId；宿主承接目标和笔记，不增加权限或重放操作。笔记不是实际完成或保存的证明；只更新当前运行检查点，不改变用户原话、权限、文件与真实回执。',
}

// Keep complete single-file variants with their real constraints. The optional
// intent distinguishes ordinary edits from e.g. page creation and program.set.
const focusedProjectApply = z.union(projectFileToolSchemas['project.apply'].options.filter(({ shape }) =>
  'edits' in shape || 'content' in shape && shape.intent.isOptional()))

/** Project the same canonical parser for the current task; dispatch accepts the original schema. */
export function projectTaskToolDefinition<T extends { name: string; description: string; schema?: Record<string, unknown>; inputSchema?: Record<string, unknown> }>(
  tool: T, profile: TaskCapabilityProfile = 'general', explicitlyLoaded = false, initialProfile?: InitialToolProfile): T {
  if (explicitlyLoaded) return tool
  if (initialProfile === 'content-edit' && tool.name === 'project.apply') {
    const schema = describeInput(focusedProjectApply)
    return { ...tool, description: '修改 project.read 已读的单个工程路径，进入可撤销草稿。局改用 path 和 edits:[{old,new}]，old 须唯一，样式改动用 intent:"style"。整份内容用 content，采用已有来源用 from。批量、页面与其他操作用 tools.load({names:["project.apply"]}) 展开完整定义。',
      ...('schema' in tool ? { schema } : { inputSchema: schema }) }
  }
  if (profile === 'glx') return tool
  let schema: Record<string, unknown> | undefined
  if (tool.name === 'workflow') {
    schema = structuredClone(tool.inputSchema ?? tool.schema ?? {})
    if (Array.isArray(schema.anyOf)) schema.anyOf = schema.anyOf.filter((variant: any) => variant.properties?.preset?.const !== 'creation')
  }
  if (tool.name === 'delegate.agent') schema = describeInput(z.union([
    workbenchServiceSchemas['delegate.agent'].options[0].omit({ target: true }),
    workbenchServiceSchemas['delegate.agent'].options[1].omit({ target: true }),
  ]))
  if (tool.name === 'delegate.resume') schema = describeInput(z.union([
    workbenchServiceSchemas['delegate.resume'].options[0].omit({ target: true }),
    workbenchServiceSchemas['delegate.resume'].options[1].omit({ target: true }),
  ]))
  if (tool.name === 'file.create') schema = describeInput(z.union([sourceDraft, namedFile.extend({ kind: z.enum(['markdown', 'text', 'html']).optional() })]))
  if (tool.name === 'task.note') {
    schema = describeInput(taskNoteInputSchema.omit({ experienceFlow: true }))
    const properties = schema.properties as Record<string, any>
    properties.remaining.description = '达到用户当前要求仍必需的未完成事项；已完成时可更新为空数组。'
    properties.followUps.description = '当前要求之外的可选跟进，不阻止本次完成，也不作为完成证明。'
  }
  if (tool.name === 'tools.load') {
    schema = structuredClone(tool.inputSchema ?? tool.schema ?? {})
    const properties = schema.properties as Record<string, any> | undefined
    if (properties?.families?.items) properties.families.items = { type: 'string', description: '空 tools.load 返回的工具族名称。' }
  }
  return { ...tool, description: generalToolDescriptions[tool.name] ?? tool.description,
    ...(schema ? 'schema' in tool ? { schema } : { inputSchema: schema } : {}) }
}
