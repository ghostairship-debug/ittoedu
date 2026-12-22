import type { ModelJsonObject, ModelToolDefinition } from '../../shared/workbench/modelProvider'
import type { ModelToolCall } from '../../shared/workbench/tools'
import { MAX_VIEW_CHECK_STEPS } from '../../shared/workbench/viewObservation'

// Connection contract. Keep permissions, documents, history and capability data out of wire schemas.
const text = { type: 'string' }, number = { type: 'integer' }, bool = { type: 'boolean' }
const array = (items: ModelJsonObject) => ({ type: 'array', items })
const strings = array(text)
const choice = (...values: string[]) => ({ type: 'string', enum: values })
const fields = (properties: ModelJsonObject, ...required: string[]): ModelJsonObject =>
  ({ type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) })
const page = { offset: number, limit: number, cursor: text }
const location = { path: text, project: text, target: text }
const origin = { source: choice('workspace', 'project', 'material', 'skill', 'mcp', 'history', 'handoff', 'operation', 'jobs', 'artifact'), sourceId: text }
const read = { ...location, ...origin, ...page, view: choice('author', 'raw'), version: text,
  pages: fields({ from: number, to: number }, 'from', 'to'), representation: text, representationId: text }
const edit = { oldText: text, newText: text, range: fields({ from: number, to: number }, 'from', 'to') }
const dimensions = { width: number, height: number }
const preview = { ...location, viewport: fields(dimensions, 'width', 'height'), purpose: choice('required', 'diagnostic') }
const label = { label: text, role: text }
const job = { job: text, cancel: bool }
export const officeFileKinds = ['docx', 'xlsx', 'pptx'] as const
export const textFileKinds = ['html', 'markdown', 'text'] as const
const writeKinds = choice(...textFileKinds, 'glx-v2', ...officeFileKinds)
const definitions = [
  { name: 'file.list', description: '列工作区文件或授权来源。query 按名称过滤。工程用 project，附件用 source=material。', inputSchema:
    fields({ ...origin, path: text, project: text, query: text, ...page, refresh: bool, pages: read.pages, representation: text }) },
  { name: 'file.read', description: '读当前稿及未存手改。source=project 时用相对 path 读原件，或用 section 读工程结构，仅限 deck、canvas、bindings。detail=object 打开 Office 原件或接管文本文件并取得 target。path 或 target 读正文时 offset 从 0 起，和 limit 均按 UTF-16 计。续读将 nextCursor 传给 cursor，省略 offset。可取原件、历史原图。source=jobs 配 job 查进度，after=0 起取日志。source=artifact 配 sourceId 取成果。', inputSchema:
    fields({ ...read, query: text, refresh: bool, full: bool, maxChars: number, imageIndexes: array(number),
      section: choice('instructions', 'work', 'item', 'deck', 'canvas', 'bindings'), runId: text, itemId: text, field: text, messageId: text, textOffset: number,
      ticket: text, keys: array({ type: ['integer', 'string'] }), job: text, after: number, waitMs: number, detail: text }) },
  { name: 'file.grep', description: '搜索正文，返回同一视图内的匹配位置和上下文。', inputSchema:
    fields({ ...read, query: { anyOf: [text, strings] } }, 'query') },
  { name: 'file.write', description: 'create 仅新建。按 kind 或后缀新建空白 .glx、.docx、.xlsx、.pptx，省略 content 或传空串。文本须给 content，省略 path 和 name 建未命名稿，from 可指定副本来源。工程内用 source=project 和相对 path 新建原件，Office 原件的 from 可填工作区路径或计算成果的 source。Office 工具按 project:路径读写原件，工程工具负责排版。replace 用 content 替换当前稿。', inputSchema:
    fields({ ...location, source: choice('project', 'workspace'), mode: choice('create', 'replace'), kind: writeKinds,
      name: text, content: text, from: text, expectedVersion: text, prepareParent: bool }, 'mode') },
  { name: 'file.patch', description: '在同一版按 oldText 和 newText 精确修改，或用 edits 原子修改多处。重名时给原稿 UTF-16 范围。', inputSchema:
    fields({ ...location, source: choice('project', 'workspace'), expectedVersion: text, ...edit, edits: array(fields(edit, 'oldText', 'newText')) }) },
  { name: 'file.save', description: '保存当前稿。destination 另存，source 可指定已有成果。', inputSchema:
    fields({ target: text, destination: text, source: text }) },
  { name: 'document.export', description: '从当前工程导出成品，自动装配依赖。', inputSchema:
    fields({ target: text, destination: text, format: choice('html-offline', 'html-online', 'web-package'),
      options: fields({ readerProfile: choice('safe','enhanced') }) }) },
  { name: 'view.observe', description: '观察实际画面和状态，high 取全部元素，state 查状态，errors 读已记录的网页错误。', inputSchema:
    fields({ ...preview, ...page, query: text, detail: choice('auto', 'low', 'high', 'state', 'errors'),
      clip: fields({ x: number, y: number, ...dimensions }, 'x', 'y', 'width', 'height') }) },
  { name: 'view.check', description: `预览点击、输入，每次 1 至 ${MAX_VIEW_CHECK_STEPS} 步。用 label 和可选 role 定位。沿用上一观察且未指定新目标或尺寸时，首步可用 handle。`, inputSchema:
    fields({ ...preview, detail: choice('state'), steps: { type: 'array', minItems: 1, maxItems: MAX_VIEW_CHECK_STEPS,
      items: fields({ action: choice('click', 'input'), target: fields({ handle: text, ...label }),
        value: text, expect: fields({ text, ...label, value: text, locationId: text, stateId: { type: ['string', 'null'] } }) }, 'action', 'target') } }, 'steps') },
  { name: 'compute.run', description: '在受管环境运行 Python 代码或脚本。sources 填工作区文件路径，不接受 target 句柄。工程内文件路径填 projectSources。用 job 和 cancel 停止原作业。', inputSchema:
    fields({ ...job, code: text, script: text, dependencies: strings, project: text, projectSources: strings, sources: strings,
      inputArgs: bool, outputNames: strings }) },
  { name: 'local.run', description: '调用本机程序，参数逐项提供，需独立命令授权。可取消原作业。', inputSchema:
    fields({ ...job, command: text, args: strings, cwd: text, stdin: text, sources: strings, sourceVersion: choice('current', 'disk'), outputs: strings, timeoutMs: number }) },
  { name: 'ask_user', description: '需要用户作决定时提问，开放回答传空选项。', inputSchema:
    fields({ question: text, options: array(fields({ label: text, description: text, value: choice('automatic', 'stepwise') }, 'label')),
      multiple: bool, responseKind: choice('choice', 'free-text', 'confirm'), purpose: choice('advancement-mode'),
      currentDraft: array(fields({ target: text, label: text, candidateId: text }, 'target')) }, 'question', 'options') },
] as const satisfies readonly ModelToolDefinition[]

