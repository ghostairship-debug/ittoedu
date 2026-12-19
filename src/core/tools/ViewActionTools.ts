import { z } from 'zod'
import type { ToolResult } from '../../shared/workbench/tools'
import type { ActionReceiptFacts, ObservationResult, ObservationViewport } from '../../shared/workbench/toolPorts'
import { MAX_VIEW_CHECK_STEPS, observationViewportSchema } from '../../shared/workbench/viewObservation'
import { isBlockingPreviewAction } from '../../shared/workbench/creationWorkflow'
import { handleToolTarget, projectToolTarget, toolRegistrationFor } from './ToolRegistration'

const handle = z.string().min(1).max(256)
const label = z.string().trim().min(1).max(300)
const namedElement = z.object({ label, role: z.string().trim().min(1).max(80).optional() })
const stepTarget = z.union([z.object({ handle }).strict(), namedElement.strict()])
const expectation = z.union([
  z.object({ text: label }).strict(),
  namedElement.extend({ value: z.string().max(8192).optional() }).strict(),
  z.object({ locationId: label, stateId: label.nullable().optional() }).strict(),
])
const stepFields = { target: stepTarget, expect: expectation.optional() }
const detail = z.literal('state').optional()
const checkFields = {
  detail,
  viewport: observationViewportSchema.optional(),
  purpose: z.enum(['required', 'diagnostic']).optional(),
  steps: z.array(z.discriminatedUnion('action', [
    z.object({ action: z.literal('click'), ...stepFields }).strict(),
    z.object({ action: z.literal('input'), ...stepFields, value: z.string().max(8192) }).strict(),
  ])).min(1).max(MAX_VIEW_CHECK_STEPS),
}
export const viewCheckInputSchema = z.union([
  z.object({ ...checkFields, target: handle }).strict(),
  z.object({ ...checkFields, project: z.string().min(1).max(1000).optional(), path: z.string().min(1).max(500) }).strict(),
  z.object(checkFields).strict(),
]).superRefine((input, ctx) => {
  for (const [index, step] of input.steps.entries()) {
    if ('handle' in step.target && (index !== 0 || 'target' in input || 'path' in input || input.viewport))
      ctx.addIssue({ code: 'custom', path: ['steps', index, 'target'], message: '仅首步可沿用上一观察的 handle；新目标、尺寸或后续步骤请使用 label 和可选 role。' })
  }
})
export type ViewCheckInput = z.infer<typeof viewCheckInputSchema>

export const viewActionToolSchemas = {
  'view.click': z.object({ handle, detail }).strict(),
  'view.input': z.object({ handle, value: z.string().max(8192), detail }).strict(),
} as const
export type ViewActionToolName = keyof typeof viewActionToolSchemas
type ViewActionToolContext = { execute(name: ViewActionToolName, input: unknown): Promise<ToolResult> }
const register = toolRegistrationFor<ViewActionToolContext>()
export const viewActionToolRegistrations = (Object.keys(viewActionToolSchemas) as ViewActionToolName[]).map(name => register({
  name,
  description: name === 'view.click'
    ? '点击最近一次 view/html 观察返回的元素 handle。同一会话返回实际结果、新句柄和截图，detail=state 只取状态和新句柄。actionReceipt 分别报告派发、应用确认、目标及观察事实。应用已确认而观察失败时仅重新观察，未知结果也不得重复点击。不改作者工程或用户现场。旧句柄冲突后重新观察。'
    : '向最近一次 view/html 观察返回的控件 handle 输入 value，可操作文本和滑块。同一会话返回实际值、新句柄和截图，detail=state 只取状态和新句柄。actionReceipt 保留已发生的输入和实际值不匹配事实。观察失败不撤销应用确认，先重新观察再决定纠正动作。不可输入密码或文件控件，不改作者工程。源码变化后重新观察。',
  inputSchema: viewActionToolSchemas[name],
  manual: { label: name === 'view.click' ? '操作页面按钮' : '操作页面输入', group: 'edit', targetKinds: ['document'] },
}, {
  capability: 'read', effect: 'html-preview-action', exposure: 'direct',
  supports: context => context.observations !== false && context.viewActions !== false || context.htmlActions !== false, targets: () => [],
  handler: (context, input) => context.execute(name, input),
}))
export const viewActionToolRegistration = (name: string) => viewActionToolRegistrations.find(tool => tool.name === name)

