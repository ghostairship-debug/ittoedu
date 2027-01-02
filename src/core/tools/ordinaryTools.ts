import type { ModelJsonObject, ModelToolDefinition } from '../../shared/workbench/modelProvider'
import type { ModelToolCall } from '../../shared/workbench/tools'
import { MAX_VIEW_CHECK_STEPS } from '../../shared/workbench/viewObservation'
import { viewActionFrames, viewCheckSteps, viewInspect } from './ViewActionTools'

// Connection contract. Keep permissions, documents, history and capability data out of wire schemas.
const text = { type: 'string' }, number = { type: 'integer' }, bool = { type: 'boolean' }
const array = (items: ModelJsonObject) => ({ type: 'array', items })
const strings = array(text)
const choice = (...values: string[]) => ({ type: 'string', enum: values })
const fields = (properties: ModelJsonObject, ...required: string[]): ModelJsonObject =>
  ({ type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) })
const page = { offset: number, limit: number, cursor: text }
const location = { path: text, project: text, target: text }
const searchable = ['workspace', 'project', 'material', 'skill', 'mcp']
const origin = { source: choice(...searchable, 'history', 'handoff', 'operation', 'jobs', 'artifact'), sourceId: text }
const read = { ...location, ...origin, ...page, view: choice('author', 'raw'), version: text,
  pages: fields({ from: number, to: number }, 'from', 'to'), representation: text, representationId: text }
const edit = { oldText: text, newText: text, range: fields({ from: number, to: number }, 'from', 'to') }
const dimensions = { width: number, height: number }
const preview = { ...location, viewport: fields(dimensions, 'width', 'height'), purpose: choice('required', 'diagnostic') }
const checkDetail = choice('state', 'final')
// Keep the operation schema on view.check. Both delivery paths refer to it.
export const deliveryCheck = fields({ steps: array({ type: 'object' }), viewport: { type: 'object' }, frames: { type: 'object' },
  detail: checkDetail }, 'steps')
export const deliveryCheckHint = '可附 check，如 {steps:[{action:"click",target:{label:"开始"}}]}。按名操作默认只看末图，detail:"state" 只取状态。'
export const finishDeliveryHint = '交稿时可设 finish:true 并用 note 留说明，省略则可继续。'
export const pagePreviewChoices = ['desktop', 'mobile', 'both'] as const
const job = { job: text, cancel: { type: 'boolean', const: true } }
export const jobUsage = '查进度用 file.read({source:"jobs",job})。仅取消时单独传 job 和 cancel=true。'
export const officeFileKinds = ['docx', 'xlsx', 'pptx'] as const
export const textFileKinds = ['html', 'markdown', 'text'] as const
const writeKinds = choice(...textFileKinds, 'glx-v2', ...officeFileKinds)
export const singleHtmlImageHint = '单文件离线 HTML 传 inlineImages=true 并直接用相对路径引用已授权的工作空间图片，宿主自动内嵌，无需用 Python 编码 base64。'
const offlineHtmlHint = 'format="html-offline" 自动内嵌本地引用的 CSS、JS 和图片，生成可独立离线运行的单文件 HTML，无需用 Python 编写打包脚本。'
const movieHint = '视频用 mp4，动图用 gif（无声，startTime 起点秒数，loop 默认循环）。options.duration 必填秒数。交付失败只重试导出。'
const movieFields = { duration: { type: 'number' }, width: number, height: number, fps: number, audio: bool,
  startTime: { type: 'number' }, loop: bool }
const readHint = (managed: boolean) => '读当前稿含未存修改。读已打开的文档传 target，省略 source 和 path。工作区文本和 Office 传 path，detail=object 打开原件'
  + (managed ? '取 target' : '') + '。正文 offset 从 0 起，limit 按 UTF-16 计，续读用 cursor=nextCursor。'
  + (managed ? 'full、refresh 仅用于 ' : '') + 'source=project 按 path 读 GLX 工程文件，section 查结构。'
  + 'representation 用于 source=material。jobs 配 job 查进度，after=0 取日志。artifact 配 sourceId 取成果。'
