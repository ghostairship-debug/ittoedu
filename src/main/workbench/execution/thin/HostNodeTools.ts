import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { readdir } from 'node:fs/promises'
import { z } from 'zod'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { ImageContent } from '@earendil-works/pi-ai'
import { assertToolAdmitted, projectNodeTools, type GuolingToolProjection } from '../../../../core/tools/GuolingToolProjection'
import { applyTextPatches, matchTextPatches } from '../../../../core/tools/textPatchMatch'
import { mergedDocumentSource, planDocumentSourceMerge } from '../../../../shared/document/sourceMerge'
import { reconcileHtmlRewrite } from '../../../../shared/html/htmlRewrite'
import { isHtmlDocument } from '../../../../shared/workbench/htmlDocumentExport'
import type { DocumentSnapshot } from '../../../../shared/workbench/document'
import type { ModelJsonObject } from '../../../../shared/workbench/modelProvider'
import { videoOptionsSchema } from '../../../../shared/workbench/videoExport'
import { localSoundCues, localSoundNotation } from '../../../../shared/workbench/localSoundCues'
import { mediaFileInput } from '../../admittedMediaResource'
import type { MediaGenerateInput } from '../../media/MediaCapabilityService'
import { errorMessage, type BrainToolExecutor } from '../executors/types'
import { scopedArtifactParent, type SoundWriteReceipt } from '../HostArtifactDeliveryService'
import { filmQuery, readFilmAudio } from '../filmRead'
import { authorFile, type AuthorSession } from './AuthorSessionStore'
import { imageContent, imageUrl } from './GuolingStreamBridge'
import { authorizedFile, projectPath, readSource, validateDeliveryPaths } from './HostDeliveryCoordinator'
import type { Handoff, SourceCommit, ThinHost } from './types'

export type { GuolingToolProjection, BrainToolExecutor }

export const AUTHOR_SYSTEM_PROMPT = `你是作品的独立作者。按用户要求直接创作，保留当前稿里的手改。所有文件路径相对工程根目录。
自行决定输出粒度。简单页可一次 write 后交稿，复杂多文件网页或长动画可分批落盘。按需 read、observe 看真实画面和声音，自己判断是否 patch 返修。宿主不会凭静态 DOM 隐藏文字打回动画。作品就绪直接简答结束，宿主负责保存和交付。
纯代码动画必须使用 import { film } from 'guoling/film' 和 film(duration, draw)，draw 按宿主统一时钟绘制。音轨使用 audio[data-at]，按实测秒数标注 data-duration，同步对白、口型和动作。绝不自写 Play 按钮或播放控件，宿主提供画面点播、暂停和底部自动隐藏时间轴。`

export const MAIN_SYSTEM_PROMPT = `可直接回答、轻读或局改。创作和较大修改交给 produce，已有稿只需交付时用 deliver。交接即结束，不要在同批追加操作。只有用户还需要额外答复时才设 needReply。`

const name = z.string().min(1)
const destinations = { to: name, offline: name.optional(), playback: name.optional(), mp4: name.optional(),
  video: videoOptionsSchema.partial().optional() }
const produce = z.strictObject({ ...destinations, action: z.enum(['create', 'edit']),
  mode: z.enum(['html', 'project', 'animation']).optional(), needReply: z.boolean().optional(), instruction: name.optional() })
const deliver = z.strictObject({ ...destinations, save: z.boolean().optional() })
const rangeRead = { from: name.optional(), directory: name.optional(), start: z.int().nonnegative().optional(),
  end: z.int().nonnegative().optional(), find: name.optional() }
const read = z.strictObject({ ...rangeRead, audio: filmQuery.shape.audio.optional(), tracks: filmQuery.shape.tracks })
const changes = z.array(z.strictObject({ old: name, text: z.string() })).min(1)
const patch = z.strictObject({ to: name, changes })
const mainPatch = z.strictObject({ to: name, changes: changes.optional(), text: z.string().optional() })
const write = z.strictObject({ to: name, text: z.string() })
const observe = z.strictObject({ from: name.optional(), times: z.array(z.number()).optional(),
  range: z.array(z.number()).length(2).optional(), count: z.int().optional(),
  width: z.int().optional(), height: z.int().optional(), duration: z.number().optional(), fps: z.number().optional(),
  region: z.strictObject({ x: z.int(), y: z.int(), width: z.int(), height: z.int() }), includeAudio: z.boolean().optional() })
  .partial({ region: true })
