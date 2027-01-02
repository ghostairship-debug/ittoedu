import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { parse } from 'acorn'
import { z } from 'zod'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { ImageContent } from '@earendil-works/pi-ai'
import { assertToolAdmitted, projectNodeTools, type GuolingToolProjection } from '../../../../core/tools/GuolingToolProjection'
import { correctAuthorPatch, PatchMismatch, type RejectedPatch } from '../../../../core/tools/patchCorrection'
import { UnmatchedPatchEdit } from '../../../../core/tools/textPatchMatch'
import { advanceAuthorSource, applySourceEdits, mergeCorrectedPatch, planSourceEdit } from '../../../../core/tools/sourceEdit'
import { documentDigest } from '../../../../core/documents/documentDigest'
import { javascriptKind } from '../../../../core/htmlImport/extractHtmlResources'
import { htmlBaseHref, readHtmlSourceDocument } from '../../../../shared/html/htmlSourceParser'
import { resolveHtmlBase, resolveRelative } from '../../../../shared/html/resourcePath'
import { normalizeWorkspacePath } from '../../../../shared/workspaceIdentity'
import { fileCapabilities } from '../../../../shared/workbench/sourceFileKind'
import type { ToolResult } from '../../../../shared/workbench/tools'
import type { TurnJournal } from './TurnJournal'
import type { ReadyAudio } from '../../../../shared/workbench/execution'
import type { DocumentSnapshot } from '../../../../shared/workbench/document'
import type { ModelJsonObject } from '../../../../shared/workbench/modelProvider'
import { localSoundCues, localSoundNotation } from '../../../../shared/workbench/localSoundCues'
import { nodeSchemas, produceModeGuide, type AuthorCheck } from './nodeSchemas'
import { mediaFileInput, wavDuration } from '../../admittedMediaResource'
import { packageBuiltinRuntime, stripBuiltinRuntime, usesPackage } from '../../htmlImport/packagedModules'
import { transcodeGeneratedImage } from '../../images/imageTranscode'
import { MediaSubmissionError, type MediaGenerateInput, type MediaStartResult } from '../../media/MediaCapabilityService'
import { contactSheetFrameBudget, stitchContactSheets } from '../contactSheet'
import { errorMessage, type BrainToolExecutor } from '../executors/types'
import { currentRecording, scopedArtifactParent, type SoundWriteReceipt } from '../HostArtifactDeliveryService'
import { readFilmAudio } from '../filmRead'
import { completeSoloAudio, timedAudioSources, type SoloAudio } from '../soloAudio'
import { authorFile, observedPatch, rememberFragment, type AuthorSession } from './AuthorSessionStore'
import { imageContent, imageUrl } from './GuolingStreamBridge'
import { authorizedFile, matchesCommit, projectPath, readSource, validateDeliveryPaths } from './HostDeliveryCoordinator'
import type { AuthorStep, Handoff, NativeAuthor, Produce, RecordedClip, SourceCommit, ThinHost, VisualReview } from './types'

export type { GuolingToolProjection, BrainToolExecutor }

const authorBrief = `你是作品的独立作者。按用户要求直接创作，保留当前稿里的手改。所有路径相对工程根目录。
用 write 写入文件，patch 局改。仅在交稿的最后一次调用设 write(done: true) 或 patch(done: true)。宿主负责保存和交付。
image 可生成或编辑图片。离线单页 HTML 导出时宿主自动内联并压缩本地图片。`
const moduleGuide = '已有稿使用 npm 裸模块，预览和离线导出会按需打包依赖，可沿用原导入。'
const checkGuide = '完成后会集中核查一次。请在最后一次 write 或 patch 随 done:true 附 check，一批选齐关键画面，省略时自动取样。'
const observeGuide = '只核查指定作品。集中查看所问时刻，按时间和位置报告白屏、截断、遮挡、错位或音画脱节等客观问题，区分未核实项。只回报结论，不改稿。'
export const AUTHOR_SYSTEM_PROMPT = `${authorBrief}
speak 支持批量配音，sound 提供配乐和音效。
纯代码动画必须按宿主统一时钟绘制：import { film } from 'guoling/film'; film(duration, (t, progress) => { ... })
若每一帧仅由 t 独立计算、无跨帧累计状态，可传 { renderMode: 'stateless' } 以启用跳帧与分段加速。
音轨使用 audio[src][data-at]，宿主补入本轮录音实长和类别。按实测秒数同步对白、口型和动作。绝不自写播放控件，宿主提供画面点播、暂停和底部自动隐藏时间轴。`

export const MAIN_SYSTEM_PROMPT = `直接答复，按需用 research 查资料。按当前稿保存或导出直接用 deliver，无需保存原稿时传 save:false。
创作和续改按 produce.workflow 选择预置流程，默认快速交稿，可同时指定导出。仅复看已有作品时用 review_visual。
凡新建或修改作品内容（含 HTML、动画、文本文件），直接调用 produce(action: 'create' | 'edit') 委派作者。作者自带已有稿的完整会话上下文，禁止委派前先 read 源码替作者找位置。明确指定 mode。${produceModeGuide}
作者没有主会话历史，依赖前文结论或资料时在 produce.instruction 简写依据及来源。离线单页 HTML 导出时宿主自动内联并压缩本地图片。
交接即结束，不在同批追加操作。只有还需额外答复时才设 needReply。`
const selectionBrief = '仅处理本次授权目标，选区已有 content 可直接用，保留人工修改。根据工具回执区分已改草稿、已保存和未应用。'

const { main_session: { read: mainRead, produce, deliver, review_visual },
  author: { read, patch, speak, sound, image }, visual_review: { observe } } = nodeSchemas

type Result = AgentToolResult<unknown>
type Edit = z.infer<typeof nodeSchemas.author_check.write | typeof nodeSchemas.author_check.patch>
// Pi converts thrown errors to plain text. Preserve typed rejections at both model boundaries.
export async function modelToolResult(run: () => Promise<Result>) {
  try { return await run() }
  catch (error) {
    if (!(error instanceof PatchMismatch)) throw error
    const receipt = error.receipt()
    return { ...result(receipt), isError: true, details: { receipt } }
  }
}
type AudioInput = MediaGenerateInput & Pick<RecordedClip, 'kind'>
export const result = (data: unknown, images: ImageContent[] = []): Result => ({
  content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }, ...images], details: {},
})

export function tool<T>(name: string, description: string, schema: z.ZodType<T>,
  run: (input: T, signal: AbortSignal, id: string) => Promise<Result> | Result,
  executionMode: 'parallel' | 'sequential' = 'sequential'): AgentTool<object, unknown> {
  const { $schema, ...parameters } = z.toJSONSchema(schema, { target: 'draft-7' })
  return { name, label: name, description, parameters, executionMode,
    async execute(id, raw, signal = new AbortController().signal) {
      signal.throwIfAborted()
      return run(schema.parse(raw), signal, id)
    } }
}

export function sourceChecks(name: string, source: string) {
  const syntaxErrors: string[] = []
  const assets = new Set<string>()
  function checkScript(code: string, sourceType: 'script' | 'module', label: string): void {
    try {
      parse(code, { ecmaVersion: 'latest', sourceType })
    } catch (error) {
      if (!(error instanceof SyntaxError)) return
      if (sourceType === 'script' && /\b(?:import|export)\b/.test(code))
        return checkScript(code, 'module', label)
      // Acorn includes the line and column in its SyntaxError message.
      syntaxErrors.push(label + ': ' + String(error))
    }
  }
  if (/\.m?js$/i.test(name)) checkScript(source, /\.mjs$/i.test(name) ? 'module' : 'script', name)
  else if (/\.html?$/i.test(name)) {
    const document = readHtmlSourceDocument(source)
    const base = resolveHtmlBase(path.posix.dirname(name), htmlBaseHref(document) ?? '')
    let script = 0
    const stack = [...document.childNodes].reverse()
    while (stack.length) {
      const node = stack.pop()!
      if (!('tagName' in node)) continue
      const tag = node.tagName
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]!)
      if (!['audio', 'img', 'script', 'link'].includes(tag)) continue
      const ref = node.attrs.find(a => a.name === (tag === 'link' ? 'href' : 'src'))?.value
      if (tag === 'script') {
        script++
        const kind = javascriptKind(node.attrs.find(a => a.name === 'type')?.value ?? null)
        if (ref === undefined && kind !== 'other') {
          const code = node.childNodes.map(child => 'value' in child ? child.value : '').join('')
          checkScript(code, kind, 'script #' + script)
        }
      }
      if (ref && base !== null && ref.trim() !== 'guoling/film') {
        const file = resolveRelative(base, ref)
        if (file) assets.add(file)
      }
    }
  }
  return { syntaxErrors, assets }
}

export function mediaKey(root: string, tool: string, name: string) {
  return tool + ':' + normalizeWorkspacePath(path.resolve(root, name))
}

