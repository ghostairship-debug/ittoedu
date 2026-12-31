import { createHash, randomUUID } from 'node:crypto'
import type { ImageContent, UserMessage } from '@earendil-works/pi-ai'
import type { ModelJsonObject } from '../../../../shared/workbench/modelProvider'
import { normalizeWorkspacePath } from '../../../../shared/workspaceIdentity'
import { projectNodeTools } from '../../../../core/tools/GuolingToolProjection'
import { Annotation, Command, END, START, StateGraph, interrupt, isInterrupted } from '../langGraphRuntime'
import { RunStoreCheckpointSaver } from '../RunStoreCheckpointSaver'
import { isObject } from '../executors/types'
import { humanChanges, type AuthorSession } from './AuthorSessionStore'
import { createGuolingStreamFn, imageContent, piModel, piUsage, providerMessages } from './GuolingStreamBridge'
import { HostDeliveryCoordinator, projectPath, validateDeliveryPaths } from './HostDeliveryCoordinator'
import { AUTHOR_SYSTEM_PROMPT, HostNodeTools, MAIN_SYSTEM_PROMPT } from './HostNodeTools'
import type { DeliveryResult, GuolingAssistant, Handoff, ModelChannel, NodeName, SourceCommit,
  ThinResult, ThinRun, ThinRuntimeOptions } from './types'

const maxRepairRounds = 3
const State = Annotation.Root({
  handoff: Annotation<Handoff>(),
  commits: Annotation<SourceCommit[]>(),
  conflicts: Annotation<string[]>(),
  repairRounds: Annotation<number>(),
  delivery: Annotation<DeliveryResult>(),
  reply: Annotation<string>(),
  pauseBefore: Annotation<NodeName>(),
})
type GraphState = typeof State.State
const user = (text: string, images?: ImageContent[]): UserMessage => ({ role: 'user', timestamp: Date.now(),
  content: images?.length ? [{ type: 'text', text }, ...images] : text })
const affinity = (...scope: string[]) => createHash('sha256').update(JSON.stringify(scope)).digest('hex')