const speak = z.strictObject({ lines: z.array(z.strictObject({ to: name, text: name, role: name.optional(),
  voice: name.optional(), language: name.optional(), speed: z.number().optional(), engine: z.enum(['local', 'remote']).optional(),
  instructions: name.optional() })).min(1) })
const sound = z.strictObject({ to: name, kind: z.enum(['music', 'sfx']), prompt: name, durationSeconds: z.number().optional() })
const image = z.strictObject({ to: name, prompt: name, references: z.array(name).optional(), size: name.optional(),
  quality: z.enum(['auto', 'low', 'medium', 'high']).optional(), background: z.enum(['auto', 'opaque', 'transparent']).optional() })

type Result = AgentToolResult<unknown>
const result = (data: unknown, images: ImageContent[] = []): Result => ({
  content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }, ...images], details: {},
})

function tool<T>(name: string, description: string, schema: z.ZodType<T>,
  run: (input: T, signal: AbortSignal) => Promise<Result> | Result,
  executionMode: 'parallel' | 'sequential' = 'sequential'): AgentTool<object, unknown> {
  const { $schema, ...parameters } = z.toJSONSchema(schema, { target: 'draft-7' })
  return { name, label: name, description, parameters, executionMode,
    async execute(_id, raw, signal = new AbortController().signal) {
      signal.throwIfAborted()
      return run(schema.parse(raw), signal)
    } }
}

export class HostNodeTools {
  readonly tools: AgentTool<object, unknown>[]
  readonly projection: GuolingToolProjection
  readonly brain: BrainToolExecutor
  readonly commits = new Map<string, SourceCommit>()
  readonly conflicts = new Map<string, string>()
  private readonly files: AuthorSession['files']

