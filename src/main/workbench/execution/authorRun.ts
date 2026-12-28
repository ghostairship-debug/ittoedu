import { z } from 'zod'
import { localRunSchema } from '../../../core/tools/ordinaryJobs'
import { ordinaryCheckInput } from '../../../core/tools/ordinaryInput'
import { viewCheckInputSchema } from '../../../core/tools/ViewActionTools'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import { holdKeyAction, MAX_VIEW_CHECK_STEPS, viewActionFramesSchema, viewObserveInputSchema } from '../../../shared/workbench/viewObservation'
import { explorationInput, explorationTool } from './authorExploration'

const text = z.string(), strings = z.array(text), point = z.array(z.number()).length(2)
const control = z.strictObject({ label: text, value: text.optional() })
const action = z.strictObject({
  target: z.union([text, z.strictObject({ handle: text })]),
  within: text.optional(), role: text.optional(), text: text.optional(),
  drag: z.array(point).optional(), touch: z.boolean().optional(), secondTouch: point.optional(),
  keys: strings.min(1).max(2).optional(), ms: holdKeyAction.shape.durationMs.optional(),
  expect: z.union([text, control]).optional(),
})
const request = z.strictObject({
  page: text, size: point, detail: z.literal('state'),
  input: z.array(action).min(1).max(MAX_VIEW_CHECK_STEPS), frames: viewActionFramesSchema.shape.durationMs,
  argv: strings.min(1), sources: strings, question: text, wholeTask: z.boolean(),
}).partial()

// Publish only the inputs which the current services can actually receive.
// The native parsers still own key names, timing, coordinates and viewport limits.
function surface(tools: readonly ModelToolDefinition[]) {
  const observe = tools.some(tool => tool.name === 'view.observe')
  const check = tools.find(tool => tool.name === 'view.check')
  const frames = !!(check?.inputSchema.properties as ModelJsonObject | undefined)?.frames
  const local = tools.some(tool => tool.name === 'local.run')
  const explore = tools.some(tool => tool.name === explorationTool.name)
  const schema = request.pick({
    ...((observe || check) && { page: true, size: true, detail: true } as const),
    ...(check && { input: true } as const),
    ...(frames && { frames: true } as const),
    ...(local && { argv: true, sources: true } as const),
    ...(explore && { question: true, wholeTask: true } as const),
  })
  return { observe, check, frames, local, explore, schema }
}

export function authorRun(tools: readonly ModelToolDefinition[]): ModelToolDefinition | undefined {
  const { observe, check, frames, local, explore, schema } = surface(tools)
  if (!observe && !check && !local && !explore) return
  const { $schema, ...inputSchema } = z.toJSONSchema(schema, { io: 'input' })
  const description = [
    (observe || check) && 'page 给路径，size 指桌面视口宽高，不模拟手机。detail=state 省略常规截图。',
    observe && check && '省略 input 只看。',
    check && '按名点击或填 text，首步可用当前 handle。drag 给坐标序列，触屏加 touch。keys 给键码，第二键后半程叠按。拖动和按键需 ms。expect 字符串匹配新出现的完整可见文字。',
    frames && 'frames 为末步松开后采样毫秒，state 下也采帧。',
    local && '执行一条 argv，sources 列当前稿路径，按原审批。',
    explore && '仅显式 question 进入探索，可单给或随实操。整项非创作移交才单给问题加 wholeTask。',
  ].filter(Boolean).join('')
  return { name: 'run', description, inputSchema: inputSchema as ModelJsonObject }
}

const coordinates = ([x, y]: number[]) => ({ x, y })
function step({ target, role, within, text, drag, touch, secondTouch, keys, ms, expect }: z.infer<typeof action>) {
  if ([text, drag, keys].filter(item => item !== undefined).length > 1)
    throw new Error('每步只能输入文字、拖动或按键其中一项。')
  if (!drag && (touch !== undefined || secondTouch) || secondTouch && touch === false)
    throw new Error('touch 只用于拖动，secondTouch 需要触屏拖动。')
  if (!!(keys || drag) !== (ms !== undefined)) throw new Error('仅拖动和按键需给持续时间 ms。')
  if (typeof target !== 'string' && (role !== undefined || within !== undefined))
    throw new Error('role 和 within 只配合控件名使用。')
  const common = {
    target: typeof target === 'string' ? { label: target, ...(role !== undefined && { role }), ...(within !== undefined && { within }) } : target,
    ...(expect !== undefined && { expect: typeof expect === 'string' ? { text: expect } : expect }),
  }
  if (keys) return { ...common, action: 'holdKey', code: keys[0], ...(keys.length > 1 && { withKey: keys[1] }), durationMs: ms }
  if (drag) return { ...common, action: 'drag', path: drag.map(coordinates), durationMs: ms,
    pointer: touch || secondTouch ? 'touch' : 'mouse', ...(secondTouch && { withTouch: coordinates(secondTouch) }) }
  return text === undefined ? { ...common, action: 'click' } : { ...common, action: 'input', value: text }
}

/** One concrete operation. A separately requested question consumes its
 * settled receipt in the same run, without a second copy of the operation. */
export function resolveAuthorRun(input: unknown, tools: readonly ModelToolDefinition[]): { call: ModelToolCall; question?: ModelToolCall } {
  const { observe, schema } = surface(tools)
  const { page, size, detail, input: actions, frames, argv, sources, question, wholeTask } = schema.parse(input)
  const viewing = page !== undefined || size || detail || actions || frames !== undefined
  if (argv && viewing) throw new Error('每次 run 只作用于一个页面或一条 argv。')
  if (sources && !argv) throw new Error('sources 仅用于 argv 的输入文件。')
  if (wholeTask !== undefined && question === undefined || wholeTask && (argv || viewing))
    throw new Error('整项非创作移交须单独给 question 和 wholeTask。')
  const handoff = question === undefined ? undefined : { name: explorationTool.name,
    input: explorationInput.parse({ question, ...(wholeTask !== undefined && { wholeTask }) }) }
  let call: ModelToolCall
  if (argv) {
    const [command, ...args] = argv
    call = { name: 'local.run', input: localRunSchema.parse({ command, args, ...(sources && { sources }) }) }
  } else if (viewing) {
    if (frames !== undefined && !actions) throw new Error('frames 需要 input 指定末步动作。')
    const view = { ...(page !== undefined && { path: page }), ...(size && { viewport: { width: size[0], height: size[1] } }),
      ...(detail && { detail }) }
    if (actions) call = { name: 'view.check', input: viewCheckInputSchema.parse(ordinaryCheckInput({
      ...view, steps: actions.map(step), ...(frames !== undefined && { frames: { durationMs: frames } }),
    })) }
    else if (observe) call = { name: 'view.observe', input: viewObserveInputSchema.parse(view) }
    else throw new Error('当前仅可随输入查看页面。')
  } else if (handoff) return { call: handoff }
  else throw new Error('run 需指定页面、输入、程序或明确的问题。')
  return handoff ? { call, question: handoff } : { call }
}
