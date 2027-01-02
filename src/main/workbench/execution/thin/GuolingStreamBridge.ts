import { randomUUID } from 'node:crypto'
import type { AgentMessage, StreamFn } from '@earendil-works/pi-agent-core'
import type { ImageContent, Model, Api, ToolCall, Usage, TextContent } from '@earendil-works/pi-ai'
import { modelAcceptsImages, type ModelAssistantMessage, type ModelChatMessage, type ModelJsonObject, type ModelFinishReason, type ModelSelection,
  type ModelUsage } from '../../../../shared/workbench/modelProvider'
import { effectiveModelProtocol } from '../../../../shared/workbench/modelRouting'
import { modelContextBudget } from '../../../../core/execution/modelContextBudget'
import { errorMessage, isObject } from '../executors/types'
import { projectNodeTools } from '../../../../core/tools/GuolingToolProjection'
import type { GuolingAssistant, ModelChannel, ThinRun, ThinRuntimeOptions } from './types'

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

export function piModel(selection: ModelSelection): Model<Api> {
  const { connection, model } = selection
  return { id: model, name: model, api: effectiveModelProtocol(selection), provider: connection.provider,
    baseUrl: connection.baseURL, input: modelAcceptsImages(connection.capabilities.vision) ? ['text', 'image'] : ['text'],
    reasoning: connection.capabilities.reasoning === 'supported', cost, contextWindow: selection.contextWindow ?? 0,
    maxTokens: selection.outputLimit ?? 0 }
}

export function piUsage(usage?: ModelUsage): Usage {
  const { inputTokens = 0, outputTokens = 0, cachedInputTokens = 0, cacheWriteInputTokens = 0 } = usage ?? {}
  return { input: Math.max(0, inputTokens - cachedInputTokens - cacheWriteInputTokens), output: outputTokens,
    cacheRead: cachedInputTokens, cacheWrite: cacheWriteInputTokens, reasoning: usage?.reasoningTokens,
    totalTokens: usage?.totalTokens ?? inputTokens + outputTokens, cost: { ...cost, total: 0 } }
}

export function imageUrl(image: ImageContent) {
  return 'data:' + image.mimeType + ';base64,' + image.data
}

export function imageContent(url: string): ImageContent {
  const match = /^data:(image\/[\w.+-]+);base64,/.exec(url)
  if (!match) throw new Error('缺少图像数据')
  return { type: 'image', mimeType: match[1], data: url.slice(match[0].length) }
}

function parts(content: (TextContent | ImageContent)[], vision: boolean): ModelJsonObject[] {
  return content.map((part): ModelJsonObject => {
    if (part.type === 'text') return { type: 'text', text: part.text }
    if (!vision) return { type: 'text', text: '[当前模型不支持图片]' }
    return { type: 'image_url', image_url: { url: imageUrl(part) } }
  })
}

/** Keep the latest tool batch intact. Older window receipts stay paired with
 * their calls as the user works through a film, even when the pixels roll off. */
function firstMediaWindow(messages: readonly AgentMessage[], selection?: ModelSelection) {
  let tokens = selection ? modelContextBudget(selection).inputTokens / 2 : Infinity
  let bytes = 16 * 1024 * 1024
  let latest = true
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.role === 'assistant') latest = false
    if (message.role !== 'toolResult') continue
    const cost = (message.details as { mediaCost?: { bytes: number; tokens: number } } | undefined)?.mediaCost
    if (!cost) continue
    tokens -= cost.tokens
    bytes -= cost.bytes
    if (!latest && (bytes < 0 || tokens < 0)) return i + 1
  }
  return 0
}

/** Responses and Chat require string tool outputs. Send images after the entire batch
 * so each call has its paired result before the next user message. */