const webReadHint = ' source=web 按 url 或 sourceId 读取公开网页。'
const definitions = [
  { name: 'file.list', description: '工作区根目录用 {}，子目录传 path。可传 query、limit、cursor。列作业用 source=jobs，GLX 工程用 source=project。pages、representation 用于 source=material。', inputSchema:
    fields({ source: choice(...searchable, 'jobs'), sourceId: text, path: text, project: text, query: text, ...page, refresh: bool, pages: read.pages, representation: text }) },
  { name: 'file.read', description: readHint(true), inputSchema:
    fields({ ...read, query: text, refresh: bool, full: bool, maxChars: number, imageIndexes: array(number),
      section: choice('instructions', 'work', 'item', 'deck', 'canvas', 'bindings'), runId: text, itemId: text, field: text, messageId: text, textOffset: number,
      ticket: text, keys: array({ type: ['integer', 'string'] }), job: text, after: number, waitMs: number, detail: text }) },
  { name: 'file.grep', description: '搜索正文，返回同一视图内的匹配位置和上下文。', inputSchema:
    fields({ ...read, source: choice(...searchable), query: { anyOf: [text, strings] } }, 'query') },
  { name: 'file.write', description: 'create 仅新建。文本正文用 content，省略 path 和 name 建未命名稿。网页副本可另传原网页整稿 target 作为 from。' + singleHtmlImageHint + '空白 GLX 或 Office 给 kind 或后缀，省略正文。GLX 内用 source=project 和相对路径，Office 可用 from 导入文件或计算成果。replace 替换当前稿。', inputSchema:
    fields({ ...location, source: choice('project', 'workspace'), mode: choice('create', 'replace'), kind: writeKinds,
      name: text, content: text, from: text, expectedVersion: text, prepareParent: bool, inlineImages: bool }, 'mode') },
  { name: 'file.patch', description: '在同一版按 oldText 和 newText 精确修改，或用 edits 原子修改多处。重名时给原稿 UTF-16 范围。', inputSchema:
    fields({ ...location, source: choice('project', 'workspace'), expectedVersion: text, inlineImages: bool, ...edit, edits: array(fields(edit, 'oldText', 'newText')),
      retry: text, omit: array(number) }) },
  { name: 'file.save', description: '用 target 保存文档，destination 另存。source 仅接受工具返回的成果引用，不能填文件路径。', inputSchema:
    fields({ target: text, destination: text, source: text }) },
  { name: 'document.export', description: movieHint + 'GLX 视频可指定起始页 options.pageId。' + offlineHtmlHint + '需保留相对文件时，独立 HTML 和 GLX 可用 web-package（网页包）。GLX 另支持 html-online。GLX 可用 options.scope.pageIds 指定交付顺序或用 programPath 交付单个网页程序。', inputSchema:
    fields({ target: text, destination: text, format: choice('html-offline', 'html-online', 'web-package', 'mp4', 'gif'),
      options: fields({ ...movieFields, pageId: text, readerProfile: choice('safe','enhanced'), scope: fields({ pageIds: strings, entryPageId: text, programPath: text,
        redirects: { type: 'object', additionalProperties: { type: ['string', 'null'] } } }) }) }) },
  { name: 'view.observe', description: '看布局用默认或 low。查状态用 detail=state，可加 query 按名称找控件，不截图。独立网页用 inspect 传视口 CSS 像素 {x,y} 或当前控件 {handle}，查看命中顺序、相邻元素、样式及可追溯源码。high 取视口内全部元素及高清原图，errors 读网页错误。', inputSchema:
    fields({ ...preview, ...page, query: text, inspect: viewInspect, detail: choice('auto', 'low', 'high', 'state', 'errors'),
      clip: fields({ x: number, y: number, ...dimensions }, 'x', 'y', 'width', 'height') }) },
  { name: 'view.check', description: `预览点击、输入、持续按键或鼠标/触摸拖动，1 至 ${MAX_VIEW_CHECK_STEPS} 步。持续动作默认看关键帧。detail=state 只取状态，final 中间步骤仅状态，末步保留画面及关键帧。优先完整 label，也可用唯一可见短名、可选 role，同名用 within 指定容器标题。仅第一步可改用当前 handle，此时省略页面目标和尺寸。后续步骤用 label。expect.text 短时等待新出现的完整可见文字。`, inputSchema:
    fields({ ...preview, detail: checkDetail, steps: viewCheckSteps }, 'steps') },
  { name: 'compute.run', description: '默认 Python，code 或 script 二选一。language=javascript 用 code 运行受限 JS/Wasm，readInput(name) 读字节，writeOutput(name, 文本或字节) 输出。sources 填工作区路径，不接受 target 句柄。工程文件填 projectSources。' + jobUsage, inputSchema:
    fields({ ...job, language: choice('python', 'javascript'), timeoutMs: number, code: text, script: text, dependencies: strings, project: text, projectSources: strings, sources: strings,
      inputArgs: bool, outputNames: strings }) },
  { name: 'local.run', description: '调用本机程序，参数逐项提供，需独立命令授权。' + jobUsage, inputSchema:
    fields({ ...job, command: text, args: strings, cwd: text, stdin: text, sources: strings, sourceVersion: choice('current', 'disk'), outputs: strings, timeoutMs: number }) },
  { name: 'ask_user', description: '需要用户作决定时提问，开放回答传空选项。', inputSchema:
    fields({ question: text, options: array(fields({ label: text, description: text, value: choice('automatic', 'stepwise') }, 'label')),
      multiple: bool, responseKind: choice('choice', 'free-text', 'confirm'), purpose: choice('advancement-mode'),
      currentDraft: array(fields({ target: text, label: text, candidateId: text }, 'target')) }, 'question', 'options') },
] as const satisfies readonly ModelToolDefinition[]

