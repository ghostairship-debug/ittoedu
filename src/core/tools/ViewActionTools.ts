import { z } from 'zod'
import type { ModelJsonObject } from '../../shared/workbench/modelProvider'
import type { ToolResult } from '../../shared/workbench/tools'
import type { ActionReceiptFacts, ObservationResult, ObservationViewport, ObservedControlState } from '../../shared/workbench/toolPorts'
import { htmlObservationOptions, MAX_VIEW_CHECK_STEPS, observationViewportSchema, dragAction, holdKeyAction, viewGestureSchema,
  viewHandle as handle, viewInspectSchema,
  viewActionFramesSchema, type ViewActionFrames, type ViewGesture } from '../../shared/workbench/viewObservation'
import { isBlockingPreviewAction } from '../../shared/workbench/creationWorkflow'
export type { ViewGesture } from '../../shared/workbench/viewObservation'

const label = z.string().trim().min(1).max(300)
const namedElement = z.strictObject({ label, role: z.string().trim().min(1).max(80).optional() })
const namedTarget = namedElement.extend({ within: label.optional() })
const value = z.string().max(8192)
const pageExpectations = [z.strictObject({ text: label }), namedElement.extend({ value: value.optional() })] as const
const click = z.strictObject({ action: z.literal('click') })
const inputText = z.strictObject({ action: z.literal('input'), value })
const steps = <T extends z.ZodType>(step: T) => z.array(step).min(1).max(MAX_VIEW_CHECK_STEPS)
// These are nested properties, so each schema must be self-contained.
function wireSchema(schema: z.ZodType) {
  const { $schema, ...items } = z.toJSONSchema(schema, { io: 'input' })
  return items as ModelJsonObject
}
const detail = z.literal('state').optional()
const stepTarget = z.union([z.strictObject({ handle }), namedTarget])
const expected = z.union([...pageExpectations, z.strictObject({ locationId: label, stateId: label.nullable().optional() })])
const actionFields = { handle, detail, expect: expected.optional(), frames: viewActionFramesSchema.optional() }
const stepFields = { target: stepTarget, expect: expected.optional() }
const checkFields = {
  detail,
  frames: actionFields.frames,
  viewport: observationViewportSchema.optional(),
  purpose: z.enum(['required', 'diagnostic']).optional(),
  steps: steps(z.discriminatedUnion('action', [click.extend(stepFields), inputText.extend(stepFields),
    holdKeyAction.extend(stepFields), dragAction.extend(stepFields)])),
}
// Share the same target and expectation once on the wire, instead of charging
// for them once per action at every turn. The parser above checks exact fields.
function actionSteps(fields: { target: z.ZodType; expect: z.ZodType }) {
  const shared = { target: z.object({}), expect: z.object({}).optional() }
  const shape = wireSchema(steps(z.object(fields)))
  return { ...shape, items: { ...shape.items as ModelJsonObject, ...wireSchema(z.union([
    click.extend(shared), inputText.extend(shared), holdKeyAction.extend(shared), dragAction.extend(shared),
  ])) } }
}
export const viewCheckSteps = actionSteps(stepFields)
export const viewInspect = wireSchema(viewInspectSchema)
export const viewActionFrames = wireSchema(viewActionFramesSchema)
// A newly authored page has no previous handle or GLX navigation identity.
export const pageCheckSteps = actionSteps({ target: namedTarget, expect: z.union(pageExpectations).optional() })
export const viewCheckInputSchema = z.union([
  z.object({ ...checkFields, target: handle }).strict(),
  z.object({ ...checkFields, project: z.string().min(1).max(1000).optional(), path: z.string().min(1).max(500) }).strict(),
  z.object(checkFields).strict(),
]).superRefine((input, ctx) => {
  for (const [index, step] of input.steps.entries()) {
    if ('handle' in step.target && (index !== 0 || 'project' in input))
      ctx.addIssue({ code: 'custom', path: ['steps', index, 'target'], message: '仅首步可沿用当前观察的 handle。工程路径或后续步骤请用 label，可加 role 和所在分组 within。' })
  }
})
export type ViewCheckInput = z.infer<typeof viewCheckInputSchema>

