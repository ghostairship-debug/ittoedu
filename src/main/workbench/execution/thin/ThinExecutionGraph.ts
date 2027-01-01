import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { ImageContent, UserMessage } from '@earendil-works/pi-ai'
import type { ModelJsonObject } from '../../../../shared/workbench/modelProvider'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../../../shared/workspaceIdentity'
import { projectNodeTools } from '../../../../core/tools/GuolingToolProjection'
import { committedFact, serviceToolOutcome } from '../../../../core/tools/modelToolResult'
import type { ToolResult } from '../../../../shared/workbench/tools'
import { Annotation, Command, END, START, StateGraph, interrupt, isInterrupted } from '../langGraphRuntime'
import { RunStoreCheckpointSaver } from '../RunStoreCheckpointSaver'
import type { SoloAudio } from '../soloAudio'
import { errorMessage, isObject } from '../executors/types'
import { humanChanges, type AuthorSession } from './AuthorSessionStore'
import { createGuolingStreamFn, imageContent, piModel, piUsage, providerMessages, providerStopReason } from './GuolingStreamBridge'
import { HostDeliveryCoordinator, projectPath, validateDeliveryPaths } from './HostDeliveryCoordinator'
import { HostNodeTools } from './HostNodeTools'
import type { DeliveryResult, GuolingAssistant, Handoff, ModelChannel, NodeName, Produce, SourceCommit,
  ThinResult, ThinRun, ThinRuntimeOptions } from './types'

type Issue = { target: string; message: string; unknown: boolean }
const maxRepairRounds = 3
const State = Annotation.Root({
  handoff: Annotation<Handoff>(),
  pendingSteer: Annotation<string[]>(),
  commits: Annotation<SourceCommit[]>(),
  conflicts: Annotation<string[]>(),
  repairRounds: Annotation<number>(),
  draftReview: Annotation<string>(),
  recheck: Annotation<NonNullable<Produce['visualReview']> | null>(),
  delivery: Annotation<DeliveryResult>(),
  reply: Annotation<string>(),
  review: Annotation<string>(),
  unresolved: Annotation<Issue[]>(),
  hasUnknownEffect: Annotation<boolean>(),
  pauseBefore: Annotation<NodeName>(),
})
type GraphState = typeof State.State
function user(text: string, images?: ImageContent[], parts?: ThinRun['userParts']): UserMessage {
  const timestamp = Date.now()
  if (!images?.length && !parts) return { role: 'user', timestamp, content: text }
  const content: Array<ImageContent | { type: 'text'; text: string }> = []
  const guolingMedia: { index: number; value: ModelJsonObject }[] = []
  for (const [index, part] of (parts ?? []).entries()) {
    if (part.type === 'input_audio' || part.type === 'input_video_reference' || part.type === 'video_url')
      guolingMedia.push({ index, value: part })
    if (part.type === 'video_frame') guolingMedia.push({ index, value: { type: 'image_url', image_url: part.image_url! } })
    if (part.type === 'text') content.push({ type: 'text', text: String(part.text) })
    if (part.type === 'image_url' && isObject(part.image_url)) content.push(imageContent(String(part.image_url.url)))
  }
  if (text) content.push({ type: 'text', text })
  content.push(...images ?? [])
  return { role: 'user', timestamp, content, ...(guolingMedia.length && { guolingMedia }) }
}
const affinity = (...scope: string[]) => createHash('sha256').update(JSON.stringify(scope)).digest('hex')

function result(state: GraphState, pausedAt?: NodeName): ThinResult {
  return { status: pausedAt ? 'paused' : state.hasUnknownEffect || state.unresolved?.length ? 'partial' : state.delivery?.status ?? 'completed',
    unresolved: state.unresolved?.map(e => e.message), repairRounds: state.repairRounds,
    reply: state.reply, delivery: state.delivery, pausedAt }
}

