import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { readdir } from 'node:fs/promises'
import { parse } from 'acorn'
import { z } from 'zod'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { ImageContent } from '@earendil-works/pi-ai'
import { assertToolAdmitted, projectNodeTools, type GuolingToolProjection } from '../../../../core/tools/GuolingToolProjection'
import { advanceAuthorSource, applySourceEdits, planSourceEdit } from '../../../../core/tools/sourceEdit'
import { javascriptKind } from '../../../../core/htmlImport/extractHtmlResources'
import { htmlBaseHref, readHtmlSourceDocument } from '../../../../shared/html/htmlSourceParser'
import { resolveHtmlBase, resolveRelative } from '../../../../shared/html/resourcePath'
import { normalizeWorkspacePath } from '../../../../shared/workspaceIdentity'
import { fileCapabilities } from '../../../../shared/workbench/sourceFileKind'
import type { DocumentSnapshot } from '../../../../shared/workbench/document'
import type { ModelJsonObject } from '../../../../shared/workbench/modelProvider'
import { localSoundCues, localSoundNotation } from '../../../../shared/workbench/localSoundCues'
import { nodeSchemas, produceModeGuide } from './nodeSchemas'
import { mediaFileInput } from '../../admittedMediaResource'
import { MediaSubmissionError, type MediaGenerateInput } from '../../media/MediaCapabilityService'
import { errorMessage, type BrainToolExecutor } from '../executors/types'
import { scopedArtifactParent, type SoundWriteReceipt } from '../HostArtifactDeliveryService'
import { readFilmAudio } from '../filmRead'
import { completeSoloAudio, type SoloAudio } from '../soloAudio'
import { authorFile, type AuthorSession } from './AuthorSessionStore'
import { imageContent, imageUrl } from './GuolingStreamBridge'
import { authorizedFile, projectPath, readSource, validateDeliveryPaths } from './HostDeliveryCoordinator'
import type { Handoff, NativeAuthor, Produce, SourceCommit, ThinHost } from './types'

export type { GuolingToolProjection, BrainToolExecutor }

const authorBrief = `你是作品的独立作者。按用户要求直接创作，保留当前稿里的手改。所有路径相对工程根目录。
常规单文件一次 write(done: true) 完整交稿，无需续轮。局改用 patch(done: true)。仅多文件工程、超长复杂作品、还需素材或观察、checks.syntaxErrors 报错待修时省略 done，分步 write 或 patch，最后一次设 done: true。宿主负责保存和交付。`
const observeGuide = '尽可能少用，仅在存在明确报错或可大幅改善的明显视觉缺陷（白屏、截断、遮挡、严重穿帮、图片裁切错位、音画脱节）时调用与返修，不做微小像素或透明度微调。'
export const AUTHOR_SYSTEM_PROMPT = `${authorBrief}
需要配音、音效或图片时先完成素材。
纯代码动画必须按宿主统一时钟绘制：import { film } from 'guoling/film'; film(duration, (t, progress) => { ... })
音轨使用 audio[src][data-at]，宿主补入本轮录音实长和类别。按实测秒数同步对白、口型和动作。绝不自写播放控件，宿主提供画面点播、暂停和底部自动隐藏时间轴。`

export const MAIN_SYSTEM_PROMPT = `可直接回答、轻读或局改。patch 修改已有稿只进可撤销草稿，用户要求保存时再用 deliver。创作和较大修改交给 produce，明确指定 mode。${produceModeGuide}
用户明确要按当前稿直接导出或交付、不改原稿时直接调用 deliver，不要先反复 read。无需保存原稿时传 save:false。交接即结束，不要在同批追加操作。只有用户还需要额外答复时才设 needReply。`
const selectionBrief = '仅处理本次授权目标，选区已有 content 可直接用，保留人工修改。根据工具回执区分已改草稿、已保存和未应用。'

const { main_session: { read: mainRead, patch: mainPatch, produce, deliver },
  author: { read, write, patch, observe, speak, sound, image } } = nodeSchemas

type Result = AgentToolResult<unknown>
export const result = (data: unknown, images: ImageContent[] = []): Result => ({
  content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }, ...images], details: {},
})