/** Internal dispatch to the preview ports. Only view.check is callable. */
export const viewActionToolSchemas = {
  'view.click': z.strictObject({ ...actionFields, gesture: viewGestureSchema.optional() }),
  'view.input': z.strictObject({ ...actionFields, value }),
} as const
export type ViewActionToolName = keyof typeof viewActionToolSchemas

/** The HTML preview shares these actions and the same observation viewport. */
export const htmlActionToolSchemas = {
  'html.observe': z.object({ ...htmlObservationOptions, detail: z.enum(['state', 'overview', 'full']).optional() }).strict(),
  'html.navigate': z.object({ index: z.number().int().min(0).max(10_000) }).strict(),
  'html.click': viewActionToolSchemas['view.click'],
  'html.input': viewActionToolSchemas['view.input'],
  'html.errors': z.object({ viewport: htmlObservationOptions.viewport, openIfNeeded: z.literal(true).optional() }).strict(),
} as const
export type HtmlActionToolName = keyof typeof htmlActionToolSchemas
export const isHtmlActionTool = (name: string): name is HtmlActionToolName =>
  Object.hasOwn(htmlActionToolSchemas, name)

type ReadResult = Extract<ToolResult, { kind: 'read' }>
type ObservedElement = NonNullable<ObservationResult['elements']>[number]
type Step = ViewCheckInput['steps'][number]
export type Expectation = NonNullable<Step['expect']>
// Standalone HTML has a document revision but no GLX location.
type CheckIdentity = Pick<ObservationResult['identity'], 'documentId' | 'epoch' | 'revision' | 'stateId'> & { locationId?: string }
/** A named action can reveal an off-screen control inside the current isolated
 * HTML preview. This is an internal continuation, not an author-facing tool. */
export interface HtmlActionRevealInput {
  generation: number
  loadId: string
  action: 'click' | 'input'
  target: z.infer<typeof namedTarget>
  detail?: 'state'
}
export interface ViewCheckStepResult {
  index: number
  tool: ViewActionToolName
  action?: ViewGesture['action']
  result: ToolResult
  before?: CheckIdentity
  viewport?: ObservationViewport
  target?: z.infer<typeof namedTarget>
  candidates?: Pick<ObservedElement, 'handle' | 'role' | 'label' | 'within' | 'rect'>[]
  controlChange?: { before: ObservedControlState; after: ObservedControlState }
  changes?: { appeared: string[]; disappeared: string[] }
  expectation?: { status: 'matched' | 'mismatch' | 'unverified'; actual?: string | null
    relatedVisibleText?: string[]
    reason?: 'already-matched' | 'missing-before' | 'text-not-observed' | 'label-not-observed' | 'timer-only' | 'score-only' | 'version-changed' }
}
export type PageFault = 'not_dispatched' | 'dispatched_unverified' | 'confirmed_defect'
export interface ViewCheckReceipt {
  status: 'passed' | 'failed' | 'unverified'
  fault?: PageFault
  initial?: ToolResult
  steps: ViewCheckStepResult[]
  stepCount?: number
  appliedSteps?: number[]
  expectedSteps?: number[]
  matchedSteps?: number[]
  observationStep?: number
}
type CheckObservation = Partial<Pick<ObservationResult, 'elements' | 'structure' | 'actionReceipt'>>
  & { identity?: CheckIdentity & { loadId?: string }; source?: string; generation?: number
    fullObservation?: Partial<Pick<ObservationResult, 'elements' | 'structure'>>; coverage?: ObservationResult['coverage']; viewport?: ObservationViewport;
    observationScope?: { viewport?: ObservationViewport; frames?: { status: string; truncatedElements: number }[] } }
const normalized = (value: string) => value.replace(/\s+/gu, ' ').trim()
const observationData = (result?: ToolResult): CheckObservation | undefined =>
  (result?.kind === 'read' || result?.kind === 'error') && result.data && typeof result.data === 'object'
    ? result.data as CheckObservation : undefined
const visibleElements = (observation?: CheckObservation) => observation?.fullObservation?.elements ?? observation?.elements ?? []
const sameLabel = (element: Pick<ObservedElement, 'tag' | 'role' | 'label'>, target: { label: string; role?: string }) =>
  normalized(element.label) === normalized(target.label) && (!target.role || (element.role || element.tag) === target.role)