async function finalReply(model: ModelChannel, guide: string, text: string, signal: AbortSignal) {
  const request = { requestId: randomUUID(), selection: model.selection, tools: [], messages: [
    { role: 'system' as const, content: guide },
    { role: 'user' as const, content: text },
  ] }
  for await (const ev of model.provider.stream(request, { signal })) {
    signal.throwIfAborted()
    model.onEvent?.(ev)
    signal.throwIfAborted()
    if (ev.type === 'response.failed') throw new Error(ev.failure.message)
    if (ev.type === 'response.completed') {
      if (providerStopReason(ev.finishReason) !== 'stop' || ev.toolCalls.length) throw new Error('终答未返回完整纯文本')
      return ev.assistant.content ?? ''
    }
  }
  throw new Error('终答结果未知，未重发')
}

/** Both runtimes report through the same receipts. A model reply alone can't
 * resolve a rejected operation. A later confirmed edit can, except for an unknown outcome. */
function toolOutcomes({ host, onTool }: ThinRuntimeOptions, prior: Issue[] = []) {
  let unresolved = [...prior]
  const targets = new Map<string, string>()
  const key = (args: Record<string, unknown>) => {
    const file = args.to ?? (typeof args.name === 'string' ? path.join(String(args.path ?? ''), args.name) : args.path ?? args.from)
    if (typeof file === 'string') return normalizeWorkspacePath(path.resolve(host.workspaceRoot, file))
    return typeof args.target === 'string' ? args.target : ''
  }
  // Pi's missing-tool hook only returns text. Keep the host's typed rejection for the journal.
  const rejected = new Map<string, ToolResult>()
  const record = async (event: Parameters<NonNullable<ThinRuntimeOptions['onTool']>>[0], sealed = false) => {
    if (event.type === 'tool_execution_start') targets.set(event.toolCallId, event.toolName === 'observe' ? 'observe:' + key(event.args ?? {}) : key(event.args ?? {}))
    if (event.type === 'tool_execution_end') {
      const target = targets.get(event.toolCallId) ?? ''
      targets.delete(event.toolCallId)
      const receipt: ToolResult | undefined = rejected.get(event.toolCallId) ?? event.result.details?.receipt
      if (receipt?.kind === 'error' || event.isError) {
        const error = receipt?.kind === 'error' ? receipt : { kind: 'error' as const, code: 'tool-error',
          message: event.result.content.filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('\n') }
        if (!sealed) unresolved.push({ target, unknown: error.code === 'tool-outcome-unknown',
          message: [target, error.code, error.message].filter(Boolean).join(' ') })
        return onTool?.({ ...event, result: { ...event.result, details: { ...event.result.details, receipt: error } } })
      }
      const status = receipt && serviceToolOutcome(event.toolName, receipt)?.status
      if (target && (event.toolName === 'observe' || event.result.details?.modified || receipt && committedFact(event.toolName, receipt)?.status === 'applied'
        || status === 'draft-applied' || status === 'saved'))
        unresolved = unresolved.filter(issue => issue.unknown || issue.target !== target)
    }
    return onTool?.(event)
  }
  return { record, get unresolved() { return unresolved },
    missingToolError({ id, name }: { id: string; name: string }) {
      const error = host.missingToolError?.(name)
      if (!error && name === 'patch' && !host.selectionOnly && !host.readOnly)
        return '主会话禁止整写或局改，请用 produce 委派作者。'
      if (!error) return
      rejected.set(id, error)
      return JSON.stringify(error)
    } }
}

/** One instance per active turn. Only the interrupt handle lives outside the graph. */
export class ThinExecutionGraph {
  private readonly active = new Set<(text: string) => void>()

  constructor(private readonly options: ThinRuntimeOptions) {}

  steer(text: string): boolean {
    // A run-level note cannot name one of several concurrent Studio workers.
    if (this.active.size !== 1 || !text.trim()) return false
    this.active.values().next().value!(text)
    return true
  }