export type OrdinaryToolName = typeof definitions[number]['name']
export const ordinaryTools: readonly (ModelToolDefinition & { name: OrdinaryToolName })[] = definitions

export const standaloneHtmlExport: ModelToolDefinition = {
  name: 'document.export', description: '当前稿取 options.duration 秒，默认有声内容区。mp4 成片，playback-html 离线纯播放页（点击播停、隐藏时间轴、全屏），gif 无声动图（起点 startTime 秒，默认循环，1–50 fps）。CSS 选择器 stageSelector 取景、hideSelector 隐藏控件。沿用原 MP4 画面给 pictureFrom 相对路径，只保留前段加 keepUntil 秒。失败只补交付。' + offlineHtmlHint,
  inputSchema: fields({ target: text, destination: text, format: choice('html-offline', 'mp4', 'playback-html', 'gif'),
    options: fields({ ...movieFields, framing: choice('content', 'page'), stageSelector: text, hideSelector: text, pictureFrom: text, keepUntil: number,
      readerProfile: choice('safe', 'enhanced') }) }),
}

/** 交互内容创作 adds optional sampling to the same preview action. */
export function withInteractiveCreation(tool: ModelToolDefinition): ModelToolDefinition {
  if (tool.name !== 'view.check') return tool
  return { ...tool, description: tool.description +
    ' 多步默认留末图和手势关键帧，逐步留图用 all。末步 frames 可给松开后观察时长 durationMs、裁剪 clip，取前中后画面。迟到反馈用 view.observe 补看，无需重复输入。',
    inputSchema: fields({ ...tool.inputSchema.properties as ModelJsonObject,
      detail: choice('state', 'final', 'all'), frames: viewActionFrames }, 'steps') }
}

/** Only the built-in conversation can hand its final reply to the host. */
export function withPageDelivery(tool: ModelToolDefinition, canExport = false, interactive = false): ModelToolDefinition {
  if (tool.name === 'file.read') {
    // Handoff and operation tickets are managed-only. GLX reads already use the current snapshot and page by offset.
    const { ticket, runId, itemId, field, messageId, textOffset, full, refresh, ...properties } = tool.inputSchema.properties as ModelJsonObject
    const web = supportsOrdinaryExternal(tool)
    return { ...tool, description: readHint(false) + (web ? webReadHint : '') + ' 历史记录用 source=history 配 sourceId。',
      inputSchema: fields({ ...properties, source: choice(...searchable, 'history', 'jobs', 'artifact', ...(web ? ['web'] : [])),
        section: choice('deck', 'canvas', 'bindings') }) }
  }
  if (tool.name !== 'file.write') return tool
  return { ...tool, description: '新建文本也可只给 mode=create、path 和 original:true，下一轮无工具交原文。' +
    (canExport ? '要另交离线单页，在最后一批新建的 HTML 入口或唯一新入口的关联文件上给一次 destination（另一 .html 路径），宿主随稿内嵌依赖。重交同一入口可改用 reuseDestination:true，沿用本次唯一成功目标。' : '') +
    (canExport && interactive ? '随 destination ' + deliveryCheckHint : '') +
    finishDeliveryHint + '复制当前稿传 from 相对路径与目标 path，省略 content。新网页自动试运行。' +
    (interactive ? '需看装配后的画面可随新稿给 preview，both 看桌面和手机。' : '') + tool.description,
    inputSchema: fields({ ...tool.inputSchema.properties as ModelJsonObject, original: bool, finish: bool, note: text,
      ...(interactive && { preview: choice(...pagePreviewChoices) }),
      ...(canExport && { destination: text, reuseDestination: bool, ...(interactive && { check: deliveryCheck }) }) }, 'mode') }
}
// Fixed connection variants. Managed agents use their native network and image services.
const webSource = choice(...origin.source.enum, 'web')
const search = { name: 'file.grep', description: '搜索正文。仅 source=web 把 query 交给联网搜索连接，返回可引用的网页来源。',
  inputSchema: fields({ ...read, source: choice(...searchable, 'web'), query: { anyOf: [text, strings] } }, 'query') } as const