const interactive = (e: ObservedElement) => e.interactive ?? (e.editable ||
  /^(button|a|input|select|textarea|summary)$/.test(e.tag) ||
  /^(button|link|checkbox|combobox|menuitem|option|radio|slider|switch|tab|textbox)$/.test(e.role))

type ActionElement = Pick<ObservedElement, 'tag' | 'role' | 'label' | 'within' | 'editable'>
function inActionScope(e: ActionElement, target: z.infer<typeof namedTarget>, action: Step['action']) {
  if (target.within && normalized(e.within ?? '') !== normalized(target.within)) return false
  // Native inputs used to be identified by tag. Numeric fields can also be
  // filled by typing. Count all compatible fields to retain ambiguity checks.
  const byTag = target.role === e.tag && (e.tag === 'input' || e.tag === 'textarea' || e.tag === 'select')
  const numericEntry = action === 'input' && target.role === 'textbox' && e.tag === 'input' && e.editable && e.role === 'spinbutton'
  return byTag || numericEntry || !target.role || (e.role || e.tag) === target.role
}

export function matchesViewActionTarget(e: ActionElement, target: z.infer<typeof namedTarget>, action: Step['action']) {
  return inActionScope(e, target, action) && normalized(e.label) === normalized(target.label)
}

// Only resolve abbreviations among visible controls, never when scrolling to
// an unseen control or deciding whether an expectation has been satisfied.
function shortCaption(e: ObservedElement, wanted: string) {
  if (!e.editable && e.text && normalized(e.text) === wanted) return true
  if (!/\p{L}/u.test(wanted)) return false
  const caption = normalized(e.label).replace(/^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D ]+/u, '')
  // Accept a whole title before a separated count or quantity. Do not
  // search arbitrary substrings: a different verb can reverse the action.
  return caption === wanted || caption.startsWith(wanted) && /^(?: [（(]?|[（(])\p{N}/u.test(caption.slice(wanted.length))
}

function actionMatches(elements: readonly ObservedElement[], target: z.infer<typeof namedTarget>, action: Step['action']) {
  const wanted = normalized(target.label)
  const scoped = elements.filter(e => inActionScope(e, target, action))
  const controls = scoped.filter(e => interactive(e) && (action !== 'input' || e.editable))
  const exact = controls.filter(e => normalized(e.label) === wanted)
  if (exact.length) return exact
  // A page can delegate clicks on plain elements. An abbreviated caption
  // must not displace a target that already matched the full name.
  const delegated = scoped.filter(e => normalized(e.label) === wanted)
  return delegated.length ? delegated : controls.filter(e => shortCaption(e, wanted))
}

/** Suggest only names the next step can actually resolve. Without a unique
 * group, repeated labels still need a handle. */
export function viewCheckTargets(elements: readonly ObservedElement[]) {
  const unique = new Map<string, ObservedElement | null>()
  for (const element of elements) {
    if (!element.label) continue
    const base = JSON.stringify([normalized(element.label), element.role || element.tag])
    if (element.within) unique.set(base, null)
    const key = element.within ? base + normalized(element.within) : base
    unique.set(key, unique.has(key) ? null : element)
  }
  const rank = (e: ObservedElement) => Number(interactive(e))
  return [...unique.values()].filter(e => e !== null).sort((a, b) => rank(b) - rank(a)).slice(0, 24)
    .flatMap(e => {
      const target = namedTarget.safeParse({ label: e.label, role: e.role || e.tag, ...(e.within && { within: e.within }) })
      return target.success ? [target.data] : []
    })
}
const incompleteFrameCoverage = (observation: CheckObservation) =>
  observation.observationScope?.frames?.some(frame => frame.status === 'unavailable' || frame.truncatedElements > 0) ?? false

// An elapsed time or a final tally describes a frame. Neither identifies
// the action that caused it or establishes what happened between frames.
function incidentalReading(element: ObservedElement, content: string) {
  if (element.role === 'timer') return 'timer-only'
  // A field caption may be long. A separate result clause (including one
  // followed by a comma and a tally) is more than a field and its value.
  const text = normalized(content)
  const reading = /(?<!\d)(?:([1-9]\d*) *\/ *\1(?: *分)?|\d{1,2}:\d{2}(?::\d{2})?)$/u.exec(text)
  if (!reading || /\p{L}.*[,，。;；!?！？]/u.test(text)) return
  return reading[1] ? 'score-only' : 'timer-only'
}

type ElementExpectation = Exclude<Expectation, { locationId: string }>
function assertionMatches(expect: ElementExpectation, observation: CheckObservation) {
  const elements = visibleElements(observation)
  if ('label' in expect) return elements.filter(element => sameLabel(element, expect))
  const text = normalized(expect.text)
  const matches: ObservedElement[] = []
  for (const element of elements) {
    for (const run of element.textRuns ?? [element.text]) if (normalized(run) === text) matches.push(element)
  }
  return matches
}

// Compare only this action's captures. A caption can move from a menu
// option to a readout without becoming new text or proving the assertion.
function capturedChanges(before: CheckObservation, after: CheckObservation, expect?: Expectation) {
  const text = (frame: CheckObservation, other: CheckObservation) => {
    const strings = new Set<string>()
    const add = (s: unknown) => { if (typeof s === 'string' && s.trim()) strings.add(s.trim()) }
    if (expect && !('locationId' in expect)) for (const item of assertionMatches(expect, frame)) {
      const caption = 'label' in expect ? expect.label : expect.text
      add(`${item.role || item.tag} ${caption}${item.within ? ' (' + item.within + ')' : ''}`)
    }
    // A first-step handle supplies elements only. Do not present extra
    // sampling coverage after the click as newly appeared content.
    const data = frame.fullObservation ?? frame, peer = other.fullObservation ?? other
    if (Array.isArray(data.structure) && Array.isArray(peer.structure)) data.structure.forEach(add)
    if (Array.isArray(data.elements) && Array.isArray(peer.elements)) for (const item of data.elements) {
      add(item.label); add(item.text); add(item.value)
    }
    return strings
  }
  const a = text(before, after), b = text(after, before)
  const diff = (from: Set<string>, to: Set<string>) =>
    [...from].filter(s => !to.has(s)).slice(0, 6).map(s => s.length > 160 ? s.slice(0, 160) + '…' : s)
  const appeared = diff(b, a), disappeared = diff(a, b)
  if (expect || appeared.length || disappeared.length) return { appeared, disappeared }
}

export function viewStepChanges(before: ToolResult | undefined, after: ToolResult) {
  const a = before?.kind === 'read' && observationData(before)
  const b = after.kind === 'read' && observationData(after)
  if (a && b) return capturedChanges(a, b)
}

/** Local polling inspects state without issuing fresh handles or accepting a goal. */
export function hasExpectedState(expect: Expectation, elements: readonly Omit<ObservedElement, 'handle'>[],
  runtime?: { locationId: string; stateId?: string | null }) {
  if ('locationId' in expect) return runtime?.locationId === expect.locationId
    && (expect.stateId === undefined || runtime.stateId === expect.stateId)
  return checkExpected(expect, { elements: elements.map(element => ({ ...element, handle: '' })) }).status === 'matched'
}

export function checkExpected(expect: Expectation, observation: CheckObservation, before?: CheckObservation,
  writtenControl?: (element: ObservedElement) => boolean, clickedLabel?: string): NonNullable<ViewCheckStepResult['expectation']> {
  if ('locationId' in expect) {
    const identity = observation.identity
    if (!identity?.locationId || expect.stateId !== undefined && identity.stateId === undefined) return { status: 'unverified' }
    const matches = identity.locationId === expect.locationId && (expect.stateId === undefined || identity.stateId === expect.stateId)
    return { status: matches ? 'matched' : 'mismatch', actual: expect.stateId === undefined ? identity.locationId : identity.stateId }
  }
  const matches = assertionMatches(expect, observation)
  // Count full matches, but keep all label candidates for ambiguity and value mismatches below.
  if (before && matches.length) {
    const count = (items: ObservedElement[]) => 'label' in expect && expect.value !== undefined
      ? items.filter(e => e.value === expect.value).length : items.length
    const current = count(matches)
    if (current && count(assertionMatches(expect, before)) >= current
      && !(matches.length === 1 && writtenControl?.(matches[0]!)))
      return { status: 'unverified', reason: 'already-matched' }
  }
  if ('text' in expect) {
    if (matches.some(e => !incidentalReading(e, expect.text))) return { status: 'matched' }
    // A newly displayed, exact choice echoed from the clicked control is
    // additional evidence. Its punctuation alone cannot identify a clock.
    if (before && clickedLabel && matches.some(e => e.role !== 'timer')
      && (' ' + normalized(clickedLabel) + ' ').includes(' ' + normalized(expect.text) + ' '))
      return { status: 'matched', actual: expect.text }
    if (matches.length) return { status: 'unverified', reason: incidentalReading(matches[0]!, expect.text), actual: expect.text }
    // A fragment can belong to the opposite claim. Surface the whole new
    // reading for the author, never promote a substring to a successful action.
    if (before) {
      const fragment = normalized(expect.text)
      const related = (frame: CheckObservation) => visibleElements(frame)
        .flatMap(element => element.textRuns ?? [element.text]).map(normalized)
        .filter(run => run.length <= 160 && run.includes(fragment))
      const prior = new Set(related(before))
      const appeared = [...new Set(related(observation))].filter(run => !prior.has(run)).slice(0, 2)
      if (appeared.length) return { status: 'unverified', reason: 'text-not-observed', relatedVisibleText: appeared }
    }
    // Canvas, images and text without an indexed owner can still present the word.
    return { status: 'unverified', reason: 'text-not-observed' }
  }
  if (matches.length > 1 || !matches.length && incompleteFrameCoverage(observation)) return { status: 'unverified' }
  const element = matches[0]
  if (!element) return { status: 'unverified', reason: 'label-not-observed' }
  const incidental = incidentalReading(element, element.label)
  if (incidental && expect.value === undefined) return { status: 'unverified', reason: incidental, actual: element.label }
  if (expect.value === undefined) return { status: 'matched' }
  return element.value === undefined ? { status: 'unverified' }
    : { status: element.value === expect.value ? 'matched' : 'mismatch', actual: element.value }
}

// The input ACK precedes the final capture. Only a native control exposes its
// full value there (contenteditable exposes sampled text). A changed value can
// be intentional, so withdraw the implicit match without rejecting the action.
function implicitInputResult(requested: string, after?: ObservedElement): NonNullable<ViewCheckStepResult['expectation']> {
  if (after?.value !== undefined && /^(input|textarea|select)$/.test(after.tag)) {
    const retained = after.role === 'slider' ? Number(after.value) === Number(requested) : after.value === requested
    if (!retained) return { status: 'unverified', actual: after.value }
  }
  return { status: 'matched' }
}

/** Sequential dispatch uses the same authorization and receipt producers as individual actions. */
export async function executeViewCheck(input: ViewCheckInput, observe: (target: Omit<ViewCheckInput, 'steps'>) => Promise<ToolResult>,
  act: (index: number, tool: ViewActionToolName, input: { handle: string; value?: string; detail?: 'state'; expect?: Expectation; gesture?: ViewGesture; frames?: ViewActionFrames }) => Promise<ToolResult>,
  currentIdentity: () => ObservationResult['identity'] | null,
  handleElements?: (handle: string) => ObservationResult['elements'],
  sameControl?: (before: string, after: string) => boolean | undefined,
  currentHtmlScope?: (path?: string) => Promise<boolean>,
  reveal?: (input: HtmlActionRevealInput) => Promise<ToolResult | undefined>): Promise<ToolResult> {
  const { steps, frames, ...target } = input
  const check: ViewCheckReceipt = { status: 'unverified', steps: [] }
  let current: ReadResult | undefined
  let receipt: ActionReceiptFacts | undefined
  const finish = (completed = false): ToolResult => {
    const { actionReceipt: _prior, ...data } = observationData(current) ?? {}
    // Include declared expectations even when a batch stopped before them.
    // An acknowledged input can still be contradicted by its own final frame.
    const expectedSteps = steps.flatMap((step, index) =>
      step.expect || check.steps[index]?.expectation ? [index] : [])
    const matchedSteps = expectedSteps.filter(index => check.steps[index]?.expectation?.status === 'matched')
    const appliedSteps = check.steps.filter(step => observationData(step.result)?.actionReceipt?.application === 'applied').map(step => step.index)
    // A verified prerequisite (e.g. entering a value) cannot verify a later submit.
    if (completed && matchedSteps.length > 0 && matchedSteps.length === expectedSteps.length
      && check.steps.at(-1)?.expectation?.status === 'matched') check.status = 'passed'
    if (check.status === 'failed') check.fault = 'confirmed_defect'
    else if (check.status === 'unverified') {
      const sent = receipt?.trustedInputDispatched ?? (receipt?.dispatch === 'dispatched' && receipt.application !== 'not_applied')
      check.fault = sent ? 'dispatched_unverified' : 'not_dispatched'
    }
    return { kind: 'read', data: { ...data, ...(receipt ? { actionReceipt: receipt } : {}),
      check: { ...check, stepCount: steps.length, appliedSteps, expectedSteps, matchedSteps } }, ...(current?.images ? { images: current.images } : {}) }
  }
  const first = steps[0]!.target
  if (!('handle' in first)) {
    check.initial = await observe(target)
    if (check.initial.kind !== 'read') return finish()
    current = check.initial
    check.observationStep = -1
  }
  for (const [index, step] of steps.entries()) {
    const tool = step.action === 'input' ? 'view.input' : 'view.click'
    const wanted = step.target
    // Resolve before dispatch consumes the handle, using its complete capture even for paged observations.
    // A repeated path may only confirm the active preview. Re-observing here
    // would invalidate the very handle that disambiguated the action.
    let elements: ObservationResult['elements']
    if ('handle' in wanted) {
      const scoped = 'path' in input || 'target' in input || !!input.viewport
      if (!scoped || await currentHtmlScope?.('path' in input ? input.path : undefined)) elements = handleElements?.(wanted.handle)
      if ((scoped || elements !== undefined) && !elements?.some(e => e.handle === wanted.handle)) {
        check.initial = { kind: 'error', code: 'observation-stale', message: '目标、尺寸或句柄与当前 HTML 观察不一致，未执行动作。请重新观察目标页面。' }
        return finish()
      }
    }
    let observed: CheckObservation | undefined = elements ? { elements, identity: currentIdentity() ?? undefined } : observationData(current)
    let matching = 'handle' in wanted ? [] : actionMatches(visibleElements(observed), wanted, step.action)
    if (!matching.length && reveal && 'label' in wanted && (step.action === 'input' || step.action === 'click')
      && observed?.source === 'isolated-html-preview' && observed.identity?.loadId && observed.generation !== undefined
      && !incompleteFrameCoverage(observed)) {
      const revealed = await reveal({ generation: observed.generation, loadId: observed.identity.loadId,
        action: step.action, target: wanted, ...(input.detail && { detail: input.detail }) })
      if (revealed) {
        const next = observationData(revealed)
        const prior = observed.identity
        if (revealed.kind !== 'read' || next?.identity?.loadId !== prior.loadId || next?.identity?.documentId !== prior.documentId
          || next.identity.epoch !== prior.epoch || next.identity.revision !== prior.revision) {
          receipt = undefined
          check.steps.push({ index, tool, target: wanted, result: revealed.kind === 'error' ? revealed :
            { kind: 'error', code: 'observation-stale', message: '定位控件时预览已变化，尚未操作。' } })
          return finish()
        }
        current = revealed
        observed = next
        matching = actionMatches(visibleElements(observed), wanted, step.action)
      }
    }
    const targetAmbiguous = matching.length > 1 || matching.length === 1 && !!observed && incompleteFrameCoverage(observed)
    const handle = 'handle' in wanted ? wanted.handle : !targetAmbiguous ? matching[0]?.handle : undefined
    const identity = observed?.identity ?? currentIdentity()
    const before = identity ? { documentId: identity.documentId, epoch: identity.epoch,
      revision: identity.revision, locationId: identity.locationId, stateId: identity.stateId } : undefined
    const selected = 'handle' in wanted ? elements?.find(e => e.handle === wanted.handle) : matching.length === 1 ? matching[0] : undefined
    const target = selected ? { label: selected.label, role: selected.role || selected.tag,
      ...(selected.within && { within: selected.within }) } : 'label' in wanted ? wanted : undefined
    const viewport = observed?.observationScope?.viewport ?? observed?.viewport ?? observed?.coverage?.viewport
    const stepIdentity = { ...(before ? { before } : {}), ...(target ? { target } : {}), ...(viewport ? { viewport } : {}) }
    if (!handle) {
      receipt = undefined
      const candidates = matching.slice(0, 12).map(e => ({ handle: e.handle, role: e.role || e.tag, label: e.label,
        ...(e.within && { within: e.within }), rect: e.rect }))
      check.steps.push({ index, tool, ...stepIdentity, ...(targetAmbiguous && { candidates }),
        result: { kind: 'error', code: targetAmbiguous ? 'view-check-target-ambiguous' : 'view-check-target-missing',
        message: targetAmbiguous ? '当前观察无法唯一定位目标。可用候选的 within 区分同名控件，或在首步直接传已确认的 handle。' : '当前观察没有对应目标；本步动作未发出。' } })
      return finish()
    }
    const { target: _target, expect, ...action } = step
    const gesture = action.action === 'holdKey' || action.action === 'drag' ? action : undefined
    const result = await act(index, tool, { handle, ...(frames && index === steps.length - 1 ? { frames } : input.detail ? { detail: input.detail } : {}),
      ...(expect && { expect }), ...(gesture && { gesture }),
      ...(step.action === 'input' ? { value: step.value } : {}) })
    const outcome = observationData(result)
    receipt = outcome?.actionReceipt
    const facts: ViewCheckStepResult = { index, tool, result, ...stepIdentity, ...(gesture && { action: gesture.action }) }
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
    if (before && outcome.identity && (before.documentId !== outcome.identity.documentId ||
      before.epoch !== outcome.identity.epoch || before.revision !== outcome.identity.revision)) {
      facts.expectation = { status: 'unverified', reason: 'version-changed' }
      return finish()
    }
    const sameTarget = (e: ObservedElement) => sameControl?.(handle, e.handle) ?? e.handle === handle
    if (selected?.controlState) {
      const before = selected.controlState, after = visibleElements(outcome).find(sameTarget)?.controlState
      if (after && (before.checked !== after.checked || before.pressed !== after.pressed))
        facts.controlChange = { before, after }
    }
    const writtenControl = step.action === 'input' && step.expect && 'value' in step.expect && step.expect.value === step.value
      && selected?.value !== undefined && selected.value !== step.value ? sameTarget : undefined
    let checked = step.expect ? checkExpected(step.expect, outcome, observed, writtenControl,
      step.action === 'click' ? selected?.label : undefined)
      : step.action === 'input' && receipt.goal === 'achieved'
        ? implicitInputResult(step.value, visibleElements(outcome).find(sameTarget)) : undefined
    // Only a changed numeric readout on the clicked control can contradict a missing count.
    if (checked?.reason === 'label-not-observed' && step.action === 'click' && selected && interactive(selected)
      && step.expect && 'label' in step.expect && step.expect.value === undefined) {
      const after = visibleElements(outcome).find(sameTarget)
      const numeric = /^\d+(?:\.\d+)?$/u
      if (after && !after.editable && interactive(after) && (!step.expect.role || step.expect.role === (after.role || after.tag))
        && normalized(selected.label) !== normalized(after.label)
        && numeric.test(normalized(after.label)) && numeric.test(normalized(step.expect.label)))
        checked = { status: 'mismatch', actual: after.label }
    }
    if (step.expect && checked?.status === 'matched') {
      const beforeObservation = observed ?? ('locationId' in step.expect && before ? { identity: before } : undefined)
      if (!beforeObservation) checked = { ...checked, status: 'unverified', reason: 'missing-before' }
      else if ('locationId' in step.expect && checkExpected(step.expect, beforeObservation).status === 'matched')
        checked = { ...checked, status: 'unverified', reason: 'already-matched' }
    }
    if (checked) facts.expectation = checked
    if (checked?.reason === 'already-matched' && observed) facts.changes = capturedChanges(observed, outcome, step.expect)
    if (checked?.status === 'mismatch' || receipt.goal === 'mismatch') {
      check.status = 'failed'
      return finish()
    }
    if (checked?.status === 'unverified') return finish()
  }
  // The loop only completes when every action applied with a complete observation.
  return finish(true)
}