export type OrdinaryToolName = typeof definitions[number]['name']
export const ordinaryTools: readonly (ModelToolDefinition & { name: OrdinaryToolName })[] = definitions

/** Only the built-in conversation can hand its final reply to the host. */
export function withPageDelivery(tool: ModelToolDefinition): ModelToolDefinition {
  if (tool.name !== 'file.write') return tool
  return { ...tool, description: '完整独立网页可直接 create 指定 path，无需先列目录。交稿时用 finish=true，软件写盘、检查加载并直接回复。互动可同批接 view.check，按同一路径用 label、expect 和 detail=state 验证关键操作。' + tool.description,
    inputSchema: fields({ ...tool.inputSchema.properties as ModelJsonObject, finish: bool }, 'mode') }
}
// Fixed connection variants. Managed agents use their native network and image services.
const webSource = choice(...origin.source.enum, 'web')
const search = { name: 'file.grep', description: '搜索正文。仅 source=web 把 query 交给联网搜索连接，返回可引用的网页来源。',
  inputSchema: fields({ ...read, source: webSource, query: { anyOf: [text, strings] } }, 'query') } as const
const openWeb = { name: 'file.read', description: definitions[1].description + ' source=web 按 url 或 sourceId 读取公开网页。',
  inputSchema: fields({ ...definitions[1].inputSchema.properties as ModelJsonObject, source: webSource, url: text }) } as const
const createImage = { name: 'file.write', description: definitions[3].description +
  ' 只在需要外部图片服务时用 mode=create、kind=image、prompt，可给 references 改图。返回候选，按原图片连接计费，另用 file.save 保存。',
  inputSchema: fields({ ...definitions[3].inputSchema.properties as ModelJsonObject,
    kind: choice(...writeKinds.enum, 'image'), prompt: text, references: strings }, 'mode') } as const

export function supportsOrdinaryExternal(definition: ModelToolDefinition): boolean {
  const properties = definition.inputSchema.properties as Record<string, { enum?: string[] }> | undefined
  if (definition.name === 'file.write') return properties?.kind?.enum?.includes('image') === true
  return (definition.name === 'file.read' || definition.name === 'file.grep') && properties?.source?.enum?.includes('web') === true
}

export function connectedOrdinaryTools(services: { web?: boolean; images?: boolean }) {
  return ordinaryTools.map(tool => {
    if (services.web && tool.name === 'file.grep') return search
    if (services.web && tool.name === 'file.read') return openWeb
    if (services.images && tool.name === 'file.write') return createImage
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