const openWeb = { name: 'file.read', description: definitions[1].description + webReadHint,
  inputSchema: fields({ ...definitions[1].inputSchema.properties as ModelJsonObject, source: webSource, url: text }) } as const
function createImage(generate: boolean, edit: boolean) {
  return { name: 'file.write', description: definitions[3].description +
  ' 图片服务用 mode=create、kind=image、prompt' + (generate ? ' 可生成原创插画' : '') +
  (edit ? '，改图需 references' : '') + '。按图片连接计费。网页中直接引用结果的 htmlSource，自动内嵌。单独存图用 file.save。',
  inputSchema: fields({ ...definitions[3].inputSchema.properties as ModelJsonObject,
    kind: choice(...writeKinds.enum, 'image'), prompt: text, ...(edit && { references: strings }) }, 'mode') } as const
}

export function supportsOrdinaryExternal(definition: ModelToolDefinition): boolean {
  const properties = definition.inputSchema.properties as Record<string, { enum?: string[] }> | undefined
  if (definition.name === 'file.write') return properties?.kind?.enum?.includes('image') === true
  return (definition.name === 'file.read' || definition.name === 'file.grep') && properties?.source?.enum?.includes('web') === true
}

export function connectedOrdinaryTools(services: { web?: boolean; images?: boolean; editImages?: boolean }) {
  const edit = services.editImages ?? services.images
  return ordinaryTools.map(tool => {
    if (services.web && tool.name === 'file.grep') return search
    if (services.web && tool.name === 'file.read') return openWeb
    if ((services.images || edit) && tool.name === 'file.write') return createImage(!!services.images, !!edit)
    return tool
  })
}

export const isOrdinaryTool = (name: string): name is OrdinaryToolName => ordinaryTools.some(item => item.name === name)
export type OrdinaryRoute = 'file' | 'gateway' | 'question'
export function ordinaryToolRoute(name: string, input?: unknown): OrdinaryRoute | undefined {
  if (!isOrdinaryTool(name)) return
  if (name === 'ask_user') return 'question'
  if (!name.startsWith('file.') || name === 'file.save') return 'gateway'
  if (input && typeof input === 'object' && ('project' in input || 'target' in input || 'source' in input && input.source !== 'workspace')) return 'gateway'
  return 'file'
}

export function ordinaryToolCapability(name: string): 'read' | 'write' | 'save' | undefined {
  if (!isOrdinaryTool(name)) return
  if (name === 'file.save' || name === 'document.export') return 'save'
  return ['file.write', 'file.patch', 'compute.run', 'local.run'].includes(name) ? 'write' : 'read'
}

export function ordinaryToolEffect(name: string, input?: unknown): string | null {
  switch (name) {
    case 'file.patch': case 'file.write': return 'file-write'
    case 'file.save': return input && typeof input === 'object' && 'source' in input ? 'artifact-save' : 'document-save'
    case 'document.export': return 'document-export'
    case 'view.check': return 'html-preview-action'
    case 'compute.run': case 'local.run':
      if (input && typeof input === 'object' && 'cancel' in input && input.cancel === true) return 'job-cancel'
      return name === 'compute.run' ? 'compute-job' : 'delegation-job'
    default: return null
  }
}

export function ordinaryToolEffectNames(call: ModelToolCall): string[] {
  if (!isOrdinaryTool(call.name)) return [call.name]
  const effect = ordinaryToolEffect(call.name, call.input)
  if (!effect) return []
  const names = ordinaryTools.filter(t => ordinaryToolEffect(t.name, call.input) === effect).map(t => t.name)
  const aliases: Record<string, string[]> = {
    'file-write': ['file.create'], 'html-preview-action': ['html.click', 'html.input', 'view.click', 'view.input'],
    'artifact-save': ['artifact.save'], 'job-cancel': ['job.cancel'],
  }
  return [...names, ...aliases[effect] ?? [], 'effect:' + effect]
}
