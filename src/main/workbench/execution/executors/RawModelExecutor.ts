import { isIncompleteModelResponse, type ModelEvent, type ModelFailure, type ModelToolDefinition } from '../../../../shared/workbench/modelProvider'
import { isObject, TurnOutput, type BrainEventWriter, type BrainExecutor, type BrainTurnRequest } from './types'

export type RawModelRequest = BrainTurnRequest & { tools: readonly ModelToolDefinition[] }

export interface RawModelExecutorOptions {
  /** Bind the existing router's stream here, with the host's selection and native messages. */
  request(input: RawModelRequest): AsyncIterable<ModelEvent>
  /** Only the exact missing suffix, never a replay of the original turn. */
  continueText?(input: RawModelRequest, partial: { text: string; failure: ModelFailure }): AsyncIterable<ModelEvent>
}

export class RawModelExecutor implements BrainExecutor {
  readonly kind = 'raw-model'

  constructor(private readonly options: RawModelExecutorOptions) {}

  async runTurn(req: BrainTurnRequest, onEvent?: BrainEventWriter) {
    const out = new TurnOutput(onEvent)
    const { signal } = req
    const input = { ...req, tools: req.toolProjection.apiTools }
    try {
      signal.throwIfAborted()
      let events = this.options.request(input)
      let prefix = ''
      let canContinue = !!this.options.continueText
      for (;;) {
        let next: AsyncIterable<ModelEvent> | undefined
        for await (const event of events) {
          signal.throwIfAborted()
          switch (event.type) {
            case 'response.started':
              out.turnId = event.responseId
              out.emit({ type: 'status', status: 'started' })
              break
            case 'text.delta':
              if (!event.nonDelivery) out.delta(event.text)
              break
            case 'reasoning.delta': out.delta(event.text, true); break
            case 'usage.reported': out.report(event.usage); break
            case 'tool.delta':
              // Incomplete argument fragments are never invocations.
              canContinue = false
              break
            case 'response.failed': {
              const { failure, interruptedText, outputEnded } = event
              if (interruptedText !== undefined) out.text = prefix + interruptedText
              if (failure.kind === 'aborted') return out.finish('aborted')
              if (!canContinue || !out.text || outputEnded || !(isIncompleteModelResponse(failure)
                || failure.kind === 'transport' || failure.kind === 'timeout')) throw new Error(failure.message)
              canContinue = false
              prefix = out.text
              next = this.options.continueText!(input, { text: prefix, failure })
              break
            }
            case 'response.completed': {
              out.turnId = event.responseId
              if (event.usage) out.report(event.usage)
              if (event.assistant.content != null) {
                if (out.text === prefix) out.delta(event.assistant.content)
                else out.text = prefix + event.assistant.content
              }
              const seen = new Set<string>()
              for (const { id, name, argumentsText } of event.toolCalls) {
                const args: unknown = JSON.parse(argumentsText)
                if (!isObject(args) || !id || seen.has(id)) throw new Error(`无效或重复的工具调用 ${id}`)
                seen.add(id)
                await out.execute(req, { callId: id, name, input: args, turnId: out.turnId }, signal)
              }
              signal.throwIfAborted()
              return out.finish('completed')
            }
          }
          if (next) break
        }
        signal.throwIfAborted()
        if (!next) throw new Error('模型流在完成事件前截断')
        events = next
      }
    } catch (error) { return out.failure(error, signal) }
  }
}