export const viewCheckRegistration = toolRegistrationFor<{ check(input: ViewCheckInput): Promise<ToolResult> }>()({
  name: 'view.check',
  description: '在获授权的预览中顺序检查关键路径。课件用 target/path 指定起点，按 view.observe 进入作者指定的初始状态或句柄绑定的状态。每步 action=click/input，target={label,role?} 精确匹配当前元素。沿用最新 handle 时仅首步可用，外层省略目标和尺寸。expect 优先用实际 locationId/stateId 核对跳转，也可匹配单个观察元素的 text 或控件标签及值。点击请选择能区分操作前后的预期结果。已明确的必要路径用 purpose=required，补充探查用 diagnostic。返回每步动作事实、匹配结果与最后可用画面。外层 detail=state 全程只查状态，不截图。目标歧义、失败或明确期望尚无证据时停止。冻结检查使用给定 scope path，导航离开原范围后在下一已授权范围另起检查。',
  inputSchema: viewCheckInputSchema,
  manual: { label: '检查交互路径', group: 'edit', targetKinds: ['document', 'course-surface'] },
}, {
  capability: 'read', effect: 'html-preview-action', exposure: 'direct',
  supports: context => context.observations !== false && context.viewActions !== false || context.htmlActions !== false,
  targets: (input, resolver) => 'target' in input ? handleToolTarget(input, resolver)
    : 'path' in input ? projectToolTarget(input, resolver) : undefined,
  handler: (context, input) => context.check(input),
})

type ReadResult = Extract<ToolResult, { kind: 'read' }>
type ObservedElement = NonNullable<ObservationResult['elements']>[number]
type Step = ViewCheckInput['steps'][number]
type Expectation = NonNullable<Step['expect']>
export interface ViewCheckStepResult {
  index: number
  tool: ViewActionToolName
  result: ToolResult
  before?: Pick<ObservationResult['identity'], 'documentId' | 'epoch' | 'revision' | 'locationId' | 'stateId'>
  viewport?: ObservationViewport
  target?: { label: string; role?: string }
  expectation?: { status: 'matched' | 'mismatch' | 'unverified'; actual?: string | null; reason?: 'already-matched' | 'missing-before' }
}
export interface ViewCheckReceipt {
  status: 'passed' | 'failed' | 'unverified'
  initial?: ToolResult
  steps: ViewCheckStepResult[]
  observationStep?: number
}
type CheckObservation = Partial<Pick<ObservationResult, 'identity' | 'elements' | 'actionReceipt'>>
  & { fullObservation?: { elements?: readonly ObservedElement[] }; coverage?: ObservationResult['coverage']; viewport?: ObservationViewport;
    observationScope?: { viewport?: ObservationViewport; frames?: { status: string; truncatedElements: number }[] } }
const normalized = (value: string) => value.replace(/\s+/gu, ' ').trim()
const observationData = (result?: ToolResult): CheckObservation | undefined =>
  (result?.kind === 'read' || result?.kind === 'error') && result.data && typeof result.data === 'object'
    ? result.data as CheckObservation : undefined
const visibleElements = (observation?: CheckObservation) => observation?.fullObservation?.elements ?? observation?.elements ?? []
const sameLabel = (element: ObservedElement, target: { label: string; role?: string }) =>
  normalized(element.label) === normalized(target.label) && (!target.role || (element.role || element.tag) === target.role)
const incompleteFrameCoverage = (observation: CheckObservation) =>
  observation.observationScope?.frames?.some(frame => frame.status === 'unavailable' || frame.truncatedElements > 0) ?? false

function checkExpected(expect: Expectation, observation: CheckObservation): NonNullable<ViewCheckStepResult['expectation']> {
  if ('locationId' in expect) {
    const identity = observation.identity
    if (!identity?.locationId || expect.stateId !== undefined && identity.stateId === undefined) return { status: 'unverified' }
    const matches = identity.locationId === expect.locationId && (expect.stateId === undefined || identity.stateId === expect.stateId)
    return { status: matches ? 'matched' : 'mismatch', actual: expect.stateId === undefined ? identity.locationId : identity.stateId }
  }
  const elements = visibleElements(observation)
  if ('text' in expect) {
    if (elements.some(element => normalized(element.text) === normalized(expect.text))) return { status: 'matched' }
    // Canvas, images and text without an indexed owner can still present the word.
    return { status: 'unverified' }
  }
  const matches = elements.filter(element => sameLabel(element, expect))
  if (matches.length > 1 || !matches.length && incompleteFrameCoverage(observation)) return { status: 'unverified' }
  const element = matches[0]
  if (!element) return { status: 'mismatch' }
  if (expect.value === undefined) return { status: 'matched' }
  return element.value === undefined ? { status: 'unverified' }
    : { status: element.value === expect.value ? 'matched' : 'mismatch', actual: element.value }
}