// Version and request identity stay in the host journal, outside the model prompt.
function clipSummary({ version, requestDigest, kind, ...clip }: RecordedClip) {
  return clip
}

type Observation = z.infer<typeof nodeSchemas.author_repeat.observe>
function normalizeObservation({ from, ...p }: Observation) {
  const span = p.range && p.range[1]! - p.range[0]!
  return {
    times: p.times && [...new Set(p.times)].sort((a, b) => a - b),
    range: p.range as [number, number] | undefined,
    count: span && span > 0 ? Math.min(p.count ?? contactSheetFrameBudget(span), Math.ceil(span * (p.fps ?? 30)) + 1) : undefined,
    views: p.views && [...new Set(p.views)], region: p.region, width: p.width, height: p.height,
    duration: p.duration, fps: p.fps ?? 30, includeAudio: !!p.includeAudio,
  }
}

function sampleDraftTimes(duration: number) {
  const count = contactSheetFrameBudget(duration)
  return Array.from({ length: count }, (_, i) => duration * (i + 0.5) / count)
}

export class HostNodeTools {
  readonly systemPrompt: string
  readonly checkOnDelivery: boolean
  readonly tools: AgentTool<object, unknown>[]
  readonly projection: GuolingToolProjection
  readonly commits = new Map<string, SourceCommit>()
  readonly confirmed = new Map<string, SourceCommit>()
  readonly conflicts = new Map<string, string>()
  private readonly conflictTurns = new Map<string, number>()
  hasUnknownEffect = false
  observed = false
  observationsLeft = 1
  reviewComplete = false
  samples?: AuthorCheck
  private batchTurn = 0
  private readonly rejected = new Map<string, RejectedPatch & { turn: number }>()
  // Finalize asset checks after all sibling edits have settled.
  batchChecks?: Map<string, () => Promise<void>>
  private readonly editing = new Map<string, Promise<void>>()
  private readonly pendingFiles = new Map<string, AuthorSession['files'][string]>()
  beginMedia?: TurnJournal['beginMedia']
  private readonly mediaTasks: Promise<void>[] = []
  private readonly activeMedia = new Set<Promise<unknown>>()
  private audioProduced = false
  readonly mediaIssues: { target: string; message: string; unknown: boolean; rejected?: boolean }[] = []
  private readonly activeAssets = new Set<string>()
  private readonly inFlightImages = new Map<string, Promise<void>>()
  private readonly imageDependencies = new Map<string, string[]>()
  private readonly files: AuthorSession['files']
  private readonly mediaAliases: Record<string, string>
  private readonly draftOnly: boolean
  private readonly reservedDerivedPaths = new Set<string>()
  private readonly priorDrafts = new Map<string, SourceCommit>()

  constructor(private readonly host: ThinHost, private readonly runId: string,
    readonly node: 'main_session' | 'author' | 'visual_review' | 'worker' | 'final_reply', private readonly target?: string,
    session?: AuthorSession, options: Pick<Produce, 'mode' | 'mp4' | 'save'> & {
      allowOpenAgent?: boolean; native?: Pick<NativeAuthor, 'tools' | 'systemPrompt'>
      drafts?: Map<string, string>; observation?: VisualReview; priorCommits?: SourceCommit[]
      step?: AuthorStep; checkOnDelivery?: boolean
      referenceTools?: ThinHost['mainTools']
      reservedDerivedPaths?: string[]
    } = {},
    private readonly generatedImages = new Set<string>()) {
    this.checkOnDelivery = !!options.checkOnDelivery
    this.files = session?.files ?? {}
    this.mediaAliases = session ? session.mediaAliases ??= {} : {}
    for (const derived of options.reservedDerivedPaths ?? [])
      this.reservedDerivedPaths.add(normalizeWorkspacePath(projectPath(host.workspaceRoot, derived)))
    for (const commit of options.priorCommits ?? []) if (commit.untitled) this.priorDrafts.set(normalizeWorkspacePath(commit.path), commit)
    this.draftOnly = node === 'author' && options.save === false
    const simple = options.mode === 'html' && !options.mp4
    if (node === 'visual_review') {
      const rounds = options.observation?.rounds ?? 1
      this.observationsLeft = rounds === 'auto' ? Infinity : rounds
      this.systemPrompt = observeGuide + (rounds === 1 ? '只调用一次 observe。'
        : (rounds === 'auto' ? '用户明确授权多次查看。' : '用户允许最多查看 ' + rounds + ' 批。') + '只在证据不足时追加所需时刻，结论明确就停止。')
      this.tools = [this.reader(), tool('observe', '按用户关注的 times 秒或 range 起止秒集中抽帧。默认跟随注册舞台，按需可指定视口，region 按视口像素裁剪，includeAudio 返回音轨和能量。',
        observe, (p, s) => this.observe({ ...options.observation, ...(p.times || p.range ? { times: undefined, range: undefined } : {}), ...p }, s), 'parallel')]
    } else if (node === 'main_session') {
      const locked = host.lockedWorkflow
      const lockedAuthor = locked?.nodes.length === 1 ? locked.nodes[0].author : undefined
      const lockedHint = lockedAuthor ? `\n用户已锁定工作流「${locked!.name}」（${({ none: '快速不观察', single: '成稿核查一次', multi: '边做边看' })[lockedAuthor.observation]}）。由你理解意图决定本次动作（create/edit）、目标文件与形态（html/animation/project），或纯讨论直答；不要自行更改工作流。` : ''
      this.systemPrompt = (host.selectionOnly ? selectionBrief : host.readOnly
        ? '只读会话。按需读取或查资料。仅用户明确要求时核查画面，根据实际结果答复。' : MAIN_SYSTEM_PROMPT) + lockedHint
      this.tools = [...(host.selectionOnly ? [] : this.mainTools(!!options.allowOpenAgent)), ...this.extraMainTools()]
    } else if (node === 'final_reply') {
      this.systemPrompt = '依据宿主交付回执简短答复。准确说明已交付和缺失项。'
      this.tools = []
    } else if (options.native) {
      this.systemPrompt = options.native.systemPrompt
      this.tools = node === 'worker' || !options.native.tools.length ? options.native.tools
        : [...options.native.tools, ...options.referenceTools ?? host.mediaTools?.(runId) ?? []]
    } else if (node === 'worker') {
      this.systemPrompt = simple ? authorBrief : AUTHOR_SYSTEM_PROMPT
      this.tools = [this.reader(options.drafts)]
    } else {
      const step = options.step ?? { kind: 'draft' }
      if (step.kind === 'repair') {
        this.systemPrompt = '你是原作者。依据画面核查，按需 read。有明确问题才集中修复一次，每个相关文件一次 patch，最后一项传 done:true。保留手改，无问题直接结束。'
        let closed = false
        this.tools = [this.reader(), tool('patch', '集中修复本轮问题。匹配失败仅可用 retry 更正 failed 项的 old，保持 text 不变。', patch, async (p, signal, id) => {
          if (closed && !p.retry) return result('已提交本轮修复。')
          if (p.done) closed = true
          return this.edit(id, p, signal, true)
        }, 'parallel')]
      } else if (step.kind === 'report') {
        this.systemPrompt = observeGuide
        this.tools = [this.reader()]
      } else {
        this.systemPrompt = (simple ? authorBrief : AUTHOR_SYSTEM_PROMPT)
          + (step.kind === 'submit' ? '\n' + checkGuide : step.kind === 'refine' ? '\n可以分步写入、观察当前稿并按需修改。' : '')
        this.tools = [...this.authorTools(simple, step.kind === 'submit'), ...options.referenceTools ?? host.mediaTools?.(runId) ?? []]
      }
      if ('observations' in step && step.observations > 0) {
        this.observationsLeft = step.observations
        this.systemPrompt += '\n仅在需要新证据时用 observe，集中取样，问题已解决或不再有进展就停。'
          + (Number.isFinite(step.observations) ? '可查看 ' + step.observations + ' 批。' : '')
        this.tools.push(tool('observe', '按需查看当前入口最新稿的关键时刻、范围或网页视口 views。',
          nodeSchemas.author_repeat.observe, (p, s) => this.observe(p, s), 'parallel'))
      }
    }
    this.projection = projectNodeTools(this.tools.map(({ name, description, parameters }) =>
      ({ name, description, inputSchema: parameters as ModelJsonObject })), node === 'main_session' ? 'main-session'
        : node === 'visual_review' ? 'local-explore' : 'author')
  }