function result(state: GraphState, pausedAt?: NodeName): ThinResult {
  return { status: pausedAt ? 'paused' : state.delivery?.status ?? 'completed', repairRounds: state.repairRounds,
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
      if (ev.toolCalls.length || ev.finishReason === 'length') throw new Error('终答未返回完整纯文本')
      return ev.assistant.content ?? ''
    }
  }
  throw new Error('终答结果未知，未重发')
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

  private async pi(channel: ModelChannel, key: string, tools: HostNodeTools, prompt: UserMessage, signal: AbortSignal,
    session?: AuthorSession, persist?: () => Promise<void>) {
    const { Agent } = await import('@earendil-works/pi-agent-core')
    const main = tools.projection.profile === 'main-session'
    // Pi 1.12 terminate is a batch vote. Latch the accepted result, block later
    // siblings before execution, and end mixed batches (including unknown tools).
    let handoff: Handoff | undefined
    const agent = new Agent({
      initialState: { model: piModel(channel.selection), tools: tools.tools, messages: session?.messages,
        systemPrompt: main ? MAIN_SYSTEM_PROMPT : AUTHOR_SYSTEM_PROMPT },
      sessionId: key, streamFn: createGuolingStreamFn(channel, { key }),
      toolExecution: main ? 'sequential' : 'parallel',
      beforeToolCall: async () => handoff ? { block: true, terminate: true, reason: '已交接' } : undefined,
      afterToolCall: async ({ result, isError }) => {
        if (main && !isError && result.terminate && isObject(result.details))
          handoff = result.details.handoff as Handoff
        return undefined
      },
      finishTurn: ({ message }) => handoff || message.stopReason === 'length' ? { action: 'end' } : undefined,
    })
    const abort = () => agent.abort()
    signal.throwIfAborted()
    signal.addEventListener('abort', abort, { once: true })
    this.inject = text => agent.steer(user(text))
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
      return { handoff, reply }
    } finally {
      this.inject = undefined
      signal.removeEventListener('abort', abort)
    }
  }

  private async controlled(key: string, session: AuthorSession, prompt: UserMessage, tools: HostNodeTools,
    signal: AbortSignal, persist: () => Promise<void>) {
    const { codex, onBrainEvent, host } = this.options
    if (!codex) throw new Error('未连接受控 Codex')
    const { createInitialSystemMessage, toToolDeclaration } = await import('@earendil-works/pi-ai')
    if (!session.messages.length)
      session.messages.push(createInitialSystemMessage(AUTHOR_SYSTEM_PROMPT, tools.tools.map(toToolDeclaration))!)
    session.messages.push(prompt)
    const assistant = (content: GuolingAssistant['content']): GuolingAssistant => ({
      role: 'assistant', api: 'codex-cli', provider: 'openai', model: 'codex-cli',
      content, timestamp: Date.now(), usage: piUsage(), stopReason: 'stop',
    })
    // This executor has no native turn/steer. A pending tool response is its
    // in-turn input channel. Never start another CLI turn to deliver a note.
    const notes: string[] = []
    const response = await codex.runTurn({ mode: 'controlled', cwd: host.workspaceRoot, sessionAffinityKey: key, signal,
      messages: providerMessages(session.messages), prompt: typeof prompt.content === 'string' ? prompt.content : '',
      toolProjection: tools.projection, toolExecutor: { ...tools.brain, execute: async (call, local) => {
        this.inject = text => notes.push(text)
        try {
          const reply = await tools.brain.execute(call, AbortSignal.any([local, signal]))
          if (notes.length) reply.text += '\n用户补充：' + notes.splice(0).join('\n')
          session.messages.push({ ...assistant([{ type: 'toolCall', id: call.callId, name: call.name,
            arguments: call.input as ModelJsonObject }]), stopReason: 'toolUse' },
          { role: 'toolResult', toolCallId: call.callId, toolName: call.name, isError: !!reply.isError, timestamp: Date.now(),
            content: [{ type: 'text', text: reply.text }, ...reply.images?.map(i => imageContent(i.imageUrl)) ?? []] })
          return reply
        } finally { this.inject = undefined }
      } } }, onBrainEvent)
    session.messages.push({ ...assistant([{ type: 'text', text: response.text }]), usage: piUsage(response.usage),
      guolingUsage: response.usage, stopReason: response.outcome === 'completed' ? 'stop' : response.outcome === 'aborted' ? 'aborted' : 'error',
      errorMessage: response.error } as GuolingAssistant)
    await persist()
    signal.throwIfAborted()
    if (response.outcome !== 'completed') throw new Error(response.error ?? response.outcome)
    return response.text
  }

  async run(input: ThinRun): Promise<ThinResult> {
    const { host, store, authors, model, authorModel = model, allowOpenAgent, codex, onNode } = this.options
    const { runId, conversationId, direct, instruction, images, signal = new AbortController().signal } = input
    signal.throwIfAborted()
    if (direct) validateDeliveryPaths(direct, host.workspaceRoot)
    const thread = 'thin:' + runId
    const saver = new RunStoreCheckpointSaver(store, runId, thread, 1)
    const config = { configurable: { thread_id: thread }, durability: 'sync' as const }
    const enter = (node: NodeName, state: GraphState) => {
      signal.throwIfAborted()
      if (state.pauseBefore === node) interrupt({ node })
      onNode?.(node)
      signal.throwIfAborted()
    }
    const graph = new StateGraph(State)
      .addNode('main_session', async (state: GraphState) => {
        enter('main_session', state)
        const tools = new HostNodeTools(host, runId, 'main_session', undefined, undefined, allowOpenAgent && !!codex)
        const { handoff, reply } = await this.pi(model, affinity('main', conversationId), tools, user(instruction, images), signal,
          { messages: input.mainMessages ?? [], files: {} })
        const update = { handoff, commits: [...tools.commits.values()] }
        if (!handoff) return new Command({ goto: END, update: { reply } })
        if (handoff.action === 'open_task') return new Command({ goto: 'open_agent', update })
        if (handoff.action === 'deliver') return new Command({ goto: 'host_deliver', update })
        return new Command({ goto: 'author', update })
      }, { ends: ['author', 'host_deliver', 'open_agent', END] })
      .addNode('author', async (state: GraphState) => {
        enter('author', state)
        const { handoff, delivery, repairRounds } = state
        if (handoff.action === 'deliver' || handoff.action === 'open_task') throw new Error('当前交接未授权创作')
        const workKey = input.workKey ?? normalizeWorkspacePath(projectPath(host.workspaceRoot, handoff.to))
        const key = affinity('author', conversationId, workKey)
        const session = await authors.load(conversationId, workKey)
        const persist = () => authors.save(conversationId, workKey, session)
        const tools = new HostNodeTools(host, runId, 'author', handoff.to, session)
        const diff = await humanChanges(session, name => tools.snapshot(name, signal))
        const brief = repairRounds ? '按宿主事实修复：' + JSON.stringify(delivery?.targets.filter(t => t.error))
          : [instruction, JSON.stringify(handoff)].join('\n')
        const prompt = user(brief + diff, repairRounds ? undefined : images)
        const reply = input.authorEngine === 'codex' ? await this.controlled(key, session, prompt, tools, signal, persist)
          : (await this.pi(authorModel, key, tools, prompt, signal, session, persist)).reply
        const commits = new Map(state.commits.map(c => [c.path, c]))
        for (const [path, commit] of tools.commits) commits.set(path, commit)
        const conflicts = [...tools.conflicts.values()]
        if (!tools.commits.size && !conflicts.length) conflicts.push(...state.conflicts)
        return new Command({ goto: 'host_deliver', update: { reply, commits: [...commits.values()], conflicts,
          // A changed input invalidates previously exported companion files.
          ...(tools.commits.size || diff ? { delivery: undefined } : {}) } })
      }, { ends: ['host_deliver'] })
      .addNode('host_deliver', async (state: GraphState) => {
        enter('host_deliver', state)
        const { handoff, commits, conflicts, repairRounds } = state
        if (handoff.action === 'open_task') throw new Error('开放任务不能自动交付')
        const delivery = await new HostDeliveryCoordinator(host).deliver(runId, handoff, {
          signal, commits, conflicts, previous: state.delivery,
        })
        const update = { delivery }
        if (delivery.status === 'partial') {
          if (handoff.action !== 'deliver' && repairRounds < maxRepairRounds &&
            delivery.targets.some(t => t.repairable) && !delivery.targets.some(t => t.unknown))
            return new Command({ goto: 'author', update: { delivery, repairRounds: repairRounds + 1 } })
          return new Command({ goto: END, update })
        }
        if (handoff.action !== 'deliver' && handoff.needReply === true)
          return new Command({ goto: 'final_reply', update })
        return new Command({ goto: END, update })
      }, { ends: ['author', 'final_reply', END] })
      .addNode('final_reply', async (state: GraphState) => {
        enter('final_reply', state)
        const reply = await finalReply(model, instruction, state.delivery, signal)
        return new Command({ goto: END, update: { reply } })
      }, { ends: [END] })
      .addNode('open_agent', async (state: GraphState) => {
        enter('open_agent', state)
        if (!allowOpenAgent || !codex || state.handoff.action !== 'open_task') throw new Error('未授权开放 Agent')
        const turn = await codex.runTurn({ mode: 'open', cwd: host.workspaceRoot,
          prompt: state.handoff.instruction, sessionAffinityKey: affinity('open', conversationId),
          toolProjection: projectNodeTools([], 'open-agent'), signal }, this.options.onBrainEvent)
        signal.throwIfAborted()
        if (turn.outcome !== 'completed') throw new Error(turn.error ?? turn.outcome)
        return new Command({ goto: END, update: { reply: turn.text } })
      }, { ends: [END] })
      .addConditionalEdges(START, (state: GraphState) => !state.handoff ? 'main_session'
        : state.handoff.action === 'deliver' ? 'host_deliver' : 'author', ['main_session', 'author', 'host_deliver'])
      .compile({ checkpointer: saver })

    await saver.bindDefinition(affinity('thin-v1', conversationId, host.workspaceRoot, input.workKey ?? '', instruction,
      JSON.stringify([direct, images, input.authorEngine])))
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
    const initial = { ...(direct && { handoff: direct }), repairRounds: 0, commits: [], conflicts: [],
      ...(input.pauseBefore && { pauseBefore: input.pauseBefore }) }
    const output = await graph.invoke(prior ? new Command({ resume: true }) : initial, config)
    if (isInterrupted<{ node: NodeName }>(output)) {
      const saved = await graph.getState(config)
      return result(saved.values as GraphState, output.__interrupt__[0]!.value!.node)
    }
    return result(output as GraphState)
  }
}