export function providerMessages(messages: readonly AgentMessage[], selection?: ModelSelection) {
  const protocol = selection && effectiveModelProtocol(selection)
  const responses = protocol?.endsWith('-responses')
  const vision = !selection || modelAcceptsImages(selection.connection.capabilities.vision)
  const out: ModelChatMessage[] = []
  const firstWindow = firstMediaWindow(messages, selection)
  const pictures: ModelJsonObject[] = []
  const flush = () => { if (pictures.length) out.push({ role: 'user', content: pictures.splice(0) }) }
  let foreignCalls = false
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'toolResult') flush()
    if (message.role === 'system') {
      out.push({ role: 'system', content: typeof message.content === 'string' ? message.content : message.content.map(c => c.text).join('') })
    } else if (message.role === 'user') {
      const media = (message as { guolingMedia?: { index: number; value: ModelJsonObject }[] }).guolingMedia
      const content = typeof message.content === 'string' ? message.content : parts(message.content, vision)
      if (Array.isArray(content)) for (const { index, value } of media ?? []) content.splice(index, 0, value)
      out.push({ role: 'user', content })
    } else if (message.role === 'assistant') {
      // Retain interrupted previews in the journal, never present them as executable calls.
      if (message.stopReason === 'aborted' || message.stopReason === 'error') continue
      const { guolingNativeResponses, guolingNativeAnthropic, guolingNativeChat } = message as GuolingAssistant
      const text = message.content.filter(c => c.type === 'text').map(c => c.text).join('')
      foreignCalls = false
      if (guolingNativeResponses && guolingNativeResponses.protocol === protocol) {
        out.push({ role: 'assistant', content: text || null, nativeResponses: guolingNativeResponses })
        continue
      }
      if (guolingNativeAnthropic && protocol === 'anthropic-messages') {
        out.push({ role: 'assistant', content: text || null, nativeAnthropic: guolingNativeAnthropic })
        continue
      }
      if (guolingNativeChat && protocol === 'openai-chat') {
        out.push(guolingNativeChat)
        continue
      }
      const calls = message.content.filter(c => c.type === 'toolCall').map(c => ({
        id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } }))
      if (responses && calls.length) {
        // A previous CLI turn has no Responses item identity. Never invent one.
        foreignCalls = true
        out.push({ role: 'assistant', content: text + JSON.stringify(calls) })
      } else if (text || calls.length) out.push({ role: 'assistant', content: text || null, ...(calls.length && { tool_calls: calls }) })
    } else {
      const blocks = parts(message.content, vision)
      const older = index < firstWindow && !!(message.details as { mediaCost?: unknown } | undefined)?.mediaCost
      const proof = older ? undefined : (message.details as { pictures?: ModelJsonObject[] } | undefined)?.pictures
      if (older) blocks.push({ type: 'text', text: '此前已提供该段，本次仅保留时码和记录。' })
      if (proof?.length) pictures.push(...proof)
      if (foreignCalls) out.push({ role: 'user', content: [{ type: 'text', text: '工具回执 ' + message.toolCallId }, ...blocks] })
      else if (protocol === 'anthropic-messages')
        out.push({ role: 'tool', tool_call_id: message.toolCallId, is_error: message.isError, content: blocks })
      else {
        const video = !older && message.toolName === 'video_read' && responses
          ? (message.details as { videoOutput?: ModelJsonObject } | undefined)?.videoOutput : undefined
        const text = video ? JSON.stringify(video) : blocks.filter(p => p.type === 'text').map(p => p.text).join('\n')
        out.push({ role: 'tool', tool_call_id: message.toolCallId, content: text })
        const images = blocks.filter(p => p.type === 'image_url')
        if (images.length) pictures.push({ type: 'text', text: '工具附图 ' + message.toolCallId }, ...images)
      }
    }
  }
  flush()
  return out
}

function toolCall(call: { id: string; name: string; argumentsText?: string; input?: unknown }): ToolCall {
  const raw = call.argumentsText ?? call.input
  const input = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!isObject(input)) throw new Error('工具参数不是对象 ' + call.name)
  return { type: 'toolCall', id: call.id, name: call.name, arguments: input as ModelJsonObject }
}

export function providerStopReason(reason: ModelFinishReason) {
  switch (reason) {
    case 'stop': return 'stop' as const
    case 'tool_calls': return 'toolUse' as const
    case 'length': return 'length' as const
    case 'content_filter': throw new Error('模型因内容过滤终止了回复 (content_filter)')
    default: throw new Error('未知模型终态 ' + (reason satisfies never))
  }
}

