import path from 'node:path'
import { createHash } from 'node:crypto'
import type { ImageContent, UserMessage } from '@earendil-works/pi-ai'
import type { ModelJsonObject } from '../../../../shared/workbench/modelProvider'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../../../shared/workspaceIdentity'
import { projectNodeTools } from '../../../../core/tools/GuolingToolProjection'
import { committedFact, serviceToolOutcome } from '../../../../core/tools/modelToolResult'
import type { ToolResult } from '../../../../shared/workbench/tools'
import { Annotation, Command, END, START, StateGraph, interrupt, isInterrupted } from '../langGraphRuntime'
import { RunStoreCheckpointSaver } from '../RunStoreCheckpointSaver'
import { errorMessage, isObject } from '../executors/types'
import { humanChanges, type AuthorSession } from './AuthorSessionStore'
import { createGuolingStreamFn, directReply, imageContent, piModel, piUsage, providerMessages } from './GuolingStreamBridge'
import { HostDeliveryCoordinator, projectPath, validateDeliveryPaths } from './HostDeliveryCoordinator'
import { HostNodeTools, modelToolResult } from './HostNodeTools'
import type { AuthorCheck } from './nodeSchemas'
import type { AuthorStep, DeliveryResult, GuolingAssistant, Handoff, ModelChannel, NodeName, Produce, SourceCommit,
  ThinResult, ThinRun, ThinRuntimeOptions } from './types'

type Issue = { target: string; message: string; unknown: boolean; turn?: number }
type AuthorState = Pick<GraphState, 'handoff' | 'commits' | 'conflicts' | 'pendingSteer' |
  'unresolved' | 'hasUnknownEffect' | 'repairRounds'> & Partial<Pick<GraphState, 'delivery' | 'authorCheck' | 'observationIssue' | 'reply'>>
type Transition = { goto: NodeName | typeof END; update: Partial<AuthorState> }
const initialAuthor = () => ({ repairRounds: 0, commits: [], conflicts: [], pendingSteer: [], unresolved: [], hasUnknownEffect: false })
const maxRepairRounds = 3

/** Single source of truth for observation policy: omitted workflow equals fast ('none'). */
function authorObservation(handoff: Produce): 'none' | 'single' | 'multi' {
  return handoff.workflow === 'create_review' ? 'single'
    : handoff.workflow === 'create_refine' ? 'multi' : 'none'
}

// Presets reuse the same author and delivery nodes. Report-only review begins
// after the draft, even when the user wants several looks at it.
function authorStep(handoff: Produce, reviewing: boolean): AuthorStep {
  const observation = authorObservation(handoff)
  const { rounds, reportOnly } = handoff
  if (observation === 'multi' && !reportOnly)
    return { kind: 'refine', observations: rounds ?? Infinity }
  if (observation === 'single' || observation === 'multi') {
    if (!reviewing) return { kind: 'submit' }
    if (!reportOnly) return { kind: 'repair' }
    return { kind: 'report', observations: observation === 'multi' ? (rounds ?? Infinity) - 1 : 0 }
  }
  return { kind: 'draft' }
}