/** Sequential dispatch uses the same authorization and receipt producers as individual actions. */
export async function executeViewCheck(input: ViewCheckInput, observe: (target: Omit<ViewCheckInput, 'steps'>) => Promise<ToolResult>,
  act: (index: number, tool: ViewActionToolName, input: { handle: string; value?: string; detail?: 'state' }) => Promise<ToolResult>,
  currentIdentity: () => ObservationResult['identity'] | null): Promise<ToolResult> {
  const { steps, ...target } = input
  const check: ViewCheckReceipt = { status: 'unverified', steps: [] }
  let current: ReadResult | undefined
  let receipt: ActionReceiptFacts | undefined
  const finish = (): ToolResult => {
    const { actionReceipt: _prior, ...data } = observationData(current) ?? {}
    return { kind: 'read', data: { ...data, ...(receipt ? { actionReceipt: receipt } : {}), check }, ...(current?.images ? { images: current.images } : {}) }
  }
  if (!('handle' in steps[0]!.target)) {
    check.initial = await observe(target)
    if (check.initial.kind !== 'read') return finish()
    current = check.initial
    check.observationStep = -1
  }
  for (const [index, step] of steps.entries()) {
    const tool = step.action === 'input' ? 'view.input' : 'view.click'
    const wanted = step.target
    const observed = observationData(current)
    const matching = 'handle' in wanted ? [] : visibleElements(observed).filter(element => sameLabel(element, wanted))
    const targetAmbiguous = matching.length > 1 || matching.length === 1 && !!observed && incompleteFrameCoverage(observed)
    const handle = 'handle' in wanted ? wanted.handle : !targetAmbiguous ? matching[0]?.handle : undefined
    const identity = observed?.identity ?? currentIdentity()
    const before = identity?.locationId ? { documentId: identity.documentId, epoch: identity.epoch,
      revision: identity.revision, locationId: identity.locationId, stateId: identity.stateId } : undefined
    const selected = matching.length === 1 ? matching[0] : undefined
    const target = 'label' in wanted ? selected ? { label: selected.label, role: selected.role || selected.tag } : wanted : undefined
    const viewport = observed?.observationScope?.viewport ?? observed?.viewport ?? observed?.coverage?.viewport
    const stepIdentity = { ...(before ? { before } : {}), ...(target ? { target } : {}), ...(viewport ? { viewport } : {}) }
    if (!handle) {
      receipt = undefined
      check.steps.push({ index, tool, ...stepIdentity, result: { kind: 'error', code: targetAmbiguous ? 'view-check-target-ambiguous' : 'view-check-target-missing',
        message: targetAmbiguous ? '当前观察不能唯一确定目标；请使用定向观察或已确认的句柄。' : '当前观察没有对应目标；本步动作未发出。' } })
      return finish()
    }
    const result = await act(index, tool, { handle, ...(input.detail ? { detail: input.detail } : {}),
      ...(step.action === 'input' ? { value: step.value } : {}) })
    const outcome = observationData(result)
    receipt = outcome?.actionReceipt
    const facts: ViewCheckStepResult = { index, tool, result, ...stepIdentity }
    check.steps.push(facts)
    if (result.kind !== 'read' || receipt?.application !== 'applied' || receipt.observation !== 'complete' || !outcome) {
      if (receipt?.dispatch === 'dispatched' && (receipt.application !== 'not_applied' || receipt.observation === 'failed')) {
        current = undefined
        delete check.observationStep
      }
      if (isBlockingPreviewAction(receipt)) check.status = 'failed'
      return finish()
    }
    current = result
    check.observationStep = index
    let checked = step.expect ? checkExpected(step.expect, outcome)
      : receipt.goal === 'achieved' ? { status: 'matched' as const } : undefined
    if (step.action === 'click' && step.expect && checked?.status === 'matched') {
      const beforeObservation = observed ?? ('locationId' in step.expect && before ? { identity: before } : undefined)
      if (!beforeObservation) checked = { ...checked, status: 'unverified', reason: 'missing-before' }
      else if (checkExpected(step.expect, beforeObservation).status === 'matched')
        checked = { ...checked, status: 'unverified', reason: 'already-matched' }
    }
    if (checked) facts.expectation = checked
    if (checked?.status === 'mismatch' || receipt.goal === 'mismatch') {
      check.status = 'failed'
      return finish()
    }
    if (step.expect && checked?.status === 'unverified') return finish()
  }
  if (check.steps.every(step => step.expectation?.status === 'matched')) check.status = 'passed'
  return finish()
}
