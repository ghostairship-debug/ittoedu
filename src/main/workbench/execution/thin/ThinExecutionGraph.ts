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
import { isObject } from '../executors/types'
import { humanChanges, type AuthorSession } from './AuthorSessionStore'
import { createGuolingStreamFn, imageContent, piModel, piUsage, providerMessages, providerStopReason } from './GuolingStreamBridge'
import { HostDeliveryCoordinator, projectPath, validateDeliveryPaths } from './HostDeliveryCoordinator'
import { HostNodeTools } from './HostNodeTools'
import type { DeliveryResult, GuolingAssistant, Handoff, ModelChannel, NodeName, SourceCommit,
  ThinResult, ThinRun, ThinRuntimeOptions } from './types'

type Issue = { target: string; message: string; unknown: boolean }
const maxRepairRounds = 3
const State = Annotation.Root({
  handoff: Annotation<Handoff>(),
  pendingSteer: Annotation<string[]>(),
  commits: Annotation<SourceCommit[]>(),
  conflicts: Annotation<string[]>(),
  repairRounds: Annotation<number>(),
  delivery: Annotation<DeliveryResult>(),
  reply: Annotation<string>(),
  unresolved: Annotation<Issue[]>(),
  hasUnknownEffect: Annotation<boolean>(),
  pauseBefore: Annotation<NodeName>(),
})
type GraphState = typeof State.State
function user(text: string, images?: ImageContent[], parts?: ThinRun['userParts']): UserMessage {
  const timestamp = Date.now()
  if (!images?.length && !parts) return { role: 'user', timestamp, content: text }
  const content: Array<ImageContent | { type: 'text'; text: string }> = []
  const guolingAudio: { index: number; value: ModelJsonObject }[] = []
  for (const [index, part] of (parts ?? []).entries()) {
    if (part.type === 'input_audio') guolingAudio.push({ index, value: part })
    if (part.type === 'text') content.push({ type: 'text', text: String(part.text) })
    if (part.type === 'image_url' && isObject(part.image_url)) content.push(imageContent(String(part.image_url.url)))
  }
  if (text) content.push({ type: 'text', text })
  content.push(...images ?? [])
  return { role: 'user', timestamp, content, ...(guolingAudio.length && { guolingAudio }) }
}
const affinity = (...scope: string[]) => createHash('sha256').update(JSON.stringify(scope)).digest('hex')

function result(state: GraphState, pausedAt?: NodeName): ThinResult {
  return { status: pausedAt ? 'paused' : state.hasUnknownEffect || state.unresolved?.length ? 'partial' : state.delivery?.status ?? 'completed',
    unresolved: state.unresolved?.map(e => e.message), repairRounds: state.repairRounds,
    reply: state.reply, delivery: state.delivery, pausedAt }
}

async function finalReply(model: ModelChannel, instruction: string, delivery: DeliveryResult, signal: AbortSignal) {
  const request = { requestId: randomUUID(), selection: model.selection, tools: [], messages: [
    { role: 'system' as const, content: '依据宿主交付回执简短答复。准确说明已交付和缺失项。' },
    { role: 'user' as const, content: instruction + '\n' + JSON.stringify(delivery) },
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
      if (!error) return
      rejected.set(id, error)
      return JSON.stringify(error)
    } }
}

/** One instance per active turn. Only the interrupt handle lives outside the graph. */
export class ThinExecutionGraph {
  private inject?: (text: string) => void

  constructor(private readonly options: ThinRuntimeOptions) {}

  steer(text: string): boolean {
    if (!this.inject || !text.trim()) return false
    this.inject(text)
    return true
  }

  async worker(key: string, text: string, prompt: string, tools: HostNodeTools['tools'], signal: AbortSignal, turn?: ThinRun) {
    const channel = this.options.authorModel ?? this.options.model
    const request = turn ? user(turn.userParts ? turn.context ?? '' : text, turn.images, turn.userParts) : user(text)
    return (await this.pi(channel, key, { tools, systemPrompt: prompt }, request, signal)).reply
  }