  // Each CLI turn gets its own queue. A handoff seals that turn.
  get brain(): BrainToolExecutor {
    let writes = Promise.resolve()
    const reads: Promise<Result>[] = []
    let transferred = false
    return {
      isSideEffectTool: name => !['read', 'inspect', 'observe', 'review_visual', 'research'].includes(name),
      execute: async (call, signal) => {
        assertToolAdmitted(this.projection, call.name)
        const selected = this.tools.find(t => t.name === call.name)!
        const execute = async () => {
          if (transferred) throw new Error('已交接')
          const response = await modelToolResult(() => selected.execute(call.callId, call.input, signal))
          if (response.terminate) transferred = true
          return response
        }
        try {
          const serial = selected.executionMode === 'sequential' || this.node === 'main_session' && this.host.selectionOnly
          const pending = serial && reads.length ? Promise.allSettled(reads.splice(0)).then(execute) : writes.then(execute)
          if (serial) writes = pending.then(() => {}, () => {})
          else if (this.node === 'main_session') reads.push(pending)
          const response = await pending
          return { text: response.content.filter(c => c.type === 'text').map(c => c.text).join('\n'),
            images: response.content.filter(c => c.type === 'image').map(c => ({ imageUrl: imageUrl(c) })),
            isError: response.isError, details: response.details }
        } catch (e) {
          signal.throwIfAborted()
          return { text: errorMessage(e), isError: true }
        }
      },
    }
  }

  nextTurn() {
    this.batchTurn++
  }

  commitReadBaselines() {
    for (const [name, file] of this.pendingFiles) this.files[name] = file
    this.pendingFiles.clear()
  }

  extraMainTools() {
    // The desktop owners already restrict selection handles and Office discovery
    // to readable targets. A plain read-only turn needs no question card.
    return (this.host.mainTools ?? []).filter(t => !this.host.readOnly || t.name === 'research'
      || ['office.inspect', 'file.read', 'context.read', 'tools.load'].includes(t.name)
      || this.host.selectionOnly && ['read', 'inspect', 'ask_user'].includes(t.name))
  }

  private referenceHint() {
    const index = this.host.documents.agentFiles?.referenceIndex
    return (this.host.attachments ? '附件用 from 填 attachmentId 或原名，长材料用 cursor 续读。同名工程文件用 ./ 路径。媒体随稿内嵌，局改沿用读到的短引用。' : '')
      + (index ? '随附创作参考只读，按需从 ' + JSON.stringify(index) + ' 开始读（from，start=0）。' : '')
  }

  private mainTools(allowOpenAgent: boolean) {
    const transfer = (handoff: Handoff): Result => {
      if (this.reviewComplete) throw new Error('本轮只读核查已结束，请直接报告结果。')
      if (handoff.action === 'visual_review') projectPath(this.host.workspaceRoot, handoff.from)
      else if (handoff.action !== 'open_task') validateDeliveryPaths(handoff, this.host.workspaceRoot)
      return { ...result('已交接'), details: { handoff }, terminate: true }
    }
    const reading = [
      tool('read', '只读目标信息、directory 目录或 start/end 局部字符范围。禁止委派前替作者读源码定位。' + this.referenceHint(),
        mainRead, (p, s) => this.read(p, s), 'parallel'),
      ...this.host.mediaTools?.(this.runId) ?? [],
      ...(this.host.workspaceRoot && this.host.canObserve !== false ? [
        tool('review_visual', '仅用户明确要求只读复看已有作品时调用一次。给作品路径和问题，可指定时刻、区域或音轨。不要用于创作或续改。', review_visual,
          p => transfer({ action: 'visual_review', ...p }))] : []),
    ]
    if (this.host.readOnly) return reading
    const locked = this.host.lockedWorkflow
    const lockedNode = locked?.nodes.length === 1 ? locked.nodes[0] : undefined
    const lockedAuthor = lockedNode?.author
    const lockProduce = !!lockedAuthor || (this.host.authorCanObserve ?? this.host.canObserve) === false
    const bindLocked = (p: Produce): Produce => {
      if (!lockedAuthor) return p
      const workflow = lockedAuthor.observation === 'none' ? 'create'
        : lockedAuthor.observation === 'single' ? 'create_review' : 'create_refine'
      return {
        ...p, workflow,
        ...(lockedAuthor.rounds !== undefined ? { rounds: lockedAuthor.rounds } : { rounds: undefined }),
        ...(lockedAuthor.reportOnly !== undefined ? { reportOnly: lockedAuthor.reportOnly } : { reportOnly: undefined }),
        ...(lockedAuthor.mode && !p.mode ? { mode: lockedAuthor.mode } : {}),
        ...(lockedNode?.deliver === false ? { save: false } : {}),
      }
    }
    return [...reading,
      tool('produce', '委托独立作者首创或续改。原稿和导出路径须分开。',
        lockProduce ? produce.omit({ workflow: true, rounds: true, reportOnly: true }) : produce, p => transfer(bindLocked(p))),
      tool('deliver', '原稿直接保存或导出，无需作者。', deliver, p => transfer({ action: 'deliver', ...p })),
      ...(allowOpenAgent ? [tool('open_task', '移交获准的开放任务。', z.strictObject({ instruction: z.string().min(1) }),
        p => transfer({ action: 'open_task', ...p }))] : []),
    ]
  }

  private reader(drafts?: Map<string, string>) {
    return tool('read', '读当前稿。from 默认入口，start/end 是从零开始的字符区间，find 查词，directory 列目录，audio 给起止秒查音轨与时间线索。' + this.referenceHint(),
      read, (p, s) => this.read(p, s, drafts), drafts ? 'sequential' : 'parallel')
  }

  private authorTools(simple: boolean, submit: boolean) {
    const schemas = submit ? nodeSchemas.author_check : nodeSchemas.author
    const editing = [
      this.reader(),
      tool('write', '写入指定文件的完整内容。已有稿未随上下文提供时先读，局改用 patch。', schemas.write, (p, s, id) => this.edit(id, p, s), 'parallel'),
      tool('patch', '用 changes 在同一稿件上按唯一 old 替换一处或多处。整组未提交时可按回执更正。', schemas.patch, (p, s, id) => this.edit(id, p, s), 'parallel'),
    ]
    const picture = tool('image', '生成图片，或用 references 中的工程内图片改图。后台受理返回路径和作业号，wait:true 等待图像。', image,
      ({ wait, ...p }, s) => this.mediaCall('image', p.to, p, !!wait || !!p.references?.length, s,
        (id, accepted) => this.image(p, s, id, accepted)), 'parallel')
    if (simple) return [...editing, picture]
    const engine = this.host.media?.authorSpeechEngine?.(this.runId)
    const soundEngine = this.host.media?.authorSoundEngine?.(this.runId)
      ?? (this.host.media?.usesCodexSound?.(this.runId) ? 'codex' : 'local')
    const soundGuide = soundEngine === 'codex'
      ? "默认使用 OpenAI Sound（generate_audio）生成 WAV。给路径 to，用自然语言 prompt 描述配乐或音效（风格、乐器、情绪、高潮点，配乐加 No vocals），传 durationSeconds（最多 180 秒）。显式传 engine: 'local' 才用本机合成。"
      : '本机生成 WAV，给文件路径 to。' + JSON.stringify(localSoundCues) + '\n' + localSoundNotation.sfx + '\n' + localSoundNotation.music
    const speechResult = (clips: RecordedClip[]) => {
      const totalSpeechSeconds = Math.round(clips.reduce((sum, clip) => sum + clip.durationSeconds, 0) * 100) / 100
      const data = clips.map((clip, i) => i === 0 ? { ...clip, totalSpeechSeconds } : clip)
      return { ...result(data.map(clipSummary)), details: { receipt: { kind: 'read', data } } }
    }
    const speechGuide = engine === 'codex'
      ? '默认在线使用 OpenAI Sound（Codex Sound）。text 只写台词（需明显笑声或叹气可在台词中加极短 [laughs]）。instructions 写该角色整体语气与节奏，绝不写性别、年龄、口音或音色描述，以免与声线冲突。同角色多句由宿主自动合批长录，保持音色连贯。voice 可选女1、男1、女2、男2，按需传 durationSeconds（单句含留白最多 170 秒）。'
      : engine === 'remote' ? '默认使用已配置的在线语音 API，按通道能力提供 instructions，省略 durationSeconds。' : ''
    return [...editing,
      tool('speak', '批量配音，每句给独立 WAV 路径 to、固定角色 role 和语言 language，返回实测秒数。支持多句并发合成。' + speechGuide
        + '不要猜测 voice 名称。通常省略 voice，传固定角色 role 和 language，由宿主自动分配不同声线。仅使用已明确列出的声线时才填 voice。'
        + '仅用户要求离线或未配置在线通道时使用本机 Kokoro，指定 engine:local 并省略 instructions 和 durationSeconds。',
        speak, ({ lines }, signal) => this.trackMedia('audio', async () => {
          const inputs = lines.map(({ to, text, ...options }): AudioInput =>
            ({ ...options, engine: options.engine ?? engine, prompt: text, kind: 'speech', format: 'wav' }))
          const ordered: (RecordedClip | undefined)[] = new Array(lines.length)
          const failures: { to: string; error: unknown }[] = []
          const { media } = this.host
          if (lines.length > 1 && media?.startSpeechBatch && inputs.every(input => input.engine === 'codex')) {
            const assets: (Awaited<ReturnType<HostNodeTools['newAsset']>> & { index: number })[] = []
            try {
              for (const [index, { to }] of lines.entries()) {
                ordered[index] = await this.recoveredAudio(to, inputs[index]!, signal)
                if (!ordered[index]) assets.push({ index, ...await this.reserveAudio(to, 'speak', signal) })
              }
              const pending = assets.map(a => inputs[a.index]!)
              const starts = pending.length ? await media.startSpeechBatch(this.runId, pending, { signal }) : []
              for (const [i, { index, file }] of assets.entries()) {
                try { ordered[index] = await this.finishAudio(file, inputs[index]!, starts[i]!, signal) }
                catch (error) { failures.push({ to: lines[index]!.to, error }) }
              }
            } catch (error) {
              const reserved = assets.length + ordered.filter(Boolean).length
              if (reserved < lines.length) failures.push({ to: lines[reserved]!.to, error })
              else for (const { index } of assets) failures.push({ to: lines[index]!.to, error })
            } finally { for (const asset of assets) asset.release() }
          } else {
            const parallel = inputs.every(input => input.engine && input.engine !== 'local')
            let cursor = 0
            await Promise.all(Array.from({ length: parallel ? Math.min(4, lines.length) : 1 }, async () => {
              while (cursor < lines.length) {
                const idx = cursor++, { to } = lines[idx]!
                try { ordered[idx] = await this.audio(to, inputs[idx]!, signal) }
                catch (error) {
                  failures.push({ to, error })
                  if (!parallel) break
                }
              }
            }))
          }
          const clips = ordered.filter((c): c is NonNullable<typeof c> => !!c)
          if (clips.length) this.audioProduced = true
          if (!failures.length) return speechResult(clips)
          const unknownFailures = failures.filter(f => f.error instanceof MediaSubmissionError && f.error.outcome === 'unknown')
          if (unknownFailures.length) return this.mediaFailure('speak', unknownFailures[0]!.error, unknownFailures[0]!.to,
            clips, unknownFailures.map(f => f.to))
          signal.throwIfAborted()
          return this.mediaFailure('speak', failures[0]!.error, failures[0]!.to, clips)
        }), 'parallel'),
      tool('sound', soundGuide,
        sound, ({ to, wait, ...input }, s) => this.mediaCall('sound', to, input, !!wait, s, async () => {
          const data = await this.audio(to, input, s)
          this.audioProduced = true
          return { ...result(clipSummary(data)), details: { receipt: { kind: 'read', data } } }
        }), 'parallel'),
      picture,
    ]
  }