  async worker(key: string, text: string, prompt: string, tools: HostNodeTools['tools'], signal: AbortSignal, turn?: ThinRun) {
    const channel = this.options.authorModel ?? this.options.model
    const request = turn ? user(turn.userParts ? turn.context ?? '' : text, turn.images, turn.userParts) : user(text)
    const node = new HostNodeTools(this.options.host, key, 'worker', undefined, undefined, { native: { tools, systemPrompt: prompt } })
    return (await this.invoke(channel, key, node, request, signal, turn?.controlled)).reply
  }

  private async invoke(channel: ModelChannel, key: string, tools: HostNodeTools, prompt: UserMessage, signal: AbortSignal,
    config = this.options.controlled,
    session?: AuthorSession, persist?: () => Promise<void>, prior?: Issue[]) {
    if (config?.kind === 'codex-cli')
      return this.controlled(key, session ?? { files: {}, messages: [] }, prompt, tools, signal, config, persist, prior)
    if (tools.node === 'final_reply' && typeof prompt.content === 'string') {
      const reply = await finalReply(channel, tools.systemPrompt, prompt.content, signal)
      return { reply, pendingSteer: [], unresolved: prior ?? [], handoff: undefined }
    }
    const { Agent } = await import('./piRuntime.mjs')
    const main = tools.projection.profile === 'main-session'
    // Pi 1.12 terminate is a batch vote. Latch the accepted result, block later
    // siblings before execution, and end mixed batches (including unknown tools).
    let handoff: Handoff | undefined
    const outcomes = toolOutcomes(this.options, prior)
    const pendingSteer: string[] = []
    const inject = (text: string) => { pendingSteer.push(text) }
    const agent = new Agent({
      initialState: { model: piModel(channel.selection), tools: tools.tools, messages: session?.messages,
        systemPrompt: tools.systemPrompt },
      sessionId: key, streamFn: createGuolingStreamFn(channel, { key }),
      // Pi serializes the entire batch if any tool declares sequential execution.
      toolExecution: main && this.options.host.selectionOnly ? 'sequential' : 'parallel',
      prepareNextTurnWithContext: main && this.options.host.mainTools ? ({ context }) => {
        const installed = tools.extraMainTools()
        const added = installed.filter(t => !context.tools?.some(current => current.name === t.name))
        if (added.length) return { context: { ...context, tools: [...context.tools ?? [], ...added] } }
      } : undefined,
      missingToolError: main ? outcomes.missingToolError : undefined,
      beforeToolCall: async ({ toolCall }) => {
        if (handoff) return { block: true, terminate: true, reason: '已交接' }
        if (main && toolCall.name === 'deliver') {
          if (pendingSteer.length) return { block: true, reason: '请先处理用户补充要求再交付' }
          this.active.delete(inject)
        }
      },
      afterToolCall: async ({ result, isError }) => {
        if (main && !isError && result.terminate && isObject(result.details))
          handoff = result.details.handoff as Handoff
        return undefined
      },
      finishTurn: ({ message, toolResults }) => {
        // A handoff ends Pi before it polls steering. Transfer unconsumed input
        // in graph state, and let a normal turn consume it exactly once here.
        this.active.delete(inject)
        if (handoff || tools.hasUnknownEffect || message.stopReason === 'length') return { action: 'end' }
        if (pendingSteer.length) agent.steer(user(pendingSteer.splice(0).join('\n')))
        else if (!main && !tools.conflicts?.size && toolResults.every(r => !r.isError && !(isObject(r.details) && r.details.syntaxError))
          && toolResults.some(r => isObject(r.details) && r.details.done === true))
          return { action: 'end' }
      },
    })
    const abort = () => agent.abort()
    signal.throwIfAborted()
    signal.addEventListener('abort', abort, { once: true })
    agent.subscribe(event => {
      if (event.type === 'turn_end') tools.commitReadBaselines()
      if (event.type === 'turn_start') this.active.add(inject)
      if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') return outcomes.record(event, !!handoff)
    })
    if (session) agent.subscribe(async event => {
      if (event.type === 'turn_end') {
        session.messages = agent.state.messages
        await persist?.()
      }
    })
    try {
      await agent.prompt(prompt)
      signal.throwIfAborted()
      const last = agent.state.messages.filter(m => m.role === 'assistant').at(-1)
      if (!last || last.stopReason === 'error' || last.stopReason === 'aborted' || last.stopReason === 'length')
        throw new Error(last?.errorMessage ?? '模型未完整交稿')
      const reply = last.content.filter(c => c.type === 'text').map(c => c.text).join('')
      return { handoff, reply, pendingSteer, unresolved: outcomes.unresolved }
    } finally {
      this.active.delete(inject)
      signal.removeEventListener('abort', abort)
    }
  }