// Direct outputs have no Agent, tool executor or implicit retry.
export async function directReply(channel: ModelChannel, messages: ModelChatMessage[], signal: AbortSignal,
  { requestId = randomUUID() as string, controlled, codex, cwd, key, prompt, profile = 'author' }: {
    requestId?: string; controlled?: ThinRun['controlled']; codex?: ThinRuntimeOptions['codex']
    cwd: string; key: string; prompt: string; profile?: 'author' | 'main-session'
  }): Promise<ModelAssistantMessage> {
  signal.throwIfAborted()
  if (controlled?.kind === 'codex-cli') {
    if (!codex) throw new Error('未连接受控 Codex')
    const response = await codex.runTurn({ mode: 'controlled', cwd, sessionAffinityKey: key, signal,
      model: controlled.model, effort: controlled.effort, allowApprovalInterceptionFallback: controlled.allowApprovalInterceptionFallback,
      messages, prompt, toolProjection: projectNodeTools([], profile) })
    signal.throwIfAborted()
    if (response.outcome !== 'completed') throw new Error(response.error ?? response.outcome)
    return { role: 'assistant' as const, content: response.text }
  }
  for await (const event of channel.provider.stream({ requestId, selection: channel.selection, messages, tools: [] }, { signal })) {
    signal.throwIfAborted()
    channel.onEvent?.(event)
    signal.throwIfAborted()
    if (event.type === 'response.failed') throw Object.assign(new Error(event.failure.message), { failure: event.failure })
    if (event.type !== 'response.completed') continue
    if (event.toolCalls.length || providerStopReason(event.finishReason) !== 'stop') throw new Error('没有收到完整正文，未应用')
    return event.assistant
  }
  throw new Error('未收到交付回执')
}

/** Exactly one provider request. Pi owns tool execution and continuation.
 * Both Pi packages are import-only ESM in the desktop CommonJS build. */