  private trackMedia<T>(kind: 'audio' | 'image', run: () => Promise<T>): Promise<T> {
    const promise = run()
    const settled = promise.then(() => { if (kind === 'audio') this.audioProduced = true }, () => {})
    this.activeMedia.add(settled)
    void settled.finally(() => this.activeMedia.delete(settled))
    return promise
  }

  private async mediaCall(name: 'sound' | 'image', to: string, input: object, wait: boolean, signal: AbortSignal,
    generate: (id: string, accepted?: Promise<unknown>) => Promise<Result>) {
    const jobId = (name === 'image' && this.host.priorImages?.get(mediaKey(this.host.workspaceRoot, name, to))?.jobId) || randomUUID()
    const start = !wait && this.beginMedia
    const target = this.relative(to)
    const execute = (accepted?: Promise<unknown>) => this.trackMedia(name === 'sound' ? 'audio' : 'image', async () => {
      try {
        const result = await generate(jobId, accepted)
        const previous = this.mediaIssues.findIndex(issue => issue.rejected && issue.target === target)
        if (previous >= 0) this.mediaIssues.splice(previous, 1)
        return result
      } catch (error) {
        if (signal.aborted && !(error instanceof MediaSubmissionError)) error = new MediaSubmissionError('unknown', errorMessage(error))
        return this.mediaFailure(name, error, to)
      }
    })
    if (!start) return execute()
    const requestDigest = documentDigest(name === 'image' ? { ...input, referenceIds: [] } : input)
    const accepted = start({ jobId, path: target, requestDigest, status: 'in_progress' })
    // Register image dependencies synchronously, before awaiting the durable acknowledgement.
    const work = name === 'image' ? execute(accepted) : accepted.then(() => execute())
    const issue = (message: string, unknown: boolean, rejected = false) => {
      this.mediaIssues.push({ target, unknown, rejected, message: target + ' ' + message })
      this.hasUnknownEffect ||= unknown
    }
    this.mediaTasks.push(Promise.all([accepted, work]).then(async ([finish, value]) => {
      const receipt: ToolResult = (value.details as { receipt?: ToolResult }).receipt ??
        { kind: 'read', data: JSON.parse((value.content[0] as { text: string }).text) }
      if (receipt.kind === 'error') issue(receipt.message, receipt.code === 'tool-outcome-unknown', (value.details as { rejected?: boolean }).rejected)
      await finish(receipt)
    }).catch(error => issue(errorMessage(error), true)))
    await accepted
    return result({ status: 'in_progress', jobId, path: target })
  }