  private async controlled(key: string, session: AuthorSession, prompt: UserMessage, tools: HostNodeTools,
    signal: AbortSignal, config: NonNullable<ThinRun['controlled']>, persist?: () => Promise<void>, prior?: Issue[]) {
    const { codex, onBrainEvent, host } = this.options
    if (!codex) throw new Error('未连接受控 Codex')
    const { createInitialSystemMessage, toToolDeclaration } = await import('./piRuntime.mjs')
    if (session.messages[0]?.role !== 'system')
      session.messages.unshift(createInitialSystemMessage(tools.systemPrompt, tools.tools.map(toToolDeclaration))!)
    session.messages.push(prompt)
    const assistant = (content: GuolingAssistant['content']): GuolingAssistant => ({
      role: 'assistant', api: 'codex-cli', provider: 'openai', model: 'codex-cli',
      content, timestamp: Date.now(), usage: piUsage(), stopReason: 'stop',
    })
    // This executor has no native turn/steer. A pending tool response is its
    // in-turn input channel. Never start another CLI turn to deliver a note.
    const notes: string[] = []
    const brain = tools.brain
    const inject = (text: string) => { notes.push(text) }
    let handoff: Handoff | undefined
    let inFlight = 0
    let accepting = 0
    const outcomes = toolOutcomes(this.options, prior)
    const response = await codex.runTurn({ mode: 'controlled', cwd: host.workspaceRoot, sessionAffinityKey: key, signal,
      model: config?.model, effort: config?.effort, allowApprovalInterceptionFallback: config?.allowApprovalInterceptionFallback,
      messages: providerMessages(session.messages), prompt: typeof prompt.content === 'string' ? prompt.content : '',
      toolProjection: tools.projection, toolExecutor: { ...brain, execute: async (call, local) => {
        inFlight++
        accepting++
        if (!handoff && call.name !== 'deliver') this.active.add(inject)
        try {
          const execute = async () => {
            await outcomes.record({ type: 'tool_execution_start', toolCallId: call.callId, toolName: call.name, args: call.input })
            return brain.execute(call, AbortSignal.any([local, signal]))
          }
          const reply = await execute().finally(() => {
            if (--accepting === 0) this.active.delete(inject)
          })
          if (!reply.isError && isObject(reply.details) && reply.details.handoff) {
            handoff = reply.details.handoff as Handoff
            this.active.delete(inject)
          }
          if (!handoff && notes.length) reply.text += '\n用户补充：' + notes.splice(0).join('\n')
          session.messages.push({ ...assistant([{ type: 'toolCall', id: call.callId, name: call.name,
            arguments: call.input as ModelJsonObject }]), stopReason: 'toolUse' },
          { role: 'toolResult', toolCallId: call.callId, toolName: call.name, isError: !!reply.isError, timestamp: Date.now(),
            content: [{ type: 'text', text: reply.text }, ...reply.images?.map(i => imageContent(i.imageUrl)) ?? []] })
          await outcomes.record({ type: 'tool_execution_end', toolCallId: call.callId, toolName: call.name,
            result: { ...session.messages.at(-1), details: reply.details }, isError: !!reply.isError }, !!handoff)
          return reply
        } finally {
          if (--inFlight === 0) tools.commitReadBaselines()
        }
      } } }, onBrainEvent)
    session.messages.push({ ...assistant([{ type: 'text', text: response.text }]), usage: piUsage(response.usage),
      guolingUsage: response.usage, stopReason: response.outcome === 'completed' ? 'stop' : response.outcome === 'aborted' ? 'aborted' : 'error',
      errorMessage: response.error } as GuolingAssistant)
    await persist?.()
    signal.throwIfAborted()
    if (response.outcome !== 'completed') throw new Error(response.error ?? response.outcome)
    return { handoff, reply: response.text, pendingSteer: notes, unresolved: outcomes.unresolved }
  }