  constructor(private readonly host: ThinHost, private readonly runId: string,
    private readonly node: 'main_session' | 'author', private readonly target?: string,
    session?: AuthorSession, allowOpenAgent = false) {
    this.files = session?.files ?? {}
    this.tools = node === 'author' ? this.authorTools() : this.mainTools(allowOpenAgent)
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
            isError: response.isError }
        } catch (e) {
          signal.throwIfAborted()
          return { text: errorMessage(e), isError: true }
        }
      },
    }
  }

  private mainTools(allowOpenAgent: boolean) {
    const transfer = (handoff: Handoff): Result => {
      if (handoff.action !== 'open_task') validateDeliveryPaths(handoff, this.host.workspaceRoot)
      return { ...result('已交接'), details: { handoff }, terminate: true }
    }
    return [
      tool('read', '轻读目标信息、directory 目录或 start/end 局部字符范围，禁止委托前替作者通读整份源码。',
        z.strictObject(rangeRead), (p, s) => this.read(p, s)),
      tool('patch', 'changes 为唯一原文的局部替换。仅 .md/.txt/.json/.csv 可用 text 整写。', mainPatch, (p, s) => this.edit(p, s)),
      tool('produce', '委托独立作者首创或续改。原稿和导出路径须分开。', produce, p => transfer(p)),
      tool('deliver', '原稿直接保存或导出，无需作者。', deliver, p => transfer({ action: 'deliver', ...p })),
      ...(allowOpenAgent ? [tool('open_task', '移交获准的开放任务。', z.strictObject({ instruction: name }),
        p => transfer({ action: 'open_task', ...p }))] : []),
    ]
  }

  private authorTools() {
    return [
      tool('read', '读当前稿。from 默认入口，start/end 是从零开始的字符区间，find 查词，directory 列目录，audio 给起止秒查音轨与时间线索。',
        read, (p, s) => this.read(p, s), 'parallel'),
      tool('write', '创建或整体写入一个工程源文件，立即可编辑。已有稿先读再改，局改用 patch。', write, (p, s) => this.edit(p, s)),
      tool('patch', '在同一当前稿上用唯一 old 一次精确替换多处。冲突时整批不写。', patch, (p, s) => this.edit(p, s)),
      tool('observe', '按 times 秒或 range 起止秒观察真实帧，region 裁剪像素，includeAudio 返回音轨和能量。',
        observe, (p, s) => this.observe(p, s), 'parallel'),
      tool('speak', '批量配音，每句给独立 WAV 路径 to，按角色 role、语言 language 选择本机 Kokoro 或指定声音和引擎。返回实测秒数。',
        speak, async ({ lines }, signal) => {
          const clips = []
          for (const { to, text, ...options } of lines) {
            try { clips.push(await this.audio(to, { ...options, prompt: text, kind: 'speech', format: 'wav' }, signal)) }
            catch (e) {
              signal.throwIfAborted()
              return { ...result({ clips, failed: to, error: errorMessage(e) }), isError: true }
            }
          }
          return result(clips)
        }),
      tool('sound', '本机生成 WAV，给文件路径 to。' + JSON.stringify(localSoundCues) + '\n' + localSoundNotation.sfx + '\n' + localSoundNotation.music,
        sound, async ({ to, ...input }, s) => result(await this.audio(to, input, s))),
      tool('image', '生成图片，或用 references 中的工程内图片改图。返回文件和图像。', image, (p, s) => this.image(p, s)),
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
    const doc = await readSource(this.host, this.runId, name, signal)
    if (!doc) throw new Error('未找到文件 ' + name)
    return doc
  }

  private async read(p: z.infer<typeof read>, signal: AbortSignal) {
    if (p.directory) {
      const root = this.host.workspaceRoot
      const dir = await scopedArtifactParent(root, path.resolve(root, p.directory))
      await this.host.authorize(dir, 'read', this.runId)
      const entries = await readdir(dir, { withFileTypes: true })
      return result(entries.map(e => e.name + (e.isDirectory() ? '/' : '')))
    }
    const doc = await this.current(p.from, signal)
    const source = doc.model.source, file = this.relative((p.from ?? this.target)!)
    const facts = { file, revision: doc.revision, length: source.length, dirty: doc.dirty }
    if (p.audio) return result(readFilmAudio(source, { audio: p.audio, tracks: p.tracks }))
    const main = this.node === 'main_session'
    if (main && !p.find && p.start === undefined && p.end === undefined) return result(facts)
    if (p.find) {
      const matches = []
      let at = source.indexOf(p.find, p.start)
      while (at >= 0 && at < (p.end ?? source.length) && matches.length < (main ? 4 : 30)) {
        matches.push({ at, text: source.slice(Math.max(0, at - 80), at + p.find.length + 80) })
        at = source.indexOf(p.find, at + p.find.length)
      }
      return result({ ...facts, matches })
    }
    const start = p.start ?? 0, end = Math.min(p.end ?? source.length, main ? start + 1600 : source.length)
    if (!start && end >= source.length) {
      this.files[file] = authorFile(source, doc.revision)
    }
    return result({ ...facts, start, text: source.slice(start, end) })
  }

  private async edit(input: z.infer<typeof mainPatch>, signal: AbortSignal) {
    const { to, changes, text } = input
    const main = this.node === 'main_session', plain = /\.(md|txt|json|csv)$/i.test(to)
    if (!!changes === (text !== undefined)) throw new Error('请选择 changes 局改或 text 整写')
    if (main && !plain && !changes) throw new Error('主会话禁止整写此文件，请用 produce')
    const name = this.relative(to)
    const { file } = await authorizedFile(this.host, this.runId, name, 'write')
    const docs = this.host.documents
    const doc = await readSource(this.host, this.runId, file, signal)
    const previous = this.files[name]?.text
    let next = text ?? ''
    let notice: string | undefined
    const operationId = randomUUID()
    let committed: DocumentSnapshot
    if (!doc) {
      if (changes) throw new Error('未找到待改文件 ' + name)
      const active = () => signal.throwIfAborted()
      const dir = await scopedArtifactParent(this.host.workspaceRoot, path.dirname(file), active)
      const parent = await docs.files.registerRoot(dir)
      active()
      const created = await docs.files.createFile({ workspaceId: parent.workspaceId, targetDirectoryId: parent.rootEntryId,
        name: path.basename(file), operationId, format: 'file', bytes: Buffer.from(next), exclusive: true }, active)
      if (created.status !== 'success') throw new Error('创建失败 ' + JSON.stringify(created.items))
      committed = await docs.open(file)
    } else {
      const source = doc.model.source
      let range: { from: number; to: number } | undefined
      try {
        if (changes) {
          const matches = matchTextPatches(source, { edits: changes.map(({ old, text }) => ({ oldText: old, newText: text })) },
            false, previous ?? source)
          if (main && !plain && !applyTextPatches(source, matches.map(m => ({ ...m, text: '' }))).trim())
            throw new Error('主会话禁止整件替换，请用 produce')
          if (matches.length === 1) range = matches[0]
          next = applyTextPatches(source, matches)
        } else if (!main && previous === undefined && source) {
          throw new Error('已有文件，请先 read 当前稿或按原文 patch')
        } else if (previous !== undefined && previous !== source) {
          const merge = planDocumentSourceMerge(previous, source, next)
          if (merge.conflicts.length) throw new Error('手改冲突 ' + JSON.stringify(merge.conflicts.map(c => [c.from, c.to])))
          next = mergedDocumentSource(merge)
        }
        if (isHtmlDocument(doc)) {
          const rewritten = reconcileHtmlRewrite(source, next, range ?? 'replace-file')
          next = rewritten.source
          notice = rewritten.notice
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
      committed = await docs.internalAPI.read(doc.documentId)
      if (committed.revision !== applied.revision) {
        this.conflicts.set(name, name + ' 提交后当前稿发生变化，请重读')
        throw new Error(this.conflicts.get(name))
      }
    }
    const { documentId, revision, dirty } = committed
    this.conflicts.delete(name)
    const savedVersion = !dirty && committed.binding.kind === 'file' ? committed.binding.version ?? undefined : undefined
    this.commits.set(file, { path: file, documentId, revision, savedVersion })
    this.files[name] = authorFile(committed.model.source, revision)
    return result({ file: name, revision, dirty, operationId, notice })
  }

  private async observe(p: z.infer<typeof observe>, signal: AbortSignal) {
    const snapshot = await this.current(p.from, signal)
    const { observeWork } = await import('../hostObserveService.js')
    const { frames, ...info } = await observeWork({ ...p, range: p.range as [number, number] | undefined,
      host: this.host.documents, snapshot, signal })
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

  private async audio(to: string, input: MediaGenerateInput, signal: AbortSignal) {
    const { media } = this.host
    if (!media || !/\.wav$/i.test(to)) throw new Error('需要已配置的声音通道及 WAV 目标')
    const file = await this.newAsset(to, signal)
    const started = await media.start(this.runId, input, { signal })
    if (started.status !== 'started') throw new Error(started.status + ' ' + started.reason)
    const { job } = started, resource = job.resources?.[0]
    if (job.status !== 'ready' || !resource) throw new Error(job.jobId + ' ' + job.status + '，请查询原请求')
    const { bytes } = await media.readResource(this.runId, resource.resourceId)
    const written = await this.publish(file, 'media', resource.resourceId, bytes, signal, {
      relativePath: this.relative(file), soundKind: input.kind === 'video' ? undefined : input.kind, role: input.role,
      model: job.configuredModel, speed: job.speed, voice: job.voice, cue: job.cue, durationSeconds: resource.durationSeconds,
    })
    const durationSeconds = written.durationSeconds ?? resource.durationSeconds
    if (durationSeconds === undefined) throw new Error('录音已写入但未取得时长 ' + written.path)
    return { path: this.relative(written.path), durationSeconds, role: input.role, voice: job.voice, model: job.configuredModel }
  }

  private async image(p: z.infer<typeof image>, signal: AbortSignal) {
    const channel = this.host.image
    if (!channel) throw new Error('未配置图像通道')
    const file = await this.newAsset(p.to, signal)
    const format = /\.png$/i.test(file) ? 'png' : /\.webp$/i.test(file) ? 'webp' : /\.jpe?g$/i.test(file) ? 'jpeg' : undefined
    if (!format) throw new Error('图片目标须为 PNG、JPEG 或 WebP')
    const references = await Promise.all((p.references ?? []).map(async name => {
      const { file } = await authorizedFile(this.host, this.runId, name, 'read')
      const { bytes, version } = await this.host.documents.readCurrentMediaMaterial(file, undefined, () => signal.throwIfAborted())
      return { ...mediaFileInput({ name: path.basename(file), bytes }), referenceId: version }
    }))
    signal.throwIfAborted()
    const jobId = randomUUID()
    const response = await channel.provider.generate({ runId: this.runId, jobId,
      documentId: this.commits.values().next().value?.documentId ?? this.runId,
      selection: channel.selection, operation: references.length ? 'edit' : 'generate', prompt: p.prompt,
      referenceIds: references.map(r => r.referenceId),
      output: { format, size: p.size, quality: p.quality, background: p.background } }, references, { signal })
    if (response.status === 'failed') throw new Error(jobId + ' ' + response.failure.message)
    const { bytes, mimeType } = response.images[0]
    const written = await this.publish(file, 'image', jobId, bytes, signal)
    return result({ path: this.relative(written.path), jobId }, [{ type: 'image', mimeType, data: Buffer.from(bytes).toString('base64') }])
  }
}