  private async waitMedia(signal: AbortSignal) {
    if (!this.mediaTasks.length && !this.activeMedia.size) return
    signal.throwIfAborted()
    const { promise: stopped, reject } = Promise.withResolvers<never>()
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (this.mediaTasks.length || this.activeMedia.size) {
        const tasks = [...this.mediaTasks, ...this.activeMedia]
        await Promise.race([Promise.all(tasks), stopped])
        if (this.mediaTasks.length === tasks.filter(t => this.mediaTasks.includes(t as Promise<void>)).length && !this.activeMedia.size) break
      }
    }
    finally { signal.removeEventListener('abort', abort) }
    signal.throwIfAborted()
  }

  async settleMedia(signal: AbortSignal) {
    const hadMedia = this.mediaTasks.length > 0 || this.activeMedia.size > 0 || this.audioProduced
    if (!hadMedia) return
    await this.waitMedia(signal)
    this.mediaTasks.length = 0
    this.audioProduced = false
    if (this.mediaIssues.length) return
    // HTML can precede the recording (sync or async), including a write in an earlier model turn.
    for (const [key, commit] of [...this.confirmed, ...this.commits]) {
      if (!/\.html?$/i.test(commit.path)) continue
      const name = this.relative(commit.path)
      const doc = await this.host.documents.internalAPI.read(commit.documentId)
      if (!matchesCommit(doc, commit)) throw new Error(name + ' 已变动，未覆盖手改，请核对媒体')
      const source = doc.model.source
      const { source: next, tags } = await this.completeAudio(name, source, signal)
      if (source === next) continue
      const operationId = randomUUID()
      signal.throwIfAborted()
      const applied = await this.host.documents.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch,
        actor: 'agent', runId: this.runId, operationId, baseRevision: doc.revision,
        mutation: { type: 'command', command: { type: 'markdown.replace', source: next } } })
      if ('message' in applied) throw new Error(applied.message)
      const updated = { ...commit, revision: applied.revision, operationId, unchanged: false, savedVersion: undefined,
        audioTags: tags.map(tag => next.slice(tag.from, tag.to)).slice(-8) }
      this.confirmed.delete(key)
      this.commits.set(key, updated)
      if (this.files[name]?.text === source) this.files[name] = authorFile(next, applied.revision)
      await this.host.onCommit?.(updated)
    }
  }

  private relative(file: string) {
    return path.relative(this.host.workspaceRoot, projectPath(this.host.workspaceRoot, file)).split(path.sep).join('/')
  }

  private baselineName(file: string) {
    if (process.platform !== 'win32' || this.files[file] || this.pendingFiles.has(file)) return file
    const key = normalizeWorkspacePath(file)
    return [...Object.keys(this.files), ...this.pendingFiles.keys()].find(name => normalizeWorkspacePath(name) === key) ?? file
  }

  // Read, diff, patch and fragment offsets all use this same view of a revision.
  private authorView(name: string, doc: DocumentSnapshot) {
    const html = /\.html?$/i.test(name)
    const stripped = html ? stripBuiltinRuntime(doc.model.source) : doc.model.source
    const view = html && this.host.attachments
      ? this.host.attachments.view(stripped, this.mediaAliases) : undefined
    const source = view ? view.source : stripped
    return { doc: source !== doc.model.source ? { ...doc, model: { ...doc.model, source } } : doc, slots: view?.slots }
  }

  private isGrantedUntitled(name?: string) {
    const u = this.host.untitledDocument
    if (!u) return false
    return !name || name === this.target || name === u.suggestedName || name === u.documentId
  }

  async snapshot(name: string, signal?: AbortSignal) {
    if (this.isGrantedUntitled(name)) {
      const doc = await this.host.documents.internalAPI.read(this.host.untitledDocument!.documentId)
      return authorFile(this.authorView(name, doc).doc.model.source, doc.revision)
    }
    const key = normalizeWorkspacePath(projectPath(this.host.workspaceRoot, name))
    const doc = await readSource(this.host, this.runId, name, signal, this.priorDrafts.get(key))
    return doc && authorFile(this.authorView(name, doc).doc.model.source, doc.revision)
  }

  private async current(name = this.target, signal?: AbortSignal) {
    if (!name) throw new Error('请提供 from 文件路径')
    if (this.isGrantedUntitled(name)) {
      await this.host.authorize(this.host.untitledDocument!.documentId, 'read', this.runId)
      return this.host.documents.internalAPI.read(this.host.untitledDocument!.documentId)
    }
    const file = projectPath(this.host.workspaceRoot, name)
    const key = normalizeWorkspacePath(file)
    const doc = await readSource(this.host, this.runId, file, signal, this.commits.get(key) ?? this.priorDrafts.get(key))
    if (!doc) throw new Error('未找到文件 ' + name)
    return doc
  }

  private async directory(directory: string) {
    const root = this.host.workspaceRoot
    const dir = await scopedArtifactParent(root, path.resolve(root, directory))
    await this.host.authorize(dir, 'read', this.runId)
    return readdir(dir, { withFileTypes: true })
  }

  async environmentFacts(continuing: boolean, signal: AbortSignal) {
    if (!this.target) return ''
    const name = this.baselineName(this.relative(this.target))
    // humanChanges already reports changes to known drafts.
    if (continuing && this.files[name]) return usesPackage(this.files[name].text ?? '') ? moduleGuide : ''
    const facts: string[] = []
    if (!continuing && !this.host.selectionOnly) {
      const entries = await this.directory('.')
      const list = entries.slice(0, 40).map(e => e.name + (e.isDirectory() ? '/' : ''))
      facts.push('工作区根目录' + (entries.length > 40 ? '（前 40 项）' : '') + '：' + JSON.stringify(list))
    }
    const kind = fileCapabilities(name).sourceKind
    if (!kind || kind === 'glx-v2') return facts.join('\n')
    const current = this.isGrantedUntitled(name)
      ? await this.host.documents.internalAPI.read(this.host.untitledDocument!.documentId)
      : await readSource(this.host, this.runId, name, signal)
    const doc = current && this.authorView(name, current).doc
    facts.push('目标文件 ' + JSON.stringify(name) + (doc
      ? ` 已有（${doc.model.source.length} 字符，修订号 ${doc.revision}）` : ' 新建（尚未存在）'))
    if (doc && /\.html?$/i.test(name) && usesPackage(doc.model.source)) facts.push(moduleGuide)
    if (!continuing && doc && doc.model.source.length <= 32_768) {
      this.files[name] = authorFile(doc.model.source, doc.revision)
      facts.push('当前稿源码（已读，可直接 patch）\n' + doc.model.source)
    }
    return facts.join('\n')
  }

  private async read(p: z.infer<typeof read>, signal: AbortSignal, drafts?: Map<string, string>) {
    if (p.directory) return result((await this.directory(p.directory)).map(e => e.name + (e.isDirectory() ? '/' : '')))
    const name = p.from ?? this.target
    if (!name) throw new Error('请提供 from 文件路径')
    // Capture only earlier writes, before attachment lookup yields to a later sibling.
    const requested = path.resolve(this.host.workspaceRoot, name)
    const pending = this.editing.get(normalizeWorkspacePath(requested))
    if (pending) await pending
    const attachments = this.host.attachments
    const entry = p.from && await attachments?.resolve(p.from)
    if (entry && attachments) {
      const { data, images } = await attachments.read(entry, p, signal)
      return result(data, images)
    }
    const image = /\.(?:png|jpe?g|webp|gif)$/i.test(requested)
    const reference = await this.host.documents.agentFiles?.readHostReference(this.runId, requested, image ? 'image' : 'source', signal)
    const file = reference?.file ?? this.baselineName(this.relative(name))
    const draft = drafts?.get(name) ?? drafts?.get(file)
    if (draft === undefined && image) {
      const asset = reference ?? await authorizedFile(this.host, this.runId, file, 'read')
      const { bytes } = await this.host.documents.readCurrentMediaMaterial(asset.file, undefined, () => signal.throwIfAborted())
      const { imageThumbnail } = await import('../../imageThumbnail.js')
      const preview = await imageThumbnail(bytes)
      return result({ file, width: preview.width, height: preview.height },
        [{ type: 'image', mimeType: preview.mimeType, data: Buffer.from(preview.bytes).toString('base64') }])
    }
    const doc = !reference && draft === undefined ? this.authorView(file, await this.current(file, signal)).doc : undefined
    const source = reference?.source ?? draft ?? doc!.model.source
    const facts = { file, revision: doc?.revision, length: source.length, dirty: reference?.dirty ?? doc?.dirty ?? true }
    const expose = (start: number, end: number) => {
      if (!doc || drafts) return
      // A partial read constrains even a sibling patch. Only a delivered full read
      // can advance the whole-file rewrite basis.
      rememberFragment(this.files[file] ??= {}, doc, start, end)
      const pending = this.pendingFiles.get(file)
      if (pending) rememberFragment(pending, doc, start, end)
    }
    if (p.audio) return result(readFilmAudio(source, { audio: p.audio, tracks: p.tracks }, expose))
    const main = this.node === 'main_session'
    if (main && !p.find && p.start === undefined && p.end === undefined) return result(facts)
    if (p.find) {
      const matches = []
      if (doc && !drafts) this.files[file] ??= { fragments: [] }
      let at = source.indexOf(p.find, p.start)
      while (at >= 0 && at < (p.end ?? source.length) && matches.length < (main ? 4 : 30)) {
        const start = Math.max(0, at - 80), end = at + p.find.length + 80
        expose(start, end)
        matches.push({ at, text: source.slice(start, end) })
        at = source.indexOf(p.find, at + p.find.length)
      }
      return result({ ...facts, matches })
    }
    const start = p.start ?? 0, end = Math.min(p.end ?? source.length, main ? start + 1600 : source.length)
    if (doc && !drafts && !start && end >= source.length) this.pendingFiles.set(file, authorFile(source, doc.revision))
    else expose(start, end)
    return result({ ...facts, start, text: source.slice(start, end) })
  }

  private async prepareSource(name: string, source: string, signal: AbortSignal, slots?: Map<string, string>, ranges?: { from: number; to: number }[], assembleRuntime = false) {
    if (!/\.html?$/i.test(name)) return { source, ranges, tags: [], next: source }
    const prepared = await this.completeAudio(name, source, signal, ranges)
    const bound = await this.host.attachments?.bind(prepared.source, signal,
      { aliases: this.mediaAliases, slots, ranges: prepared.ranges }) ?? prepared.source
    // Reversible single-file assembly for built-in guoling/film and guoling/voice imports on delivery/creation.
    const next = assembleRuntime ? packageBuiltinRuntime(bound) : bound
    return { ...prepared, next }
  }

  private async completeAudio(name: string, source: string, signal: AbortSignal, ranges?: { from: number; to: number }[]) {
    const recordings = new Map<string, SoloAudio>()
    // A later edit can refer to an already published clip without invoking speak
    // again. Only host-timed WAVs and confirmed takes belong to this pass.
    const { workspaceRoot, priorAudio } = this.host
    if (priorAudio?.size || source.includes('data-recorded-duration')) {
      const measured = new Set<string>()
      for (const { attributes, kind, src } of timedAudioSources(source, name)) {
        if (!/\.wav$/i.test(src) || measured.has(src)) continue
        const prior = priorAudio?.get(mediaKey(workspaceRoot, 'speak', src)) ?? priorAudio?.get(mediaKey(workspaceRoot, 'sound', src))
        const auto = attributes['data-recorded-duration']
        if (!prior && (!auto || auto !== attributes['data-duration'] || kind === 'other')) continue
        measured.add(src)
        try {
          const { file, exists } = await authorizedFile(this.host, this.runId, src, 'read')
          if (!exists) continue
          const durationSeconds = wavDuration(await readFile(file, { signal }))
          const track = prior?.kind ?? kind
          if (durationSeconds && track !== 'other') recordings.set(src, { kind: track, duration: durationSeconds })
        } catch { signal.throwIfAborted() } // Preserve timing if the asset is unavailable.
      }
    }
    return completeSoloAudio(source, name, recordings, ranges)
  }

  private async missingAssets(assets: Set<string>) {
    const references = [...assets]
    const present = await Promise.all(references.map(asset =>
      this.commits.get(normalizeWorkspacePath(path.resolve(this.host.workspaceRoot, asset)))?.untitled
        || authorizedFile(this.host, this.runId, asset, 'read').then(ref => ref.exists, () => false)))
    return references.filter((_, i) => !present[i])
  }

  private async edit(id: string, input: Edit, signal: AbortSignal, repair = false) {
    const key = normalizeWorkspacePath(projectPath(this.host.workspaceRoot, input.to))
    const pending = (this.editing.get(key) ?? Promise.resolve()).then(() => this.commitEdit(input, signal, repair))
    const tail = pending.then(() => {}, () => {})
    this.editing.set(key, tail)
    try {
      const { receipt, details, assets, syntaxErrors } = await pending
      const checks = { syntaxErrors, missingAssets: [] as string[] }
      const response = { ...result({ ...receipt, checks: syntaxErrors.length ? checks : undefined }), details }
      if (assets.size) {
        const check = async () => {
          checks.missingAssets = await this.missingAssets(assets)
          if (checks.missingAssets.length) response.content[0] = { type: 'text', text: JSON.stringify({ ...receipt, checks }) }
          else if (!syntaxErrors.length && details.modified) await this.host.onUsableDraft?.(Date.now())
        }
        if (this.batchChecks) this.batchChecks.set(id, check)
        else {
          await Promise.all(this.editing.values())
          await check()
        }
      }
      return response
    } finally {
      if (this.editing.get(key) === tail) this.editing.delete(key)
    }
  }

  private async commitEdit(input: Edit, signal: AbortSignal, repair: boolean) {
    signal.throwIfAborted()
    const resolvedTarget = normalizeWorkspacePath(projectPath(this.host.workspaceRoot, input.to))
    if (this.reservedDerivedPaths.has(resolvedTarget))
      throw new Error('此路径为宿主派生成品目标，仅编辑原稿，宿主会在交稿后自动导出：' + input.to)
    if (input.done) {
      // Yield one microtask so sibling parallel media calls in the same batch register first.
      await Promise.resolve()
      await this.waitMedia(signal)
    }
    const name = this.baselineName(this.relative(input.to))
    const untitled = this.isGrantedUntitled(name) ? this.host.untitledDocument : undefined
    const file = untitled
      ? (await this.host.authorize(untitled.documentId, 'write', this.runId), projectPath(this.host.workspaceRoot, name))
      : (await authorizedFile(this.host, this.runId, name, 'write')).file
    const docs = this.host.documents
    const key = normalizeWorkspacePath(file)
    const current = untitled
      ? await docs.internalAPI.read(untitled.documentId)
      : await readSource(this.host, this.runId, file, signal, this.commits.get(key) ?? this.priorDrafts.get(key))
    if (repair && !('text' in input) && !input.retry) {
      if (this.rejected.has(key)) throw new Error('此文件仅可用 retry 更正失败项。')
      if (this.commits.has(key) || this.confirmed.has(key)) throw new Error('已提交此文件的集中修复。')
    }
    const previous = this.files[name]?.text
    const { changes, correction } = 'text' in input ? { changes: undefined, correction: undefined }
      : correctAuthorPatch(input, current, this.rejected.get(key), repair)
    let next = 'text' in input ? input.text : ''
    let before: string | undefined
    let prepared: Awaited<ReturnType<HostNodeTools['prepareSource']>>
    let notice: string | undefined
    let operationId = randomUUID()
    let committed: DocumentSnapshot
    let modified = true
    if (!current) {
      if (changes) throw new Error('未找到待改文件 ' + name)
      prepared = await this.prepareSource(name, next, signal, undefined, undefined, true)
      next = prepared.next
      const active = () => signal.throwIfAborted()
      if (this.draftOnly) {
        const kind = /\.html?$/i.test(name) ? 'html' : fileCapabilities(name).sourceKind === 'markdown' ? 'markdown' : 'text'
        committed = await docs.createSourceDraft(kind, next, { assets: {}, components: {} }, this.runId, operationId, active)
      } else {
        const dir = await scopedArtifactParent(this.host.workspaceRoot, path.dirname(file), active)
        const parent = await docs.files.registerRoot(dir)
        active()
        const created = await docs.files.createFile({ workspaceId: parent.workspaceId, targetDirectoryId: parent.rootEntryId,
          name: path.basename(file), operationId, format: 'file', bytes: Buffer.from(next), exclusive: true }, active)
        if (created.status !== 'success') throw new Error('创建失败 ' + JSON.stringify(created.items))
        committed = await docs.open(file)
      }
    } else {
      let { doc, slots } = this.authorView(name, current)
      const revision = correction?.revision ?? doc.revision
      const readRevision = (version: number) => {
        const prior = docs.registry.get(doc.documentId).readRevision(version)
        return prior && this.authorView(name, prior).doc
      }
      const basis = revision === doc.revision ? doc : readRevision(revision)
      if (!basis) throw new Error('无法取得失败时的补丁基稿，未提交。')
      const observed = correction ? correction.observed : this.files[name]
      try {
        const edit = changes ? { ...observedPatch(observed, basis, changes, v => readRevision(v)?.model.source),
          expectedFrame: correction?.error.expectedFrame } : { content: next }
        const plan = await planSourceEdit({ filename: name, operationId, version: String(revision),
          source: basis.model.source, base: observed?.text, edit })
        const applied = applySourceEdits(basis.model.source, plan)
        // Always merge the original patch, never a prepared copy containing
        // generated timings, attachment bytes or a previous human revision.
        for (let attempt = 0; ; attempt++) {
          before = doc.model.source
          const merged = revision === doc.revision ? applied : mergeCorrectedPatch(basis.model.source, before, applied)
          const assemble = input.done === true || current.model.source.includes('data-guoling-runtime')
          prepared = await this.prepareSource(name, merged.source, signal, slots, changes ? merged.ranges : undefined, assemble)
          signal.throwIfAborted()
          const result = await docs.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch,
            actor: 'agent', runId: this.runId, operationId, baseRevision: doc.revision,
            mutation: { type: 'command', command: { type: 'markdown.replace', source: prepared.next } } })
          if ('message' in result) {
            if (!changes || result.status !== 'conflict' || result.code !== 'stale-revision' || attempt >= 2)
              throw new Error(result.message)
            const latest = await docs.internalAPI.read(doc.documentId)
            if (latest.documentId !== doc.documentId || latest.epoch !== doc.epoch || latest.revision <= doc.revision)
              throw new Error(result.message)
            ;({ doc, slots } = this.authorView(name, latest))
            operationId = randomUUID()
            continue
          }
          modified = result.status === 'applied'
          committed = await docs.internalAPI.read(doc.documentId)
          if (committed.epoch !== doc.epoch || committed.revision !== result.revision)
            throw new Error('提交后当前稿发生变化，请重读')
          break
        }
        notice = applied.advisories.map(a => a.message).join('\n') || undefined
      } catch (error) {
        const e = error instanceof UnmatchedPatchEdit
          ? new PatchMismatch(error, operationId, String(revision), correction?.error.expectedFrame) : error
        if (changes && e instanceof PatchMismatch) this.rejected.set(key, { documentId: doc.documentId,
          epoch: doc.epoch, revision, observed: observed && { ...observed }, changes, error: e, turn: this.batchTurn })
        this.conflicts.set(name, name + ' ' + errorMessage(e))
        this.conflictTurns.set(name, this.batchTurn)
        throw e
      }
    }
    const { documentId, revision, dirty } = committed
    const conflictTurn = this.conflictTurns.get(name)
    if (conflictTurn !== this.batchTurn || 'text' in input || correction) {
      this.conflicts.delete(name)
      this.conflictTurns.delete(name)
    }
    const committedAt = Date.now()
    const { syntaxErrors, assets } = sourceChecks(name, committed.model.source)
    const priorRejected = this.rejected.get(key)
    if (priorRejected && (priorRejected.turn !== this.batchTurn || 'text' in input || correction))
      this.rejected.delete(key)
    const audioTags = modified && prepared.tags.length
      ? prepared.tags.map(({ from, to }) => prepared.source.slice(from, to)) : undefined
    const receipt = { file: name, revision, dirty, operationId, notice, audioTags }
    const details = { done: input.done === true && (this.checkOnDelivery || !syntaxErrors.length), modified, ...(syntaxErrors.length && { syntaxError: true }) }
    if (details.done) this.samples = input.check
    this.pendingFiles.delete(name)
    const savedVersion = !dirty && committed.binding.kind === 'file' ? committed.binding.version ?? undefined : undefined
    const recentTags = audioTags ?? this.commits.get(key)?.audioTags
    const commit = { path: file, documentId, revision, savedVersion, operationId,
      ...(recentTags && { audioTags: recentTags.slice(-8).map(tag => tag.slice(0, 300)) }), untitled: committed.binding.kind === 'untitled' }
    if (!modified) {
      if (!this.commits.has(key)) this.confirmed.set(key, { ...commit, unchanged: true })
      return { receipt, details, assets, syntaxErrors }
    }
    this.confirmed.delete(key)
    this.commits.set(key, commit)
    const view = this.authorView(name, committed).doc
    let acknowledged: string | undefined
    if (before === undefined) acknowledged = view.model.source
    else if (previous !== undefined) {
      try { acknowledged = advanceAuthorSource(previous, before, view.model.source) }
      catch { /* A local patch may succeed without a recoverable whole-file base. */ }
    }
    if (acknowledged !== undefined) {
      const fragments = this.files[name]?.fragments
      this.files[name] = authorFile(acknowledged, revision)
      if (fragments && acknowledged !== view.model.source) this.files[name].fragments = fragments
    }
    if (this.files[name]?.fragments && prepared.ranges && prepared.source === view.model.source) {
      for (const range of prepared.ranges) rememberFragment(this.files[name], view, range.from, range.to)
    }
    await this.host.onCommit?.({ ...commit, usableAt: !syntaxErrors.length && !assets.size ? committedAt : undefined })
    return { receipt, details, assets, syntaxErrors }
  }

  async contactSheets(plan: Produce, check: AuthorCheck, commit: SourceCommit | undefined, signal: AbortSignal) {
    if (this.node !== 'author' || (this.host.authorCanObserve ?? this.host.canObserve) === false) throw new Error('当前无法核查成稿画面')
    const snapshot = await readSource(this.host, this.runId, plan.to, signal, commit)
    if (!snapshot || commit && !matchesCommit(snapshot, commit))
      throw new Error('未取得交稿版本，已跳过视觉核查')
    const { width, height, fps, duration } = plan.video ?? {}
    const params = normalizeObservation({ width: check.views ? 1280 : width, height: check.views ? 720 : height, fps, duration, ...check })
    const review = await this.capture(snapshot, params, signal, commit, plan)
    if (!review.images.length) throw new Error(review.facts.errors.join('\n') || '未取得观察帧')
    return review
  }

  private readonly observations = new Map<string, ReturnType<HostNodeTools['capture']>>()

  private async capture(snapshot: DocumentSnapshot, p: ReturnType<typeof normalizeObservation>,
    signal: AbortSignal, commit?: SourceCommit, sheet?: Produce) {
    const { observeWork } = await import('../hostObserveService.js')
    const { views, times } = p
    const automatic = sheet && !views && !times && !p.range
    const { frames, ...info } = await observeWork({ ...p,
      autoSize: sheet ? true : undefined, selectTimes: automatic ? sampleDraftTimes : undefined,
      fallbackViews: automatic && sheet.mode === 'html' ? ['top', 'mid', 'bottom'] : undefined,
      host: this.host.documents, snapshot, signal, samplePageFrames: this.host.samplePageFrames })
    const facts = { ...info, audioTags: commit?.audioTags ?? [], times: frames.map(f => f.seconds),
      frames: frames.map(({ url, pixelHash, ...facts }) => facts) }
    const images = sheet || this.node === 'author' && frames.length > 1 && !p.region
      ? await this.stitch(frames, views) : frames.map(f => imageContent(f.url))
    return { facts, images }
  }

  private async stitch(frames: { label?: string; seconds: number; url: string; width: number; height: number }[], views?: string[]) {
    if (!frames.length) return []
    const { height, width } = frames[0]!
    const sheets = await stitchContactSheets(frames.map((frame, i) => ({
      label: frame.label ?? views?.[i] ?? `t=${Number(frame.seconds.toFixed(3))}s`,
      bytes: Buffer.from(imageContent(frame.url).data, 'base64'),
    })), height > width ? { tileWidth: 270, tileHeight: 480 } : undefined)
    return sheets.map(({ mimeType, bytes }): ImageContent => ({ type: 'image', mimeType, data: Buffer.from(bytes).toString('base64') }))
  }

  private async observe(p: Observation, signal: AbortSignal) {
    if (p.from && this.relative(p.from) !== this.relative(this.target!)) throw new Error('只能核查指定作品')
    const key = normalizeWorkspacePath(projectPath(this.host.workspaceRoot, this.target!))
    await Promise.all(this.editing.values())
    const snapshot = await this.current(p.from, signal)
    const params = normalizeObservation(p)
    const { assets } = sourceChecks(this.relative(this.target!), snapshot.model.source)
    const deps = await Promise.all([...assets].sort().map(async asset => {
      try {
        const abs = projectPath(this.host.workspaceRoot, asset)
        const depKey = normalizeWorkspacePath(abs)
        const commit = this.commits.get(depKey)
        if (commit) return [depKey, commit.revision, commit.operationId ?? '']
        const open = this.host.documents.registry.findOpenFile(abs)?.readIdentity()
        if (open) return [depKey, open.revision, open.dirty]
        const stat = await lstat(abs).catch(() => undefined)
        return [depKey, stat?.mtimeMs ?? 0, stat?.size ?? 0]
      } catch {
        return [asset, 'external']
      }
    }))
    const committedDeps = [...this.commits.entries()]
      .filter(([k]) => k !== key)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, c]) => [k, c.revision, c.operationId ?? ''])
    const cacheKey = JSON.stringify([snapshot.documentId, snapshot.revision, deps, committedDeps, params])
    let pending = this.observations.get(cacheKey)
    if (!pending) {
      if (this.observationsLeft <= 0) return result('已完成获准的观察轮次，请根据已取得的画面直接报告。')
      this.observationsLeft--
      pending = this.capture(snapshot, params, signal, this.commits.get(key) ?? this.priorDrafts.get(key))
        .catch(error => { this.observations.delete(cacheKey); throw error })
      this.observations.set(cacheKey, pending)
    }
    const { facts, images } = await pending
    this.observed ||= !!images.length
    return result(facts, images)
  }

  private async newAsset(tool: string, to: string, signal: AbortSignal) {
    if (this.host.priorUnknownMedia?.has(mediaKey(this.host.workspaceRoot, tool, to)))
      throw new MediaSubmissionError('unknown', '上次提交仍待核对')
    const { exists, file } = await authorizedFile(this.host, this.runId, to, 'write')
    if (exists) throw new Error('目标已存在，请指定新文件名 ' + to)
    const key = normalizeWorkspacePath(file)
    if (this.activeAssets.has(key)) throw new Error('同一批不能重复写入相同目标 ' + to)
    signal.throwIfAborted()
    this.activeAssets.add(key)
    return { file, release: () => { this.activeAssets.delete(key) } }
  }

  private async publish(destination: string, sourceKind: 'media' | 'image', sourceId: string,
    bytes: Uint8Array, signal: AbortSignal, sound?: SoundWriteReceipt) {
    signal.throwIfAborted()
    const receipt = await this.host.documents.artifactDeliveries.deliver({
      workspaceRoot: this.host.workspaceRoot, permission: 'workspace', prepareParent: true,
      runId: this.runId, operationId: randomUUID(), sourceKind, sourceId, bytes, destination, sound,
      assertActive: () => signal.throwIfAborted(),
    })
    if (receipt.status !== 'written') throw new Error(receipt.operationId + ' ' + (receipt.message ?? receipt.status))
    return receipt
  }

  private mediaFailure(tool: string, error: unknown, failed: string, clips: RecordedClip[] = [], targets = [failed]) {
    const unknown = error instanceof MediaSubmissionError && error.outcome === 'unknown'
    this.hasUnknownEffect ||= unknown
    if (unknown) for (const to of targets) (this.host.priorUnknownMedia ??= new Set()).add(mediaKey(this.host.workspaceRoot, tool, to))
    const message = errorMessage(error) + (unknown ? '，媒体请求结果未知，请先核对原请求，未重发' : '')
    const receipt = { kind: 'error', code: unknown ? 'tool-outcome-unknown' : 'tool-error', message,
      data: { clips, failed, ...(unknown && tool === 'speak' && { unknownTargets: targets }) } }
    return { ...result({ clips: clips.map(clipSummary), failed, error: message, code: receipt.code }), isError: true,
      details: { receipt, rejected: error instanceof MediaSubmissionError && error.outcome === 'rejected' } }
  }

  private reserveAudio(to: string, tool: 'speak' | 'sound', signal: AbortSignal) {
    if (!this.host.media || !/\.wav$/i.test(to)) throw new Error('需要已配置的声音通道及 WAV 目标')
    return this.newAsset(tool, to, signal)
  }

  private async recoveredAudio(to: string, input: AudioInput, signal: AbortSignal) {
    const key = mediaKey(this.host.workspaceRoot, input.kind === 'speech' ? 'speak' : 'sound', to)
    const clip = this.host.priorAudio?.get(key)
    if (!clip || this.host.priorUnknownMedia?.has(key)) return
    signal.throwIfAborted()
    if (documentDigest(input) !== clip.requestDigest) throw new Error('录音或请求已变化，未重录，请核对 ' + to)
    if ('resourceId' in clip) {
      const { file, release } = await this.reserveAudio(to, input.kind === 'speech' ? 'speak' : 'sound', signal)
      try { return await this.publishAudio(file, input, clip, clip.runId, signal) }
      finally { release() }
    }
    const { file } = await authorizedFile(this.host, this.runId, to, 'read')
    if (!(await currentRecording({ path: file, version: clip.version }))?.original)
      throw new Error('录音或请求已变化，未重录，请核对 ' + to)
    return clip
  }

  private async audio(to: string, input: AudioInput, signal: AbortSignal) {
    const recovered = await this.recoveredAudio(to, input, signal)
    if (recovered) return recovered
    const { file, release } = await this.reserveAudio(to, input.kind === 'speech' ? 'speak' : 'sound', signal)
    try {
      return await this.finishAudio(file, input, this.host.media!.start(this.runId, input, { signal }), signal)
    } finally { release() }
  }

  private async finishAudio(file: string, input: AudioInput, start: MediaStartResult | Promise<MediaStartResult>, signal: AbortSignal): Promise<RecordedClip> {
    try {
      const started = await start
      if (started.status === 'unknown') throw new MediaSubmissionError('unknown', started.reason)
      if (started.status === 'rejected') throw new MediaSubmissionError('rejected', started.reason)
      if (started.status !== 'started') throw new Error(started.status + ' ' + started.reason)
      const { job } = started, resource = job.resources?.[0]
      if (job.status !== 'ready' || !resource) throw new MediaSubmissionError('unknown', job.jobId + ' ' + job.status + '，请查询原请求')
      const { resourceId, durationSeconds, speechSpans, clippedAtEnd, collapsedTake } = resource
      signal.throwIfAborted()
      const ready: ReadyAudio = { jobId: job.jobId, path: this.relative(file), kind: input.kind, requestDigest: documentDigest(input),
        resourceId, durationSeconds, speechSpans, clippedAtEnd, collapsedTake,
        voice: job.voice, speed: job.speed, cue: job.cue, model: job.configuredModel }
      try { await this.host.onAudioReady?.(ready) }
      catch (error) { throw new MediaSubmissionError('unknown', errorMessage(error)) }
      const key = mediaKey(this.host.workspaceRoot, input.kind === 'speech' ? 'speak' : 'sound', file)
      const recordings = this.host.priorAudio ??= new Map()
      recordings.set(key, { ...ready, runId: this.runId })
      return await this.publishAudio(file, input, ready, this.runId, signal)
    } catch (error) {
      if (signal.aborted && !(error instanceof MediaSubmissionError)) throw new MediaSubmissionError('unknown', errorMessage(error))
      throw error
    }
  }

  private async publishAudio(file: string, input: AudioInput, ready: ReadyAudio, owner: string, signal: AbortSignal) {
    const { resourceId, kind, voice, model, speed, cue, requestDigest, speechSpans, clippedAtEnd, collapsedTake } = ready
    const { bytes } = await this.host.media!.readResource(this.runId, resourceId, owner)
    const written = await this.publish(file, 'media', resourceId, bytes, signal, {
      relativePath: ready.path, soundKind: kind, role: input.role, model, speed, voice, cue, durationSeconds: ready.durationSeconds,
    })
    const durationSeconds = written.durationSeconds ?? ready.durationSeconds
    if (durationSeconds === undefined) throw new Error('录音已写入但未取得时长 ' + written.path)
    const path = this.relative(written.path)
    const clip = { path, durationSeconds, role: input.role, voice, model, version: written.version,
      requestDigest, kind, speechSpans, clippedAtEnd, ...(collapsedTake ? { collapsedTake } : {}) }
    this.host.priorAudio!.set(mediaKey(this.host.workspaceRoot, kind === 'speech' ? 'speak' : 'sound', file), clip)
    return clip
  }

  private async image(p: z.infer<typeof image>, signal: AbortSignal, jobId: string, accepted?: Promise<unknown>) {
    const root = this.host.workspaceRoot
    const key = normalizeWorkspacePath(projectPath(root, p.to))
    if (this.inFlightImages.has(key)) throw new Error('同一批不能重复写入相同目标 ' + p.to)
    const refs = (p.references ?? []).map(name => normalizeWorkspacePath(path.resolve(root, name)))
    this.imageDependencies.set(key, refs)
    // Defer execution until every sibling (including edits) has registered its destination.
    const run = Promise.resolve().then(async () => {
      if (refs.length) {
        const seen = new Set<string>()
        const reachesSelf = (ref: string): boolean => {
          if (ref === key) return true
          if (seen.has(ref)) return false
          seen.add(ref)
          return !!this.imageDependencies.get(ref)?.some(reachesSelf)
        }
        if (refs.some(reachesSelf)) throw new Error('参考图存在循环依赖 ' + p.to)
        await Promise.all(refs.map(ref => this.inFlightImages.get(ref))).catch(error => {
          throw new Error('参考图未生成，未提交改图：' + errorMessage(error))
        })
      }
      if (accepted) await accepted
      return this.generateImage(p, signal, jobId)
    })
    const ready = run.then(() => {})
    this.inFlightImages.set(key, ready)
    try {
      await ready
      return await run
    } finally {
      this.inFlightImages.delete(key)
      this.imageDependencies.delete(key)
    }
  }

  private async generateImage(p: z.infer<typeof image>, signal: AbortSignal, jobId: string) {
    const channel = this.host.imageFor?.(p.references?.length ? 'edit' : 'generate') ?? this.host.image
    const key = mediaKey(this.host.workspaceRoot, 'image', p.to)
    const prior = this.host.priorImages?.get(key)
    if (!channel && !prior) throw new MediaSubmissionError('not-sent', '未配置图像通道')
    const { file, release } = await this.newAsset('image', p.to, signal)
    try {
      const format = /\.png$/i.test(file) ? 'png' : /\.webp$/i.test(file) ? 'webp' : /\.jpe?g$/i.test(file) ? 'jpeg' : undefined
      if (!format) throw new Error('图片目标须为 PNG、JPEG 或 WebP')
      const transcode = channel?.selection.connection?.protocol === 'chatgpt-responses' && format !== 'png'
      const references = []
      for (const name of p.references ?? []) {
        const entry = await this.host.attachments?.resolve(name)
        if (entry) {
          const { bytes, snapshot } = await this.host.attachments!.original(entry)
          await this.host.authorizeImageReference?.(snapshot.name)
          references.push({ ...mediaFileInput({ name: snapshot.name, bytes }), referenceId: snapshot.digest })
          continue
        }
        const { file } = await authorizedFile(this.host, this.runId, name, 'read')
        if (!this.generatedImages.has(file)) {
          if (this.host.authorizeImageReference) await this.host.authorizeImageReference(file)
          else await this.host.authorize(file, 'write', this.runId)
        }
        const { bytes, version } = await this.host.documents.readCurrentMediaMaterial(file, undefined, () => signal.throwIfAborted())
        references.push({ ...mediaFileInput({ name: path.basename(file), bytes }), referenceId: version })
      }
      signal.throwIfAborted()
      const requestDigest = documentDigest({ ...p, referenceIds: references.map(r => r.referenceId) })
      const publish = async (id: string, bytes: Uint8Array, mimeType: string) => {
        const written = await this.publish(file, 'image', id, bytes, signal)
        this.generatedImages.add(written.path)
        return result({ path: this.relative(written.path), jobId: id }, [{ type: 'image', mimeType, data: Buffer.from(bytes).toString('base64') }])
      }
      if (prior) {
        if (prior.requestDigest !== requestDigest || !this.host.readImage) throw new Error('图片请求已变化，未重新生图，请核对 ' + p.to)
        return await publish(prior.jobId, await this.host.readImage(prior.runId, prior.resourceId), prior.mimeType)
      }
      try {
        const response = await channel!.provider.generate({ runId: this.runId, jobId,
          documentId: this.commits.values().next().value?.documentId ?? this.runId,
          selection: channel!.selection, operation: references.length ? 'edit' : 'generate', prompt: p.prompt,
          referenceIds: references.map(r => r.referenceId),
          output: { format: transcode ? 'png' : format, size: p.size, quality: p.quality, background: p.background } }, references, { signal }).catch(error => {
            if (error instanceof MediaSubmissionError) throw error
            throw new MediaSubmissionError('unknown', errorMessage(error))
          })
        if (response.status === 'failed') {
          const reason = jobId + ' ' + response.failure.message
          if (response.failure.outcome === 'unknown') throw new MediaSubmissionError('unknown', reason)
          throw new MediaSubmissionError('rejected', reason)
        }
        signal.throwIfAborted()
        const generated = response.images[0]
        const { bytes, mimeType } = transcode
          ? await transcodeGeneratedImage(generated.bytes, generated.mimeType, format)
          : generated
        if (this.host.saveImage) {
          const ready = { jobId, requestDigest, resourceId: jobId, path: this.relative(file), mimeType }
          try { await this.host.saveImage(ready, bytes) }
          catch (error) { throw new MediaSubmissionError('unknown', errorMessage(error)) }
          ;(this.host.priorImages ??= new Map()).set(key, { ...ready, runId: this.runId })
        }
        return await publish(jobId, bytes, mimeType)
      } catch (error) {
        if (signal.aborted && !(error instanceof MediaSubmissionError)) throw new MediaSubmissionError('unknown', errorMessage(error))
        throw error
      }
    } finally { release() }
  }
}