export function tool<T>(name: string, description: string, schema: z.ZodType<T>,
  run: (input: T, signal: AbortSignal) => Promise<Result> | Result,
  executionMode: 'parallel' | 'sequential' = 'sequential'): AgentTool<object, unknown> {
  const { $schema, ...parameters } = z.toJSONSchema(schema, { target: 'draft-7' })
  return { name, label: name, description, parameters, executionMode,
    async execute(_id, raw, signal = new AbortController().signal) {
      signal.throwIfAborted()
      return run(schema.parse(raw), signal)
    } }
}

function sourceChecks(name: string, source: string) {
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

export class HostNodeTools {
  readonly systemPrompt: string
  readonly tools: AgentTool<object, unknown>[]
  readonly projection: GuolingToolProjection
  readonly brain: BrainToolExecutor
  readonly commits = new Map<string, SourceCommit>()
  readonly confirmed = new Map<string, SourceCommit>()
  readonly conflicts = new Map<string, string>()
  hasUnknownEffect = false
  private readonly pendingFiles = new Map<string, AuthorSession['files'][string]>()
  private readonly files: AuthorSession['files']
  private readonly draftOnly: boolean

  constructor(private readonly host: ThinHost, private readonly runId: string,
    private readonly node: 'main_session' | 'author', private readonly target?: string,
    session?: AuthorSession, options: Pick<Produce, 'mode' | 'mp4' | 'observe' | 'save'> & { allowOpenAgent?: boolean; native?: NativeAuthor } = {},
    private readonly recordings: SoloAudio[] = [], private readonly generatedImages = new Set<string>()) {
    this.files = session?.files ?? {}
    this.draftOnly = node === 'author' && options.save === false
    const simple = options.mode === 'html' && !options.mp4
    this.systemPrompt = options.native?.systemPrompt ?? (node === 'main_session' ? (host.selectionOnly ? selectionBrief : MAIN_SYSTEM_PROMPT) : (simple ? authorBrief : AUTHOR_SYSTEM_PROMPT)
      + (options.observe === true ? '\nobserve ' + observeGuide : ''))
    this.tools = options.native?.tools ?? (node === 'author' ? this.authorTools(simple, options.observe === true)
      : [...(host.selectionOnly ? [] : this.mainTools(!!options.allowOpenAgent)), ...host.mainTools ?? []])
    this.projection = projectNodeTools(this.tools.map(({ name, description, parameters }) =>
      ({ name, description, inputSchema: parameters as ModelJsonObject })), node === 'author' ? 'author' : 'main-session')
    // App-server may dispatch concurrent RPCs. Serialize its mutations just as Pi does.
    let writes = Promise.resolve()
    this.brain = {
      isSideEffectTool: name => !['read', 'observe'].includes(name),
      execute: async (call, signal) => {
        assertToolAdmitted(this.projection, call.name)
        const selected = this.tools.find(t => t.name === call.name)!
        const execute = () => selected.execute(call.callId, call.input, signal)
        try {
          const pending = writes.then(execute)
          if (selected.executionMode === 'sequential') writes = pending.then(() => {}, () => {})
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

  commitReadBaselines() {
    for (const [name, file] of this.pendingFiles) this.files[name] = file
    this.pendingFiles.clear()
  }

  private mainTools(allowOpenAgent: boolean) {
    const transfer = (handoff: Handoff): Result => {
      if (handoff.action !== 'open_task') validateDeliveryPaths(handoff, this.host.workspaceRoot)
      return { ...result('已交接'), details: { handoff }, terminate: true }
    }
    return [
      tool('read', '轻读目标信息、directory 目录或 start/end 局部字符范围，禁止委托前替作者通读整份源码。',
        mainRead, (p, s) => this.read(p, s)),
      tool('patch', 'changes 为唯一原文的局部替换。text 只能新建不存在的 .md/.txt/.json/.csv。', mainPatch, (p, s) => this.edit(p, s)),
      tool('produce', '委托独立作者首创或续改。原稿和导出路径须分开。', produce, p => transfer(p)),
      tool('deliver', '原稿直接保存或导出，无需作者。', deliver, p => transfer({ action: 'deliver', ...p })),
      ...(allowOpenAgent ? [tool('open_task', '移交获准的开放任务。', z.strictObject({ instruction: z.string().min(1) }),
        p => transfer({ action: 'open_task', ...p }))] : []),
    ]
  }

  private authorTools(simple: boolean, canObserve: boolean) {
    const editing = [
      tool('read', '读当前稿。from 默认入口，start/end 是从零开始的字符区间，find 查词，directory 列目录，audio 给起止秒查音轨与时间线索。',
        read, (p, s) => this.read(p, s), 'parallel'),
      tool('write', '常规单文件一次完整写入并设 done: true。已有稿未随上下文提供时先读，局改用 patch。', write, (p, s) => this.edit(p, s)),
      tool('patch', '在同一当前稿上用唯一 old 一次精确替换多处。冲突时整批不写。', patch, (p, s) => this.edit(p, s)),
    ]
    if (canObserve) editing.push(tool('observe', '按 times 秒或 range 起止秒抽帧，单次最多 8 帧。默认 640×360，region 按视口像素裁剪，includeAudio 返回音轨和能量。' + observeGuide,
      observe, (p, s) => this.observe(p, s), 'parallel'))
    const picture = tool('image', '生成图片，或用 references 中的工程内图片改图。返回文件和图像。', image, async (p, s) => {
      try { return await this.image(p, s) }
      catch (error) { s.throwIfAborted(); return this.mediaFailure(error, p.to) }
    })
    if (simple) return [...editing, picture]
    const engine = this.host.media?.authorSpeechEngine?.(this.runId)
    const speechGuide = engine === 'codex'
      ? '默认在线使用 OpenAI Sound（Codex Sound）。text 只写台词，instructions 指导语气、节奏和重音，语速用文字描述。voice 可选女1、男1、女2、男2，按需传 durationSeconds（最多 180 秒）。'
      : engine === 'remote' ? '默认使用已配置的在线语音 API，按通道能力提供 instructions，省略 durationSeconds。' : ''
    return [...editing,
      tool('speak', '批量配音，每句给独立 WAV 路径 to、固定角色 role 和语言 language，返回实测秒数。' + speechGuide
        + '仅用户要求离线或未配置在线通道时使用本机 Kokoro，指定 engine:local 并省略 instructions 和 durationSeconds。',
        speak, async ({ lines }, signal) => {
          const clips = []
          for (const { to, text, ...options } of lines) {
            try { clips.push(await this.audio(to, { ...options, engine: options.engine ?? engine, prompt: text, kind: 'speech', format: 'wav' }, signal)) }
            catch (e) {
              signal.throwIfAborted()
              return this.mediaFailure(e, to, clips)
            }
          }
          return result(clips)
        }),
      tool('sound', '本机生成 WAV，给文件路径 to。' + JSON.stringify(localSoundCues) + '\n' + localSoundNotation.sfx + '\n' + localSoundNotation.music,
        sound, async ({ to, ...input }, s) => {
          try { return result(await this.audio(to, input, s)) }
          catch (error) { s.throwIfAborted(); return this.mediaFailure(error, to) }
        }),
      picture,
    ]
  }

  private relative(file: string) {
    return path.relative(this.host.workspaceRoot, projectPath(this.host.workspaceRoot, file)).split(path.sep).join('/')
  }

  async snapshot(name: string, signal?: AbortSignal) {
    const doc = await readSource(this.host, this.runId, name, signal)
    return doc && authorFile(doc.model.source, doc.revision)
  }

  private async current(name = this.target, signal?: AbortSignal) {
    if (!name) throw new Error('请提供 from 文件路径')
    const file = projectPath(this.host.workspaceRoot, name)
    const doc = await readSource(this.host, this.runId, file, signal, this.commits.get(file))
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
    const name = this.relative(this.target)
    if (continuing && this.files[name]) return '' // humanChanges already reports changes to known drafts.
    const facts: string[] = []
    if (!continuing) {
      const entries = await this.directory('.')
      const list = entries.slice(0, 40).map(e => e.name + (e.isDirectory() ? '/' : ''))
      facts.push('工作区根目录' + (entries.length > 40 ? '（前 40 项）' : '') + '：' + JSON.stringify(list))
    }
    const kind = fileCapabilities(name).sourceKind
    if (!kind || kind === 'glx-v2') return facts.join('\n')
    const doc = await readSource(this.host, this.runId, name, signal)
    facts.push('目标文件 ' + JSON.stringify(name) + (doc
      ? ` 已有（${doc.model.source.length} 字符，修订号 ${doc.revision}）` : ' 新建（尚未存在）'))
    if (!continuing && doc && doc.model.source.length <= 32_768) {
      this.files[name] = authorFile(doc.model.source, doc.revision)
      facts.push('当前稿源码（已读，可直接 patch）\n' + doc.model.source)
    }
    return facts.join('\n')
  }

  private async read(p: z.infer<typeof read>, signal: AbortSignal) {
    if (p.directory) return result((await this.directory(p.directory)).map(e => e.name + (e.isDirectory() ? '/' : '')))
    if (p.from && /\.(?:png|jpe?g|webp|gif)$/i.test(p.from)) {
      const { file } = await authorizedFile(this.host, this.runId, p.from, 'read')
      const { bytes } = await this.host.documents.readCurrentMediaMaterial(file, undefined, () => signal.throwIfAborted())
      const { imageThumbnail } = await import('../../imageThumbnail.js')
      const preview = await imageThumbnail(bytes)
      return result({ file: this.relative(file), width: preview.width, height: preview.height },
        [{ type: 'image', mimeType: preview.mimeType, data: Buffer.from(preview.bytes).toString('base64') }])
    }
    const doc = await this.current(p.from, signal)
    const source = doc.model.source, file = this.relative((p.from ?? this.target)!)
    const facts = { file, revision: doc.revision, length: source.length, dirty: doc.dirty }
    if (p.audio) return result(readFilmAudio(source, { audio: p.audio, tracks: p.tracks }))
    const main = this.node === 'main_session'
    if (main && !p.find && p.start === undefined && p.end === undefined) return result(facts)
    // A fragment can invalidate a baseline, but cannot establish a whole-file one.
    const expose = (start: number, end: number) => {
      const changed = (base?: { text: string }) => base && base.text.slice(start, end) !== source.slice(start, end)
      if (changed(this.pendingFiles.get(file))) this.pendingFiles.delete(file)
      if (changed(this.files[file])) delete this.files[file]
    }
    if (p.find) {
      const matches = []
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
    if (!start && end >= source.length) this.pendingFiles.set(file, authorFile(source, doc.revision))
    else expose(start, end)
    return result({ ...facts, start, text: source.slice(start, end) })
  }

  private completeAudio(name: string, source: string) {
    return this.recordings.length && /\.html?$/i.test(name) ? completeSoloAudio(source, name, this.recordings) : source
  }

  private async edit(input: z.infer<typeof mainPatch>, signal: AbortSignal) {
    const { to, changes, text } = input
    const main = this.node === 'main_session', plain = /\.(md|txt|json|csv)$/i.test(to)
    if (!!changes === (text !== undefined)) throw new Error('请选择 changes 局改或 text 整写')
    if (main && !plain && !changes) throw new Error('主会话禁止整写此文件，请用 produce')
    const name = this.relative(to)
    const { file } = await authorizedFile(this.host, this.runId, name, 'write')
    const docs = this.host.documents
    const doc = await readSource(this.host, this.runId, file, signal, this.commits.get(file))
    const previous = this.files[name]?.text
    let next = text ?? ''
    let acknowledged: string | undefined
    let notice: string | undefined
    const operationId = randomUUID()
    let committed: DocumentSnapshot
    let modified = true
    if (!doc) {
      if (changes) throw new Error('未找到待改文件 ' + name)
      next = this.completeAudio(name, next)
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
      acknowledged = next
    } else {
      const source = doc.model.source
      if (main && !changes) throw new Error('主会话禁止整写已有文件，请用 changes 局改或 produce')
      try {
        const plan = await planSourceEdit({ filename: name, operationId, version: String(doc.revision),
          source, base: previous, edit: changes
            ? { edits: changes.map(({ old, text }) => ({ oldText: old, newText: text })) }
            : { content: next } })
        if (main && plan.edits.reduce((size, { from, to }) =>
          size + source.slice(from, to).replace(/\s/g, '').length, 0) >= source.replace(/\s/g, '').length)
          throw new Error('主会话禁止整件替换，请用 produce')
        const applied = applySourceEdits(source, plan)
        next = this.completeAudio(name, applied.source)
        notice = applied.advisories.map(a => a.message).join('\n') || undefined
        if (previous !== undefined) {
          try { acknowledged = advanceAuthorSource(previous, source, next) }
          catch { /* A local patch may succeed without a recoverable whole-file base. */ }
        }
      } catch (e) {
        this.conflicts.set(name, name + ' ' + errorMessage(e))
        throw e
      }
      signal.throwIfAborted()
      const applied = await docs.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch,
        actor: 'agent', runId: this.runId, operationId, baseRevision: doc.revision,
        mutation: { type: 'command', command: { type: 'markdown.replace', source: next } } })
      if ('message' in applied) {
        if (applied.status === 'conflict') this.conflicts.set(name, name + ' ' + applied.message)
        throw new Error(applied.message)
      }
      modified = applied.status === 'applied'
      committed = await docs.internalAPI.read(doc.documentId)
      if (committed.revision !== applied.revision) {
        this.conflicts.set(name, name + ' 提交后当前稿发生变化，请重读')
        throw new Error(this.conflicts.get(name))
      }
    }
    const { documentId, revision, dirty } = committed
    this.conflicts.delete(name)
    const { syntaxErrors, assets } = sourceChecks(name, committed.model.source)
    const references = [...assets]
    const present = await Promise.all(references.map(asset =>
      authorizedFile(this.host, this.runId, asset, 'read').then(ref => ref.exists, () => false)))
    const missingAssets = references.filter((_, i) => !present[i])
    const checks = syntaxErrors.length || missingAssets.length ? { syntaxErrors, missingAssets } : undefined
    const done = 'done' in input && input.done === true && !syntaxErrors.length
    const response = { ...result({ file: name, revision, dirty, operationId, notice, checks }),
      details: { done, modified, ...(syntaxErrors.length && { syntaxError: true }) } }
    this.pendingFiles.delete(name)
    const key = normalizeWorkspacePath(file)
    const savedVersion = !dirty && committed.binding.kind === 'file' ? committed.binding.version ?? undefined : undefined
    const commit = { path: file, documentId, revision, savedVersion, operationId, untitled: committed.binding.kind === 'untitled' }
    if (!modified) {
      if (!this.commits.has(key)) this.confirmed.set(key, { ...commit, unchanged: true })
      return response
    }
    this.confirmed.delete(key)
    this.commits.set(key, commit)
    if (acknowledged !== undefined) this.files[name] = authorFile(acknowledged, revision)
    else delete this.files[name]
    await this.host.onCommit?.(commit)
    return response
  }

  private async observe(p: z.infer<typeof observe>, signal: AbortSignal) {
    const snapshot = await this.current(p.from, signal)
    const { observeWork } = await import('../hostObserveService.js')
    const { frames, ...info } = await observeWork({ ...p, range: p.range as [number, number] | undefined,
      host: this.host.documents, snapshot, signal, samplePageFrames: this.host.samplePageFrames })
    return result({ ...info, frames: frames.map(({ url, ...facts }) => facts) }, frames.map(f => imageContent(f.url)))
  }

  private async newAsset(to: string, signal: AbortSignal) {
    const { exists, file } = await authorizedFile(this.host, this.runId, to, 'write')
    if (exists) throw new Error('目标已存在，请指定新文件名 ' + to)
    signal.throwIfAborted()
    return file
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

  private mediaFailure(error: unknown, failed: string, clips: unknown[] = []) {
    const unknown = error instanceof MediaSubmissionError && error.outcome === 'unknown'
    this.hasUnknownEffect ||= unknown
    const message = errorMessage(error) + (unknown ? '，媒体请求结果未知，请先核对原请求，未重发' : '')
    const receipt = { kind: 'error', code: unknown ? 'tool-outcome-unknown' : 'tool-error', message, data: { clips, failed } }
    return { ...result({ clips, failed, error: message, code: receipt.code }), isError: true, details: { receipt } }
  }

  private async audio(to: string, input: MediaGenerateInput, signal: AbortSignal) {
    const { media } = this.host
    if (!media || !/\.wav$/i.test(to)) throw new Error('需要已配置的声音通道及 WAV 目标')
    const file = await this.newAsset(to, signal)
    if (this.hasUnknownEffect) throw new MediaSubmissionError('unknown', '上次提交仍待核对')
    const started = await media.start(this.runId, input, { signal })
    if (started.status === 'unknown') throw new MediaSubmissionError('unknown', started.reason)
    if (started.status !== 'started') throw new Error(started.status + ' ' + started.reason)
    const { job } = started, resource = job.resources?.[0]
    if (job.status !== 'ready' || !resource) throw new MediaSubmissionError('unknown', job.jobId + ' ' + job.status + '，请查询原请求')
    const { bytes } = await media.readResource(this.runId, resource.resourceId)
    const written = await this.publish(file, 'media', resource.resourceId, bytes, signal, {
      relativePath: this.relative(file), soundKind: input.kind === 'video' ? undefined : input.kind, role: input.role,
      model: job.configuredModel, speed: job.speed, voice: job.voice, cue: job.cue, durationSeconds: resource.durationSeconds,
    })
    const durationSeconds = written.durationSeconds ?? resource.durationSeconds
    if (durationSeconds === undefined) throw new Error('录音已写入但未取得时长 ' + written.path)
    const name = this.relative(written.path)
    if (input.kind !== 'video') this.recordings.push({ kind: input.kind,
      result: { kind: 'read', data: { status: written.status, relativePath: name, durationSeconds } } })
    return { path: name, durationSeconds, role: input.role, voice: job.voice, model: job.configuredModel }
  }

  private async image(p: z.infer<typeof image>, signal: AbortSignal) {
    const channel = this.host.imageFor?.(p.references?.length ? 'edit' : 'generate') ?? this.host.image
    if (!channel) throw new Error('未配置图像通道')
    const file = await this.newAsset(p.to, signal)
    const format = /\.png$/i.test(file) ? 'png' : /\.webp$/i.test(file) ? 'webp' : /\.jpe?g$/i.test(file) ? 'jpeg' : undefined
    if (!format) throw new Error('图片目标须为 PNG、JPEG 或 WebP')
    const references = []
    for (const name of p.references ?? []) {
      const { file } = await authorizedFile(this.host, this.runId, name, 'read')
      if (!this.generatedImages.has(file)) {
        if (this.host.authorizeImageReference) await this.host.authorizeImageReference(file)
        else await this.host.authorize(file, 'write', this.runId)
      }
      const { bytes, version } = await this.host.documents.readCurrentMediaMaterial(file, undefined, () => signal.throwIfAborted())
      references.push({ ...mediaFileInput({ name: path.basename(file), bytes }), referenceId: version })
    }
    signal.throwIfAborted()
    if (this.hasUnknownEffect) throw new MediaSubmissionError('unknown', '上次提交仍待核对')
    const jobId = randomUUID()
    const response = await channel.provider.generate({ runId: this.runId, jobId,
      documentId: this.commits.values().next().value?.documentId ?? this.runId,
      selection: channel.selection, operation: references.length ? 'edit' : 'generate', prompt: p.prompt,
      referenceIds: references.map(r => r.referenceId),
      output: { format, size: p.size, quality: p.quality, background: p.background } }, references, { signal })
    if (response.status === 'failed') throw new Error(jobId + ' ' + response.failure.message)
    const { bytes, mimeType } = response.images[0]
    const written = await this.publish(file, 'image', jobId, bytes, signal)
    this.generatedImages.add(written.path)
    return result({ path: this.relative(written.path), jobId }, [{ type: 'image', mimeType, data: Buffer.from(bytes).toString('base64') }])
  }
}