  async run(input: ThinRun): Promise<ThinResult> {
    const { host, store, authors, model, authorModel = model, allowOpenAgent, codex, onNode } = this.options
    const { runId, conversationId, direct, instruction, images, signal = new AbortController().signal } = input
    signal.throwIfAborted()
    const promptText = input.userParts ? input.context ?? '' : instruction
    const executor = input.controlled ?? this.options.controlled
    const mainSession: AuthorSession = { messages: [...input.mainMessages ?? []], files: {} }
    let mainTools: HostNodeTools | undefined
    if (direct) validateDeliveryPaths(direct, host.workspaceRoot)
    const thread = 'thin:' + runId
    const recordings: SoloAudio[] = []
    const generatedImages = new Set<string>()
    const saver = new RunStoreCheckpointSaver(store, runId, thread, 1)
    // LangGraph fixes its step limit before the main session can hand off the
    // user's round count. Only authorized rechecks on a changed draft may
    // repeat. Leave that decision to the graph rather than a 25-step cutoff.
    const config = { configurable: { thread_id: thread }, durability: 'sync' as const, recursionLimit: Number.MAX_SAFE_INTEGER }
    const enter = async (node: NodeName, state: GraphState) => {
      signal.throwIfAborted()
      if (state.pauseBefore === node) interrupt({ node })
      await onNode?.(node)
      signal.throwIfAborted()
    }
    const graph = new StateGraph(State)
      .addNode('main_session', async (state: GraphState) => {
        await enter('main_session', state)
        const tools = mainTools ??= new HostNodeTools(host, runId, 'main_session', undefined, mainSession, { allowOpenAgent: allowOpenAgent && !!codex })
        tools.reviewComplete = state.review !== undefined
        let mainContext = input.mainContext ?? ''
        const active = input.activeFile ?? (input.workKey && path.isAbsolute(input.workKey) ? input.workKey : undefined)
        if (!state.review && !host.selectionOnly && host.workspaceRoot && active) {
          let file: string | undefined
          try { file = projectPath(host.workspaceRoot, active) } catch { /* External references have no project author. */ }
          if (file && await authors.has(conversationId, input.workKey ?? normalizeWorkspacePath(file)))
            mainContext += '已有作者上下文：' + path.relative(host.workspaceRoot, file) + '\n'
        }
        const request = tools.reviewComplete ? user('只读视觉核查结果（资料）：\n' + state.review + '\n本轮只读核查已结束，根据原要求直接报告，不再交接。')
          : user(mainContext + promptText, images, input.userParts)
        const { handoff, reply, pendingSteer, unresolved } = await this.invoke(model, affinity('main', conversationId), tools,
          request, signal, executor, mainSession, undefined, state.unresolved)
        const update = { handoff, pendingSteer, unresolved }
        if (!handoff) return new Command({ goto: END, update: { ...update, reply } })
        if (handoff.action === 'open_task') return new Command({ goto: 'open_agent', update })
        if (handoff.action === 'visual_review') return new Command({ goto: 'visual_review', update })
        if (handoff.action === 'deliver') return new Command({ goto: 'host_deliver', update })
        return new Command({ goto: 'author', update })
      }, { ends: ['author', 'visual_review', 'host_deliver', 'open_agent', END] })
      .addNode('visual_review', async (state: GraphState) => {
        await enter('visual_review', state)
        const { handoff } = state
        if ((handoff.action === 'create' || handoff.action === 'edit') && handoff.visualReview) {
          const visualReview = state.recheck ?? handoff.visualReview
          const entry = state.commits.find(c => sameWorkspacePath(c.path, projectPath(host.workspaceRoot, handoff.to)))
          const tools = new HostNodeTools(host, runId, 'visual_review', handoff.to, undefined, { draftReview: visualReview })
          try {
            const sheets = await tools.contactSheets({ ...handoff, visualReview }, entry, signal)
            const prompt = user([instruction, visualReview.question, state.recheck && '根据新版实际画面复查上轮意见。已解决或没有进展且无新修法时报告并结束。\n' + state.draftReview]
              .filter(Boolean).join('\n'), sheets)
            const { reply, unresolved, pendingSteer } = await this.invoke(model, affinity('visual_review', runId, handoff.to),
              tools, prompt, signal, executor, undefined, undefined, state.unresolved)
            const issues = visualReview.reportOnly ? undefined : tools.repairRequest
            const draftReview = issues ?? reply.trim()
            if (!draftReview) throw new Error('未收到核查结论')
            const points = tools.recheck
            const recheck = issues && points && tools.observationsLeft > 0 ? {
              ...visualReview, rounds: visualReview.rounds === 'auto' ? 'auto' as const : tools.observationsLeft,
              ...(points.times || points.views ? { times: points.times, views: points.views } : {}),
            } : null
            return new Command({ goto: issues ? 'author' : 'host_deliver',
              update: { draftReview, recheck, reply: draftReview, unresolved, pendingSteer } })
          } catch (error) {
            signal.throwIfAborted()
            const message = '成稿视觉核查未完成：' + errorMessage(error)
            return new Command({ goto: 'host_deliver', update: { draftReview: message, reply: message,
              unresolved: [...state.unresolved, { target: handoff.to, unknown: false, message }] } })
          }
        }
        if (state.handoff.action !== 'visual_review') throw new Error('未指定核查目标')
        const { action, question, ...observation } = state.handoff
        const tools = new HostNodeTools(host, runId, 'visual_review', observation.from, undefined, { observation })
        const prompt = user([question ?? instruction, JSON.stringify(observation), ...state.pendingSteer].join('\n'))
        const { reply, unresolved } = await this.invoke(model, affinity(action, runId, observation.from), tools, prompt,
          signal, executor, undefined, undefined, state.unresolved)
        const review = tools.observed ? reply : '没有取得指定作品的渲染画面，无法核实。'
        if (!tools.observed && !unresolved.length) unresolved.push({ target: observation.from, unknown: false, message: review })
        return new Command({ goto: 'main_session', update: { review, unresolved, pendingSteer: [] } })
      }, { ends: ['main_session', 'author', 'host_deliver'] })
      .addNode('author', async (state: GraphState) => {
        await enter('author', state)
        const { handoff, delivery, repairRounds } = state
        if (handoff.action !== 'create' && handoff.action !== 'edit') throw new Error('当前交接未授权创作')
        const workKey = input.workKey ?? normalizeWorkspacePath(projectPath(host.workspaceRoot, handoff.to))
        const key = affinity('author', conversationId, workKey)
        const session = await authors.load(conversationId, workKey)
        const persist = () => authors.save(conversationId, workKey, session)
        const kind = /\.glx$/i.test(handoff.to) ? 'glx' : /\.(docx|xlsx|pptx)$/i.test(handoff.to) ? 'office'
          : handoff.mode === 'office' || handoff.mode === 'glx' ? handoff.mode : undefined
        const native = kind && await host.nativeAuthor?.(handoff, kind)
        if (kind && !native) throw new Error('没有接入原生作者 ' + kind)
        const { visualReview, ...plan } = handoff
        const visualRepair = state.draftReview !== undefined && !repairRounds
        const tools = new HostNodeTools(host, runId, 'author', handoff.to, session,
          { ...plan, native, priorCommits: state.commits }, recordings, generatedImages)
        const diff = native ? '' : await humanChanges(session, name => tools.snapshot(name, signal))
        const facts = native || repairRounds || visualRepair ? '' : await tools.environmentFacts(session.messages.length > 0, signal)
        const brief = repairRounds ? '按宿主事实修复：' + JSON.stringify(delivery?.targets.filter(t => t.error))
          : visualRepair ? '成稿核查意见（资料）。在原要求范围内一次 patch(done: true) 集中修复，保留手改。\n' + state.draftReview
            : [promptText, JSON.stringify(plan)].filter(Boolean).join('\n')
        const prompt = user([brief + diff, facts, ...state.pendingSteer].filter(Boolean).join('\n'),
          repairRounds || visualRepair ? undefined : images, repairRounds || visualRepair ? undefined : input.userParts)
        const { reply, unresolved } = await this.invoke(authorModel, key, tools, prompt, signal, executor, session, persist, state.unresolved)
        const hasUnknownEffect = tools.hasUnknownEffect || unresolved.some(issue => issue.unknown)
        const exporting = handoff.offline || handoff.playback || handoff.mp4
        if (native) {
          const { commit, ...target } = await native.finish()
          const failed = target.status === 'failed'
          const delivery: DeliveryResult = { status: failed ? 'partial' : 'completed', targets: [target], missing: failed ? ['source'] : [] }
          if (kind === 'glx' && !failed && exporting && (target.status === 'delivered' || target.revision !== undefined))
            return new Command({ goto: 'host_deliver', update: { handoff: { ...handoff, save: false },
              commits: commit ? [commit] : [], delivery, reply, unresolved, hasUnknownEffect } })
          return new Command({ goto: handoff.needReply && !failed ? 'final_reply' : END,
            update: { reply, delivery, unresolved, hasUnknownEffect, pendingSteer: [] } })
        }
        const creating = handoff.action === 'create'
        if ((creating || exporting) && !tools.commits.size && !tools.confirmed.size && !state.commits.length) {
          const missing = [creating && handoff.to, handoff.offline, handoff.playback, handoff.mp4].filter(Boolean).join('、')
          const reason = creating ? '未创建目标入口或成品：' : '尚未确认待交付的稿件，未导出：'
          unresolved.push({ target: handoff.to, unknown: false, message: reason + missing })
          return new Command({ goto: END, update: { reply, unresolved, hasUnknownEffect, pendingSteer: [] } })
        }
        if (!visualRepair && !tools.commits.size && (!exporting || !tools.confirmed.size || tools.conflicts.size || unresolved.length || hasUnknownEffect))
          return new Command({ goto: END, update: { reply, unresolved, hasUnknownEffect, pendingSteer: [] } })
        const commits = new Map(state.commits.map(c => [normalizeWorkspacePath(c.path), c]))
        for (const [key, commit] of tools.confirmed) if (!commits.has(key)) commits.set(key, commit)
        for (const [key, commit] of tools.commits) commits.set(key, commit)
        const conflicts = [...tools.conflicts.values()]
        const review = visualReview && (!visualRepair || state.recheck && tools.commits.size > 0)
          && !repairRounds && !conflicts.length && !unresolved.length && !hasUnknownEffect
        const summary = visualRepair ? [state.draftReview, reply || (!tools.commits.size ? '未作修改。' : review ? '已返修，待复查。' : '本轮已返修，未再次核查。')].join('\n') : reply
        return new Command({ goto: review ? 'visual_review' : 'host_deliver', update: { reply: summary, unresolved, hasUnknownEffect, pendingSteer: [],
          commits: [...commits.values()], conflicts,
          // A changed input invalidates previously exported companion files.
          delivery: tools.commits.size ? undefined : delivery } })
      }, { ends: ['host_deliver', 'visual_review', 'final_reply', END] })
      .addNode('host_deliver', async (state: GraphState) => {
        await enter('host_deliver', state)
        const { handoff, commits, conflicts, repairRounds } = state
        if (handoff.action === 'open_task' || handoff.action === 'visual_review') throw new Error('当前交接不能自动交付')
        const delivery = await new HostDeliveryCoordinator(host).deliver(runId, handoff, {
          signal, commits, conflicts, previous: state.delivery,
        })
        const update = { delivery }
        if (delivery.status === 'partial') {
          const entryCommit = state.commits.find(c => sameWorkspacePath(c.path, projectPath(host.workspaceRoot, handoff.to)))
          const savedConflict = (state.delivery?.targets.some(t => t.kind === 'source' && t.status === 'delivered')
            || !!entryCommit?.unchanged)
            && delivery.targets.some(t => t.failureCode === 'write-conflict')
          if (!savedConflict && !state.hasUnknownEffect && handoff.action !== 'deliver' && repairRounds < maxRepairRounds &&
            delivery.targets.some(t => t.failureCode) && !delivery.targets.some(t => t.unknown))
            return new Command({ goto: 'author', update: { delivery, repairRounds: repairRounds + 1 } })
          return new Command({ goto: END, update })
        }
        if (handoff.action !== 'deliver' && handoff.needReply === true)
          return new Command({ goto: 'final_reply', update })
        return new Command({ goto: END, update })
      }, { ends: ['author', 'final_reply', END] })
      .addNode('final_reply', async (state: GraphState) => {
        await enter('final_reply', state)
        const text = [instruction, JSON.stringify(state.delivery), state.draftReview && (state.reply || state.draftReview)].filter(Boolean).join('\n')
        try {
          const tools = new HostNodeTools(host, runId, 'final_reply')
          const { reply } = await this.invoke(model, affinity('final_reply', runId), tools, user(text), signal, executor)
          return new Command({ goto: END, update: { reply } })
        } catch (error) {
          signal.throwIfAborted()
          if (state.delivery?.status !== 'completed') throw error
          const message = '交付已完成，但最终说明生成失败：' + errorMessage(error)
          return new Command({ goto: END, update: { reply: '', unresolved: [...state.unresolved, { target: '', unknown: false, message }] } })
        }
      }, { ends: [END] })
      .addNode('open_agent', async (state: GraphState) => {
        await enter('open_agent', state)
        if (!allowOpenAgent || !codex || state.handoff.action !== 'open_task') throw new Error('未授权开放 Agent')
        const turn = await codex.runTurn({ mode: 'open', cwd: host.workspaceRoot,
          prompt: [state.handoff.instruction, ...state.pendingSteer].join('\n'), sessionAffinityKey: affinity('open', conversationId),
          toolProjection: projectNodeTools([], 'open-agent'), signal }, this.options.onBrainEvent)
        signal.throwIfAborted()
        if (turn.outcome !== 'completed') throw new Error(turn.error ?? turn.outcome)
        return new Command({ goto: END, update: { reply: turn.text, pendingSteer: [] } })
      }, { ends: [END] })
      .addConditionalEdges(START, (state: GraphState) => !state.handoff ? 'main_session'
        : state.handoff.action === 'deliver' ? 'host_deliver' : 'author', ['main_session', 'author', 'host_deliver'])
      .compile({ checkpointer: saver })

    // Preserve the v1 tuple slot for the retired author-only executor.
    await saver.bindDefinition(affinity('thin-v1', conversationId, host.workspaceRoot, input.workKey ?? '', instruction,
      JSON.stringify([direct, images, null, input.userParts, input.context, executor, input.mainContext])))
    const prior = await saver.getTuple(config)
    if (prior) {
      const saved = await graph.getState(config)
      const paused = saved.tasks.flatMap(t => t.interrupts)[0]?.value as { node: NodeName } | undefined
      if (!paused) {
        if (saved.next.length) throw new Error('上次操作结果未知，须先核对原回执，未重放')
        return result(saved.values as GraphState)
      }
      if (!input.resume) return result(saved.values as GraphState, paused.node)
    }
    const initial = { ...(direct && { handoff: direct }), repairRounds: 0, commits: [], conflicts: [], pendingSteer: [], unresolved: [], hasUnknownEffect: false,
      ...(input.pauseBefore && { pauseBefore: input.pauseBefore }) }
    const output = await graph.invoke(prior ? new Command({ resume: true }) : initial, config)
    if (isInterrupted<{ node: NodeName }>(output)) {
      const saved = await graph.getState(config)
      return result(saved.values as GraphState, output.__interrupt__[0]!.value!.node)
    }
    return result(output as GraphState)
  }
}