  private async pi(channel: ModelChannel, key: string,
    tools: Pick<HostNodeTools, 'tools' | 'systemPrompt'> & Partial<Pick<HostNodeTools, 'projection' | 'conflicts' | 'commitReadBaselines' | 'hasUnknownEffect'>>,
    prompt: UserMessage, signal: AbortSignal,
    session?: AuthorSession, persist?: () => Promise<void>, prior?: Issue[]) {
    const { Agent } = await import('./piRuntime.mjs')
    const main = tools.projection?.profile === 'main-session'
    // Pi 1.12 terminate is a batch vote. Latch the accepted result, block later
    // siblings before execution, and end mixed batches (including unknown tools).
    let handoff: Handoff | undefined
    const outcomes = toolOutcomes(this.options, prior)
    const pendingSteer: string[] = []
    const agent = new Agent({
      initialState: { model: piModel(channel.selection), tools: tools.tools, messages: session?.messages,
        systemPrompt: tools.systemPrompt },
      sessionId: key, streamFn: createGuolingStreamFn(channel, { key }),
      toolExecution: main ? 'sequential' : 'parallel',
      prepareNextTurnWithContext: main && this.options.host.mainTools ? ({ context }) => {
        const installed = this.options.host.mainTools!
        const added = installed.filter(t => !context.tools?.some(current => current.name === t.name))
        if (added.length) return { context: { ...context, tools: [...context.tools ?? [], ...added] } }
      } : undefined,
      missingToolError: main ? outcomes.missingToolError : undefined,
      beforeToolCall: async ({ toolCall }) => {
        if (handoff) return { block: true, terminate: true, reason: '已交接' }
        if (main && toolCall.name === 'deliver') {
          if (pendingSteer.length) return { block: true, reason: '请先处理用户补充要求再交付' }
          this.inject = undefined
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
        this.inject = undefined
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
    const inject = (text: string) => { pendingSteer.push(text) }
    this.inject = inject
    agent.subscribe(event => {
      if (event.type === 'turn_end') tools.commitReadBaselines?.()
      if (event.type === 'turn_start') this.inject = inject
      if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') return outcomes.record(event, !!handoff)
    })
    if (session && persist) agent.subscribe(async event => {
      if (event.type === 'turn_end') {
        session.messages = agent.state.messages
        await persist()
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
      this.inject = undefined
      signal.removeEventListener('abort', abort)
    }
  }

  private async controlled(key: string, session: AuthorSession, prompt: UserMessage, tools: HostNodeTools,
    signal: AbortSignal, persist: () => Promise<void>, config?: ThinRun['controlled'], prior?: Issue[]) {
    const { codex, onBrainEvent, host } = this.options
    if (!codex) throw new Error('未连接受控 Codex')
    const { createInitialSystemMessage, toToolDeclaration } = await import('./piRuntime.mjs')
    if (!session.messages.length)
      session.messages.push(createInitialSystemMessage(tools.systemPrompt, tools.tools.map(toToolDeclaration))!)
    session.messages.push(prompt)
    const assistant = (content: GuolingAssistant['content']): GuolingAssistant => ({
      role: 'assistant', api: 'codex-cli', provider: 'openai', model: 'codex-cli',
      content, timestamp: Date.now(), usage: piUsage(), stopReason: 'stop',
    })
    // This executor has no native turn/steer. A pending tool response is its
    // in-turn input channel. Never start another CLI turn to deliver a note.
    const notes: string[] = []
    let inFlight = 0
    const outcomes = toolOutcomes(this.options, prior)
    const response = await codex.runTurn({ mode: 'controlled', cwd: host.workspaceRoot, sessionAffinityKey: key, signal,
      model: config?.model, effort: config?.effort, allowApprovalInterceptionFallback: config?.allowApprovalInterceptionFallback,
      messages: providerMessages(session.messages), prompt: typeof prompt.content === 'string' ? prompt.content : '',
      toolProjection: tools.projection, toolExecutor: { ...tools.brain, execute: async (call, local) => {
        inFlight++
        this.inject = text => notes.push(text)
        try {
          await outcomes.record({ type: 'tool_execution_start', toolCallId: call.callId, toolName: call.name, args: call.input })
          const reply = await tools.brain.execute(call, AbortSignal.any([local, signal]))
          if (notes.length) reply.text += '\n用户补充：' + notes.splice(0).join('\n')
          session.messages.push({ ...assistant([{ type: 'toolCall', id: call.callId, name: call.name,
            arguments: call.input as ModelJsonObject }]), stopReason: 'toolUse' },
          { role: 'toolResult', toolCallId: call.callId, toolName: call.name, isError: !!reply.isError, timestamp: Date.now(),
            content: [{ type: 'text', text: reply.text }, ...reply.images?.map(i => imageContent(i.imageUrl)) ?? []] })
          await outcomes.record({ type: 'tool_execution_end', toolCallId: call.callId, toolName: call.name,
            result: { ...session.messages.at(-1), details: reply.details }, isError: !!reply.isError })
          return reply
        } finally {
          if (--inFlight === 0) {
            tools.commitReadBaselines()
            this.inject = undefined
          }
        }
      } } }, onBrainEvent)
    session.messages.push({ ...assistant([{ type: 'text', text: response.text }]), usage: piUsage(response.usage),
      guolingUsage: response.usage, stopReason: response.outcome === 'completed' ? 'stop' : response.outcome === 'aborted' ? 'aborted' : 'error',
      errorMessage: response.error } as GuolingAssistant)
    await persist()
    signal.throwIfAborted()
    if (response.outcome !== 'completed') throw new Error(response.error ?? response.outcome)
    return { reply: response.text, unresolved: outcomes.unresolved }
  }

  async run(input: ThinRun): Promise<ThinResult> {
    const { host, store, authors, model, authorModel = model, allowOpenAgent, codex, onNode } = this.options
    const { runId, conversationId, direct, instruction, images, signal = new AbortController().signal } = input
    signal.throwIfAborted()
    const promptText = input.userParts ? input.context ?? '' : instruction
    if (direct) validateDeliveryPaths(direct, host.workspaceRoot)
    const thread = 'thin:' + runId
    const recordings: SoloAudio[] = []
    const generatedImages = new Set<string>()
    const saver = new RunStoreCheckpointSaver(store, runId, thread, 1)
    const config = { configurable: { thread_id: thread }, durability: 'sync' as const }
    const enter = async (node: NodeName, state: GraphState) => {
      signal.throwIfAborted()
      if (state.pauseBefore === node) interrupt({ node })
      await onNode?.(node)
      signal.throwIfAborted()
    }
    const graph = new StateGraph(State)
      .addNode('main_session', async (state: GraphState) => {
        await enter('main_session', state)
        const tools = new HostNodeTools(host, runId, 'main_session', undefined, undefined, { allowOpenAgent: allowOpenAgent && !!codex })
        const { handoff, reply, pendingSteer, unresolved } = await this.pi(model, affinity('main', conversationId), tools, user((input.mainContext ?? '') + promptText, images, input.userParts), signal,
          { messages: input.mainMessages ?? [], files: {} })
        const update = { handoff, pendingSteer, unresolved }
        if (!handoff) return new Command({ goto: END, update: { ...update, reply } })
        if (handoff.action === 'open_task') return new Command({ goto: 'open_agent', update })
        if (handoff.action === 'deliver') {
          const target = projectPath(host.workspaceRoot, handoff.to)
          return new Command({ goto: 'host_deliver',
            update: { ...update, commits: [...tools.commits.values()].filter(c => sameWorkspacePath(c.path, target)) } })
        }
        return new Command({ goto: 'author', update })
      }, { ends: ['author', 'host_deliver', 'open_agent', END] })
      .addNode('author', async (state: GraphState) => {
        await enter('author', state)
        const { handoff, delivery, repairRounds } = state
        if (handoff.action === 'deliver' || handoff.action === 'open_task') throw new Error('当前交接未授权创作')
        const workKey = input.workKey ?? normalizeWorkspacePath(projectPath(host.workspaceRoot, handoff.to))
        const key = affinity('author', conversationId, workKey)
        const session = await authors.load(conversationId, workKey)
        const persist = () => authors.save(conversationId, workKey, session)
        const kind = /\.glx$/i.test(handoff.to) ? 'glx' : /\.(docx|xlsx|pptx)$/i.test(handoff.to) ? 'office'
          : handoff.mode === 'office' || handoff.mode === 'glx' ? handoff.mode : undefined
        const native = kind && await host.nativeAuthor?.(handoff, kind)
        if (kind && !native) throw new Error('没有接入原生作者 ' + kind)
        const tools = new HostNodeTools(host, runId, 'author', handoff.to, session, { ...handoff, native }, recordings, generatedImages)
        const diff = native ? '' : await humanChanges(session, name => tools.snapshot(name, signal))
        const facts = native || repairRounds ? '' : await tools.environmentFacts(session.messages.length > 0, signal)
        const brief = repairRounds ? '按宿主事实修复：' + JSON.stringify(delivery?.targets.filter(t => t.error))
          : input.chooseEntry ? promptText : [promptText, JSON.stringify(handoff)].filter(Boolean).join('\n')
        const prompt = user([brief + diff, facts, ...state.pendingSteer].filter(Boolean).join('\n'),
          repairRounds ? undefined : images, repairRounds ? undefined : input.userParts)
        const { reply, unresolved } = input.authorEngine === 'codex'
          ? await this.controlled(key, session, prompt, tools, signal, persist, input.controlled, state.unresolved)
          : await this.pi(authorModel, key, tools, prompt, signal, session, persist, state.unresolved)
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
        if (!tools.commits.size && (!exporting || !tools.confirmed.size || tools.conflicts.size || unresolved.length || hasUnknownEffect))
          return new Command({ goto: END, update: { reply, unresolved, hasUnknownEffect, pendingSteer: [] } })
        const commits = new Map(state.commits.map(c => [normalizeWorkspacePath(c.path), c]))
        for (const [key, commit] of tools.confirmed) if (!commits.has(key)) commits.set(key, commit)
        for (const [key, commit] of tools.commits) commits.set(key, commit)
        const conflicts = [...tools.conflicts.values()]
        const chosen = input.chooseEntry && !commits.has(normalizeWorkspacePath(projectPath(host.workspaceRoot, handoff.to)))
          ? [...commits.values()].find(c => /\.html?$/i.test(c.path)) ?? [...commits.values()].at(-1) : undefined
        return new Command({ goto: 'host_deliver', update: { reply, unresolved, hasUnknownEffect, pendingSteer: [],
          ...(chosen && { handoff: { ...handoff, to: chosen.path } }), commits: [...commits.values()], conflicts,
          // A changed input invalidates previously exported companion files.
          delivery: tools.commits.size ? undefined : delivery } })
      }, { ends: ['host_deliver', 'final_reply', END] })
      .addNode('host_deliver', async (state: GraphState) => {
        await enter('host_deliver', state)
        const { handoff, commits, conflicts, repairRounds } = state
        if (handoff.action === 'open_task') throw new Error('开放任务不能自动交付')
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
        const reply = await finalReply(model, instruction, state.delivery, signal)
        return new Command({ goto: END, update: { reply } })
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

    await saver.bindDefinition(affinity('thin-v1', conversationId, host.workspaceRoot, input.workKey ?? '', instruction,
      JSON.stringify([direct, images, input.authorEngine, input.userParts, input.context, input.controlled, input.mainContext])))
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