const State = Annotation.Root({
  handoff: Annotation<Handoff>(),
  pendingSteer: Annotation<string[]>(),
  commits: Annotation<SourceCommit[]>(),
  conflicts: Annotation<string[]>(),
  repairRounds: Annotation<number>(),
  authorCheck: Annotation<AuthorCheck | null>(),
  observationIssue: Annotation<string>(),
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
  const unresolved = [...(state.unresolved?.map(e => e.message) ?? []), ...(state.observationIssue ? [state.observationIssue] : [])]
  return { status: pausedAt ? 'paused' : state.hasUnknownEffect || unresolved.length ? 'partial' : state.delivery?.status ?? 'completed',
    unresolved: unresolved.length ? unresolved : undefined, repairRounds: state.repairRounds,
    reply: state.reply, delivery: state.delivery, pausedAt }
}

/** Both runtimes report through the same receipts. A model reply alone can't
 * resolve a rejected operation. A later confirmed edit can, except for an unknown outcome. */
function toolOutcomes({ host, journal, onTool = journal?.onTool }: ThinRuntimeOptions, prior: Issue[] = []) {
  let unresolved = [...prior]
  let turn = 0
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
        if (!sealed) unresolved.push({ target, unknown: error.code === 'tool-outcome-unknown', turn,
          message: [target, error.code, error.message].filter(Boolean).join(' ') })
        return onTool?.({ ...event, result: { ...event.result, details: { ...event.result.details, receipt: error } } })
      }
      const status = receipt && serviceToolOutcome(event.toolName, receipt)?.status
      if (target && (event.toolName === 'observe' || event.result.details?.modified || receipt && committedFact(event.toolName, receipt)?.status === 'applied'
        || status === 'draft-applied' || status === 'saved'))
        unresolved = unresolved.filter(issue => issue.unknown || issue.target !== target
          || (event.toolName === 'patch' && issue.turn === turn))
    }
    return onTool?.(event)
  }
  return { record, nextTurn() { turn++ }, get unresolved() { return unresolved },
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
  private readonly generatedImages = new Set<string>()
  private readonly active = new Set<(text: string) => void>()

  constructor(private readonly options: ThinRuntimeOptions) {}

  steer(text: string): boolean {
    // A run-level note cannot name one of several concurrent Studio workers.
    if (this.active.size !== 1 || !text.trim()) return false
    this.active.values().next().value!(text)
    return true
  }

  private scoped<T>(node: NodeName, id: string, run: () => T) {
    return this.options.journal ? this.options.journal.scope(node, id, run) : run()
  }

  async worker(key: string, text: string, prompt: string, tools: HostNodeTools['tools'], signal: AbortSignal,
    turn?: ThinRun, role: 'worker' | 'main_session' = 'worker', scope?: ThinRuntimeOptions['host']['attachments']) {
    const { host, model, authorModel = model } = this.options
    const channel = role === 'main_session' ? model : authorModel
    return this.scoped(role, key, async () => {
      const interactive = tools.length > 0
      const refs = turn && await host.projectReferences?.(channel.selection, scope, interactive)
      const parts = refs ? refs.userParts : scope ? undefined : turn?.userParts
      const images = scope ? undefined : turn?.images
      if (interactive && refs?.tools.length) tools = [...tools, ...refs.tools]
      const request = user(text, images, parts)
      if (!tools.length) {
        // Only an explicit user adjustment can extend a direct request.
        const notes: string[] = []
        const inject = (text: string) => { notes.push(text) }
        this.active.add(inject)
        try {
          let current = request
          for (;;) {
            const reply = await this.direct(channel, key, prompt, current, signal, turn?.controlled)
            if (!notes.length) return reply
            current = user([text, reply, ...notes.splice(0)].join('\n'), images, parts)
          }
        } finally { this.active.delete(inject) }
      }
      const node = new HostNodeTools(this.options.host, key, 'worker', undefined, undefined, { native: { tools, systemPrompt: prompt } })
      return (await this.invoke(channel, key, node, request, signal, turn?.controlled)).reply
    })
  }

  private async direct(channel: ModelChannel, key: string, guide: string, request: UserMessage, signal: AbortSignal,
    controlled = this.options.controlled, session?: AuthorSession) {
    const messages = providerMessages([...session?.messages ?? [], request], controlled ? undefined : channel.selection)
    const reply = await directReply(channel, [{ role: 'system', content: guide }, ...messages], signal, {
      controlled, codex: this.options.codex, key, cwd: this.options.host.workspaceRoot,
      prompt: typeof request.content === 'string' ? request.content : '',
    })
    const text = reply.content ?? ''
    if (session) {
      const { api, provider, id } = piModel(channel.selection)
      const assistant: GuolingAssistant = { role: 'assistant', api, provider, model: id, timestamp: Date.now(),
        content: [{ type: 'text', text }], usage: piUsage(), stopReason: 'stop',
        guolingNativeResponses: reply.nativeResponses, guolingNativeAnthropic: reply.nativeAnthropic }
      session.messages.push(request, assistant)
    }
    return text
  }

  private async invoke(channel: ModelChannel, key: string, tools: HostNodeTools, prompt: UserMessage, signal: AbortSignal,
    config = this.options.controlled,
    session?: AuthorSession, persist?: () => Promise<void>, prior?: Issue[]) {
    // A saved Pi transcript includes its previous tool declarations. Rebuild
    // the author's system turn from this phase, also for controlled Codex.
    if (session && tools.node === 'author') session.messages = session.messages.filter(m => m.role !== 'system')
    if (!tools.tools.length) {
      const reply = await this.direct(channel, key, tools.systemPrompt, prompt, signal, config, session)
      await persist?.()
      return { reply, pendingSteer: [], unresolved: prior ?? [], handoff: undefined }
    }
    if (config?.kind === 'codex-cli')
      return this.controlled(key, session ?? { files: {}, messages: [] }, prompt, tools, signal, config, persist, prior)
    const { Agent } = await import('./piRuntime.mjs')
    const main = tools.projection.profile === 'main-session'
    // Pi 1.12 terminate is a batch vote. Latch the accepted result, block later
    // siblings before execution, and end mixed batches (including unknown tools).
    let handoff: Handoff | undefined
    const outcomes = toolOutcomes(this.options, prior)
    const pendingSteer: string[] = []
    const inject = (text: string) => { pendingSteer.push(text) }
    const journal = this.options.journal
    const bind = (list: HostNodeTools['tools']) => list.map(tool => ({ ...tool,
      execute: (...args: Parameters<typeof tool.execute>) => modelToolResult(() => {
        if (tool.name === 'image' || tool.name === 'sound') args[2] = args[2] ? AbortSignal.any([signal, args[2]]) : signal
        return journal ? journal.bindTool(args[0], () => tool.execute(...args)) : tool.execute(...args)
      }),
    }))
    let reportedRejection = false
    const pendingChecks: ((aborted: boolean) => Promise<void>)[] = []
    const flushChecks = async (aborted = false) => {
      for (const finalize of pendingChecks.splice(0)) await finalize(aborted)
    }
    if (tools.node === 'author') {
      tools.batchChecks = new Map()
      tools.beginMedia = journal?.beginMedia?.bind(journal)
    }
    const agent = new Agent({
      initialState: { model: piModel(channel.selection), tools: bind(tools.tools), messages: session?.messages,
        systemPrompt: tools.systemPrompt },
      sessionId: key, streamFn: createGuolingStreamFn(channel, { key }, tools.node === 'author'),
      // Pi serializes the entire batch if any tool declares sequential execution.
      toolExecution: main && this.options.host.selectionOnly ? 'sequential' : 'parallel',
      prepareNextTurnWithContext: main && this.options.host.mainTools ? ({ context }) => {
        const installed = tools.extraMainTools()
        const added = installed.filter(t => !context.tools?.some(current => current.name === t.name))
        if (added.length) return { context: { ...context, tools: [...context.tools ?? [], ...bind(added)] } }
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
      finishTurn: async ({ message, toolResults }) => {
        const submitting = toolResults.some(r => isObject(r.details) && r.details.done === true)
        if (submitting) await tools.settleMedia(signal)
        await flushChecks()
        // A handoff ends Pi before it polls steering. Transfer unconsumed input
        // in graph state, and let a normal turn consume it exactly once here.
        this.active.delete(inject)
        if (handoff || tools.hasUnknownEffect || message.rawStopReason === 'length'
          || tools.mediaIssues.some(issue => !issue.rejected)) return { action: 'end' }
        if (submitting && tools.mediaIssues.length) {
          if (reportedRejection) return { action: 'end' }
          reportedRejection = true
          pendingSteer.push('媒体请求被明确拒绝，尚未交付。请修正对应目标后重新交稿，勿重做已完成的素材。\n'
            + tools.mediaIssues.map(issue => issue.message).join('\n'))
        }
        if (pendingSteer.length) agent.steer(user(pendingSteer.splice(0).join('\n')))
        else if (!main && !tools.conflicts?.size
          && !toolResults.some(r => r.toolName === 'observe' && r.content.some(part => part.type === 'image'))
          && toolResults.every(r => !r.isError && (tools.checkOnDelivery || !(isObject(r.details) && r.details.syntaxError)))
          && submitting)
          return { action: 'end' }
      },
    })
    const abort = () => agent.abort()
    signal.throwIfAborted()
    signal.addEventListener('abort', abort, { once: true })
    agent.subscribe(event => {
      if (event.type === 'turn_end') tools.commitReadBaselines()
      if (event.type === 'turn_start') {
        tools.nextTurn()
        outcomes.nextTurn()
        this.active.add(inject)
      }
      if (event.type === 'tool_execution_end') {
        const check = tools.batchChecks?.get(event.toolCallId)
        // Preserve commit order when a later patch of the same file fails.
        if (check || pendingChecks.length && (event.toolName === 'patch' || event.toolName === 'write')) {
          tools.batchChecks?.delete(event.toolCallId)
          pendingChecks.push(async aborted => {
            if (!aborted) await check?.()
            await outcomes.record(event)
          })
          return
        }
      }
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
      if (last?.rawStopReason === 'length' && tools.node === 'author') {
        const message = '作者输出达到长度上限，未完成交稿。已保留成功写入，截断调用未执行。请依据回执接续未完成部分。'
        return { reply: '', truncated: true, pendingSteer, handoff: undefined,
          unresolved: [...outcomes.unresolved, { target: '', unknown: false, message }] }
      }
      if (!last || last.stopReason === 'error' || last.stopReason === 'aborted' || last.stopReason === 'length')
        throw Object.assign(new Error(last?.errorMessage ?? '模型未完整交稿'), { failure: (last as GuolingAssistant | undefined)?.guolingFailure })
      const reply = last.content.filter(c => c.type === 'text').map(c => c.text).join('')
      return { handoff, reply, pendingSteer, unresolved: outcomes.unresolved }
    } finally {
      await flushChecks(true).catch(() => {})
      this.active.delete(inject)
      try { await tools.settleMedia(signal) }
      finally { signal.removeEventListener('abort', abort) }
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
            const run = () => brain.execute(call, AbortSignal.any([local, signal]))
            return this.options.journal ? this.options.journal.bindTool(call.callId, run) : run()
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

  private async authorTurn(input: ThinRun, state: AuthorState, signal: AbortSignal): Promise<Transition> {
    const { host, authors, model, authorModel = model } = this.options
    const refs = !state.authorCheck ? await host.projectReferences?.(authorModel.selection) : undefined
    const { runId, conversationId, images } = input
    const promptText = input.userParts ? input.context ?? '' : input.instruction
    const executor = input.controlled ?? this.options.controlled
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
    const { workflow, rounds, reportOnly, offline, playback, mp4, ...authorPlan } = handoff
    const { workflow: _w, rounds: _r, reportOnly: _ro, ...plan } = handoff
    const reservedDerivedPaths = [offline, playback, mp4].filter((p): p is string => !!p)
    const observation = authorObservation(handoff)
    const reviewing = state.authorCheck
    const noVision = !repairRounds && !native && observation !== 'none' && (host.authorCanObserve ?? host.canObserve) === false
    const observationIssue = noVision ? '当前连接不支持视觉输入，未执行成稿画面核查。' : state.observationIssue
    const step = repairRounds || native || noVision
      ? { kind: 'draft' as const } : authorStep(handoff, !!reviewing)
    const tools = new HostNodeTools(host, runId, 'author', handoff.to, session,
      { ...plan, native, referenceTools: refs?.tools, priorCommits: state.commits, step,
        reservedDerivedPaths,
        checkOnDelivery: handoff.save !== false && (observation === 'none' || !!reportOnly) }, this.generatedImages)
    const diff = native ? '' : await humanChanges(session, name => tools.snapshot(name, signal))
    let prompt: UserMessage
    if (reviewing) {
      const entry = state.commits.find(c => sameWorkspacePath(c.path, projectPath(host.workspaceRoot, handoff.to)))
      try {
        const { images, facts } = await tools.contactSheets(plan, reviewing, entry, signal)
        prompt = Object.assign(user(['本轮稿件画面' + diff, JSON.stringify(facts), ...state.pendingSteer].join('\n'), images), { draftFrames: true })
      } catch (error) {
        signal.throwIfAborted()
        const message = '成稿视觉核查未完成：' + errorMessage(error)
        return ({ goto: 'host_deliver', update: { authorCheck: null, reply: message, observationIssue: message } })
      }
    } else {
      const facts = native || repairRounds ? '' : await tools.environmentFacts(session.messages.length > 0, signal)
      const brief = repairRounds ? '按宿主事实修复：' + JSON.stringify(delivery?.targets.filter(t => t.error))
        : [promptText, JSON.stringify(authorPlan)].filter(Boolean).join('\n')
      prompt = user([brief + diff, facts, ...state.pendingSteer].filter(Boolean).join('\n'),
        repairRounds ? undefined : images, repairRounds ? undefined : refs?.userParts ?? input.userParts)
    }
    const response = await this.invoke(authorModel, key, tools, prompt, signal, executor, session, persist, state.unresolved)
    const { reply, unresolved, pendingSteer } = response
    if (tools.mediaIssues.length) return ({ goto: END, update: { reply, pendingSteer,
      unresolved: [...unresolved, ...tools.mediaIssues], hasUnknownEffect: tools.hasUnknownEffect,
      commits: [...state.commits, ...tools.commits.values()] } })
    if ('truncated' in response) return ({ goto: END, update: { reply, unresolved, pendingSteer,
      commits: [...state.commits, ...tools.commits.values()] } })
    const hasUnknownEffect = tools.hasUnknownEffect || unresolved.some(issue => issue.unknown)
    const exporting = handoff.offline || handoff.playback || handoff.mp4
    if (native) {
      const { commit, ...target } = await native.finish()
      const failed = target.status === 'failed'
      const delivery: DeliveryResult = { status: failed ? 'partial' : 'completed', targets: [target], missing: failed ? ['source'] : [] }
      if (kind === 'glx' && !failed && exporting && (target.status === 'delivered' || target.revision !== undefined))
        return ({ goto: 'host_deliver', update: { handoff: { ...handoff, save: false },
          commits: commit ? [commit] : [], delivery, reply, unresolved, hasUnknownEffect } })
      return ({ goto: handoff.needReply && !failed ? 'final_reply' : END,
        update: { reply, delivery, unresolved, hasUnknownEffect, pendingSteer: [] } })
    }
    const creating = handoff.action === 'create'
    if ((creating || exporting) && !tools.commits.size && !tools.confirmed.size && !state.commits.length) {
      const missing = [creating && handoff.to, handoff.offline, handoff.playback, handoff.mp4].filter(Boolean).join('、')
      const reason = creating ? '未创建目标入口或成品：' : '尚未确认待交付的稿件，未导出：'
      unresolved.push({ target: handoff.to, unknown: false, message: reason + missing })
      return ({ goto: END, update: { reply, unresolved, hasUnknownEffect, pendingSteer: [] } })
    }
    if (!reviewing && !tools.commits.size && ((!exporting && step.kind !== 'submit') || !tools.confirmed.size || tools.conflicts.size || unresolved.length || hasUnknownEffect))
      return ({ goto: END, update: { reply, unresolved, hasUnknownEffect, pendingSteer: [] } })
    const commits = new Map(state.commits.map(c => [normalizeWorkspacePath(c.path), c]))
    for (const [key, commit] of tools.confirmed) if (!commits.has(key)) commits.set(key, commit)
    for (const [key, commit] of tools.commits) commits.set(key, commit)
    const conflicts = [...tools.conflicts.values()]
    const authorCheck = step.kind === 'submit' && !conflicts.length && !unresolved.length && !hasUnknownEffect
      ? tools.samples ?? {} : null
    return ({ goto: authorCheck ? 'author' : 'host_deliver', update: { authorCheck, observationIssue,
      reply: reply || (reviewing && tools.commits.size ? '已根据画面修订。' : ''), unresolved, hasUnknownEffect, pendingSteer,
      commits: [...commits.values()], conflicts,
      // A changed input invalidates previously exported companion files.
      delivery: tools.commits.size ? undefined : delivery } })
  }

  private async deliverTurn(runId: string, state: AuthorState, signal: AbortSignal): Promise<Transition> {
    const { host } = this.options
    const { handoff, commits, conflicts, repairRounds } = state
    if (handoff.action === 'open_task' || handoff.action === 'visual_review') throw new Error('当前交接不能自动交付')
    const delivery = await new HostDeliveryCoordinator(host).deliver(runId, handoff, {
      signal, commits, conflicts, previous: state.delivery,
    })
    const deliveredDerived = new Set(delivery.targets
      .filter(t => t.kind !== 'source' && t.status === 'delivered')
      .map(t => normalizeWorkspacePath(t.destination)))
    const unresolved = deliveredDerived.size
      ? state.unresolved.filter(issue => issue.unknown || !deliveredDerived.has(issue.target))
      : state.unresolved
    const update = { delivery, ...(unresolved !== state.unresolved && { unresolved }) }
    if (delivery.status === 'partial') {
      const entryCommit = state.commits.find(c => sameWorkspacePath(c.path, projectPath(host.workspaceRoot, handoff.to)))
      const savedConflict = (state.delivery?.targets.some(t => t.kind === 'source' && t.status === 'delivered')
        || !!entryCommit?.unchanged)
        && delivery.targets.some(t => t.failureCode === 'write-conflict')
      const failed = delivery.targets.filter(t => t.status === 'failed' || t.failureCode)
      const quick = handoff.action !== 'deliver' && authorObservation(handoff) === 'none'
      const repairable = quick ? failed.length > 0 && failed.every(({ failureCode: code }) =>
        code === 'source-syntax' || code === 'missing-resource' || code === 'missing-duration')
        : failed.some(t => t.failureCode)
      if (handoff.action !== 'deliver' && !handoff.reportOnly && !savedConflict && !state.hasUnknownEffect &&
        repairRounds < (quick ? 2 : maxRepairRounds) && repairable && !delivery.targets.some(t => t.unknown))
        return ({ goto: 'author', update: { delivery, repairRounds: repairRounds + 1 } })
      return ({ goto: END, update })
    }
    if (handoff.action !== 'deliver' && handoff.needReply === true)
      return ({ goto: 'final_reply', update })
    return ({ goto: END, update })
  }

  // Chat and Studio share these exact transitions. Studio checkpoints its
  // author receipt on the outer DAG before admitting the delivery node.
  private production(input: ThinRun, signal: AbortSignal, studio?: { author: string; deliver?: string }) {
    const step = <T>(node: NodeName, run: (state: GraphState) => Promise<T>) =>
      (state: GraphState) => this.scoped(node, (node === 'author' ? studio?.author : studio?.deliver) ?? node, async () => {
        signal.throwIfAborted()
        if (state.pauseBefore === node) interrupt({ node })
        await this.options.onNode?.(node)
        signal.throwIfAborted()
        return run(state)
      })
    const route = ({ goto, update }: Transition) => new Command({
      goto: studio && (goto === 'final_reply' || goto === 'host_deliver' && !studio.deliver) ? END : goto, update,
    })
    const ends = ['author', 'host_deliver', END, ...(studio ? [] : ['final_reply'])]
    const graph = new StateGraph(State)
      .addNode('author', step('author', async state => route(await this.authorTurn(input, state, signal))), { ends })
      .addNode('host_deliver', step('host_deliver', async state => route(await this.deliverTurn(input.runId, state, signal))), { ends })
    return { graph, step }
  }

  async workflowProduction(input: ThinRun, handoff: Produce, signal: AbortSignal, author: string,
    delivery?: { id: string; commits: SourceCommit[] }) {
    validateDeliveryPaths(handoff, this.options.host.workspaceRoot)
    const { graph } = this.production(input, signal, { author, deliver: delivery?.id })
    const state = await graph.addEdge(START, delivery ? 'host_deliver' : 'author').compile({ checkpointer: false })
      .invoke({ ...initialAuthor(), handoff, commits: delivery?.commits ?? [] })
    const problem = [...state.conflicts, ...state.unresolved.map(issue => issue.message)].join('\n')
    if (problem || state.hasUnknownEffect) throw new Error(problem || '原操作结果未知，未重放')
    const target = projectPath(this.options.host.workspaceRoot, handoff.to)
    const hasEntryCommit = state.commits.some(c => sameWorkspacePath(c.path, target))
    const hasEditCommit = handoff.action === 'edit' && state.commits.length > 0
    if (!hasEntryCommit && !hasEditCommit && !this.options.host.untitledDocument)
      throw new Error('作者未提交指定原稿 ' + handoff.to)
    return { commits: state.commits, delivery: state.delivery, observationIssue: state.observationIssue, text: handoff.save === false
      ? [state.reply, state.observationIssue, '已生成可编辑草稿，未保存到工作区。'].filter(Boolean).join('\n')
      : [state.reply, state.observationIssue].filter(Boolean).join('\n') }
  }

  async run(input: ThinRun): Promise<ThinResult> {
    const { host, store, authors, model, allowOpenAgent, codex } = this.options
    const { runId, conversationId, direct, instruction, images, signal = new AbortController().signal } = input
    signal.throwIfAborted()
    const promptText = input.userParts ? input.context ?? '' : instruction
    const executor = input.controlled ?? this.options.controlled
    const mainSession: AuthorSession = { messages: [...input.mainMessages ?? []], files: {} }
    let mainTools: HostNodeTools | undefined
    if (direct) validateDeliveryPaths(direct, host.workspaceRoot)
    const thread = 'thin:' + runId
    const saver = new RunStoreCheckpointSaver(store, runId, thread, 1)
    const config = { configurable: { thread_id: thread }, durability: 'sync' as const }
    const { graph: production, step } = this.production(input, signal)
    const graph = production
      .addNode('main_session', step('main_session', async state => {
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
      }), { ends: ['author', 'visual_review', 'host_deliver', 'open_agent', END] })
      .addNode('visual_review', step('visual_review', async state => {
        if (state.handoff.action !== 'visual_review') throw new Error('未指定核查目标')
        const { action, question, ...observation } = state.handoff
        const tools = new HostNodeTools(host, runId, 'visual_review', observation.from, undefined, { observation })
        const prompt = user([question ?? instruction, JSON.stringify(observation), ...state.pendingSteer].join('\n'))
        const { reply, unresolved } = await this.invoke(model, affinity(action, runId, observation.from), tools, prompt,
          signal, executor, undefined, undefined, state.unresolved)
        const review = tools.observed ? reply : '没有取得指定作品的渲染画面，无法核实。'
        if (!tools.observed && !unresolved.length) unresolved.push({ target: observation.from, unknown: false, message: review })
        return new Command({ goto: 'main_session', update: { review, unresolved, pendingSteer: [] } })
      }), { ends: ['main_session'] })
      .addNode('final_reply', step('final_reply', async state => {
        const text = [instruction, JSON.stringify(state.delivery), 'workflow' in state.handoff && state.reply].filter(Boolean).join('\n')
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
      }), { ends: [END] })
      .addNode('open_agent', step('open_agent', async state => {
        if (!allowOpenAgent || !codex || state.handoff.action !== 'open_task') throw new Error('未授权开放 Agent')
        const turn = await codex.runTurn({ mode: 'open', cwd: host.workspaceRoot,
          prompt: [state.handoff.instruction, ...state.pendingSteer].join('\n'), sessionAffinityKey: affinity('open', conversationId),
          toolProjection: projectNodeTools([], 'open-agent'), signal }, this.options.onBrainEvent)
        signal.throwIfAborted()
        if (turn.outcome !== 'completed') throw new Error(turn.error ?? turn.outcome)
        return new Command({ goto: END, update: { reply: turn.text, pendingSteer: [] } })
      }), { ends: [END] })
      .addConditionalEdges(START, (state: GraphState) => !state.handoff ? 'main_session'
        : state.handoff.action === 'deliver' ? 'host_deliver' : 'author', ['main_session', 'author', 'host_deliver'])
      .compile({ checkpointer: saver })

    // Preserve the v1 tuple slot for older runs.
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
    const initial = { ...(direct && { handoff: direct }), ...initialAuthor(),
      ...(input.pauseBefore && { pauseBefore: input.pauseBefore }) }
    const output = await graph.invoke(prior ? new Command({ resume: true }) : initial, config)
    if (isInterrupted<{ node: NodeName }>(output)) {
      const saved = await graph.getState(config)
      return result(saved.values as GraphState, output.__interrupt__[0]!.value!.node)
    }
    return result(output as GraphState)
  }
}