export function createGuolingStreamFn(channel: ModelChannel, sessionAffinity?: { key: string }, author = false): StreamFn {
  return async (model, context, options) => {
    const { createAssistantMessageEventStream, collapseSystemMessages, getCurrentTools } = await import('./piRuntime.mjs')
    const stream = createAssistantMessageEventStream()
    const { signal } = options ?? {}
    const partial: GuolingAssistant = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
      timestamp: Date.now(), content: [], usage: piUsage(), stopReason: 'pending' }
    const fail = (cause: unknown) => {
      if (partial.stopReason !== 'pending') return
      const reason = signal?.aborted || partial.guolingFailure?.kind === 'aborted' ? 'aborted' : 'error'
      partial.stopReason = reason
      partial.errorMessage = errorMessage(cause)
      stream.push({ type: 'error', reason, error: partial })
      stream.end()
    }
    const abort = () => fail(signal?.reason ?? '已取消')
    async function run() {
      signal?.throwIfAborted()
      signal?.addEventListener('abort', abort, { once: true })
      const { messages } = collapseSystemMessages(context)
      const tools = getCurrentTools(messages).map(t => ({ name: t.name, description: t.description,
        inputSchema: t.parameters as ModelJsonObject }))
      const request = { requestId: randomUUID(), selection: channel.selection, tools,
        sessionAffinity: sessionAffinity ?? (options?.sessionId ? { key: options.sessionId } : undefined),
        messages: providerMessages(messages, channel.selection) }
      stream.push({ type: 'start', partial })
      const previews = new Map<number, number>()
      let textIndex: number | undefined, thinkingIndex: number | undefined
      function appendText(delta: string) {
        if (textIndex === undefined) {
          textIndex = partial.content.push({ type: 'text', text: '' }) - 1
          stream.push({ type: 'text_start', contentIndex: textIndex, partial })
        }
        const block = partial.content[textIndex]
        if (block.type === 'text') block.text += delta
        stream.push({ type: 'text_delta', contentIndex: textIndex, delta, partial })
      }
      function startTool(index: number, id = '', name = '') {
        let contentIndex = previews.get(index)
        if (contentIndex === undefined) {
          contentIndex = partial.content.push({ type: 'toolCall', id, name, arguments: {} }) - 1
          previews.set(index, contentIndex)
          stream.push({ type: 'toolcall_start', contentIndex, partial })
        }
        return contentIndex
      }
      for await (const ev of channel.provider.stream(request, { signal })) {
        signal?.throwIfAborted()
        channel.onEvent?.(ev)
        signal?.throwIfAborted()
        if ('usage' in ev && ev.usage) {
          partial.guolingUsage = { ...partial.guolingUsage, ...ev.usage }
          partial.usage = piUsage(partial.guolingUsage)
        }
        switch (ev.type) {
          case 'response.started': partial.responseId = ev.responseId; break
          case 'response.failed':
            partial.guolingFailure = ev.failure
            return fail(ev.failure.message)
          case 'text.delta': appendText(ev.text); break
          case 'reasoning.delta': {
            if (thinkingIndex === undefined) {
              thinkingIndex = partial.content.push({ type: 'thinking', thinking: '' }) - 1
              stream.push({ type: 'thinking_start', contentIndex: thinkingIndex, partial })
            }
            const block = partial.content[thinkingIndex]
            if (block.type === 'thinking') block.thinking += ev.text
            stream.push({ type: 'thinking_delta', contentIndex: thinkingIndex, delta: ev.text, partial })
            break
          }
          case 'tool.delta': {
            const contentIndex = startTool(ev.index, ev.id, ev.name)
            stream.push({ type: 'toolcall_delta', contentIndex, delta: ev.argumentsDelta, partial })
            break
          }
          case 'response.completed': {
            partial.responseId = ev.responseId
            partial.responseModel = ev.actualModel
            partial.rawStopReason = ev.finishReason
            const reason = providerStopReason(ev.finishReason)
            if (reason !== 'length') {
              partial.guolingNativeResponses = ev.assistant.nativeResponses
              partial.guolingNativeAnthropic = ev.assistant.nativeAnthropic
              if (effectiveModelProtocol(channel.selection) === 'openai-chat' && ev.assistant.tool_calls)
                partial.guolingNativeChat = ev.assistant
            }
            if (thinkingIndex !== undefined) {
              const block = partial.content[thinkingIndex]
              if (block.type === 'thinking') stream.push({ type: 'thinking_end', contentIndex: thinkingIndex, content: block.thinking, partial })
            }
            if (textIndex === undefined && ev.assistant.content) appendText(ev.assistant.content)
            if (textIndex !== undefined) {
              const content = ev.assistant.content ?? ''
              partial.content[textIndex] = { type: 'text', text: content }
              stream.push({ type: 'text_end', contentIndex: textIndex, content, partial })
            }
            const complete = new Set<number>()
            for (const [i, raw] of ev.toolCalls.entries()) {
              // A truncated response can retain complete local edits only. In particular
              // do not dispatch a handoff, generation or other external side effect.
              if (reason === 'length' && (!author || !['write', 'patch'].includes(raw.name))) continue
              let call: ToolCall
              try { call = toolCall(raw) }
              catch (error) {
                if (reason !== 'length') throw error
                continue
              }
              complete.add(i)
              const contentIndex = startTool(i, call.id, call.name)
              partial.content[contentIndex] = call
              stream.push({ type: 'toolcall_end', contentIndex, toolCall: call, partial })
            }
            for (const [index, position] of [...previews].sort((a, b) => b[1] - a[1])) {
              if (complete.has(index)) continue
              if (reason !== 'length') throw new Error('工具调用未完整返回')
              partial.content.splice(position, 1)
            }
            // Pi discards every call on length. Preserve rawStopReason for the graph,
            // and pass Pi only the independently parsed calls for schema validation.
            partial.stopReason = reason === 'length' && complete.size ? 'toolUse' : reason
            stream.push({ type: 'done', reason: partial.stopReason, message: partial })
            stream.end()
            return
          }
        }
      }
      fail('模型流未返回终态，结果未知')
    }
    void run().catch(fail).finally(() => signal?.removeEventListener('abort', abort))
    return stream
  }
}
