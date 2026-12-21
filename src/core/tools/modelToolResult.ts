import type { DocumentOperationResult } from '../../shared/workbench/document'
import type { ExecutionToolRecord } from '../../shared/workbench/execution'
import type { ToolResult } from '../../shared/workbench/tools'
import type { ExportReceipt, SaveReceipt } from '../../shared/workbench/toolPorts'
import { agentFileMutationNames } from './AgentFileTools'
import { publicOperationReceipt as projectReceipt, publicWriteToolResult } from './publicWriteReceipt'
import { boundedModelValue, boundedToolResult, MODEL_DELIVERY_BYTES, modelJsonBytes, modelJsonFits } from './modelDeliveryBudget'
import { officeModelResult } from './officeModelResult'
import type { ContentApplyDiagnostic, ContentApplyRequest, ContentApplyResult, ContentApplySource, ContentObjectDraft } from '../contentApply/planning/types'
import type { ComponentDefinition, ComponentEdit, ComponentImplementation } from '../../shared/contracts/component-platform'
import type { ViewCheckReceipt } from './ViewActionTools'

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** Ordinary reads and stops carry the same owner view as retained historical job receipts. */
export function jobViewReceipt(name: string, data: unknown) {
  return ['job.status', 'job.wait', 'job.cancel'].includes(name)
    || ['file.read', 'compute.run', 'local.run'].includes(name) && record(data)
      && typeof data.jobId === 'string' && typeof data.terminal === 'boolean'
      && ['image', 'compute', 'delegation'].includes(String(data.kind)) && record(data.snapshot)
}

function artifactReceipt(name: string, data: Record<string, unknown>) {
  return name === 'artifact.save' || name === 'file.save' && typeof data.sourceId === 'string' && typeof data.sourceKind === 'string'
}
/** An image can finish generating without the original, separately authorized document edit succeeding. */
function imageApplication(name: string, data: Record<string, unknown>) {
  if (name === 'file.read' && data.detail !== 'diagnostic' && data.kind === 'image' && jobViewReceipt(name, data)
    && record(data.snapshot) && record(data.snapshot.generation) && data.snapshot.generation.job === data.jobId)
    return data.snapshot.application
  return ['image.generate', 'image.edit', 'image.status'].includes(name) ? data.application : undefined
}
const projectWriter = (name: string) => name === 'project.apply' || name === 'file.write' || name === 'file.patch'
const fileWriter = (name: string) => name === 'file.create' || name === 'file.write' || name === 'file.patch'
const delegatedJob = (name: string) =>
  ['delegate.start', 'delegate.acp', 'delegate.agent', 'delegate.resume', 'delegate.readonly', 'local.run'].includes(name)

/** Job receipts expose work and readable results; request accounting stays in the internal journal. */
export function projectModelJobSnapshot(value: unknown, options: { includeTaskContext?: boolean } = {}): unknown {
  if (!record(value)) return value
  const projected: Record<string, unknown> = {}
  for (const key of ['job', 'jobId', 'runId', 'requestDigest', 'status', 'terminal', 'stopped', 'executionKind', 'executionStarted', 'childRunId',
    'candidateComplete', 'resumedFrom', 'summary', 'reason', 'failure', 'error', 'exitCode', 'artifacts', 'resources', 'documentDelivery',
    'goal', 'target', 'targetContext', 'role', 'nextCursor', 'read', 'source', 'outputNames', 'outputDiagnostics',
    'locations', 'inputs', 'documentId', 'operation', 'retryAt', 'generation', 'save'] as const)
    if (Object.hasOwn(value, key) && (options.includeTaskContext !== false || key !== 'goal' && key !== 'targetContext'))
      projected[key] = value[key]
  if (record(value.application)) projected.application = operationReceipt(value.application.receipt)
    ? { ...value.application, receipt: projectReceipt(value.application.receipt) } : value.application
  return projected
}

/** Present the same actual search sources in built-in and external tool history. */
export function webSearchSources(name: string, result?: ToolResult): { title: string; url: string }[] | undefined {
  if (name !== 'web.search' || result?.kind !== 'read' || !record(result.data)
    || result.data.status !== 'results' || !Array.isArray(result.data.results)) return undefined
  return result.data.results.flatMap(value => record(value) && typeof value.title === 'string' && typeof value.url === 'string'
    ? [{ title: value.title, url: value.url }] : [])
}

function operationReceipt(value: unknown): value is DocumentOperationResult {
  return record(value) && (value.status === 'applied' || value.status === 'unchanged')
    && typeof value.documentId === 'string' && typeof value.operationId === 'string'
    && typeof value.beforeRevision === 'number' && typeof value.revision === 'number'
    && value.persistence === 'recoverable'
}

function contentApplyResult(value: unknown): value is ContentApplyResult & Record<string, unknown> {
  return record(value) && ['committed', 'unchanged', 'not_committed', 'unknown'].includes(String(value.commit))
    && ['usable', 'partial', 'unusable', 'unverified'].includes(String(value.usability))
    && value.delivery === 'not_requested' && Array.isArray(value.diagnostics) && Array.isArray(value.insertedIds)
    && record(value.input) && ['content', 'insert', 'style', 'redo', 'canonical',
      'surface.add', 'surface.move', 'surface.remove', 'surface.title'].includes(String(value.input.intent))
    && (value.input.intent === 'canonical' ? Array.isArray(value.input.edits)
      : String(value.input.intent).startsWith('surface.') ? true
        : record(value.input.target) && record(value.input.source) && (
          value.input.source.kind === 'html' ? typeof value.input.source.html === 'string'
            : value.input.source.kind === 'objects' ? Array.isArray(value.input.source.objects)
              : value.input.source.kind === 'data' ? Array.isArray(value.input.source.fields)
                : value.input.source.kind === 'style' && record(value.input.source.style)))
}

function projectImplementation(implementation: ComponentImplementation | null) {
  if (!implementation || implementation.kind === 'builtin') return implementation
  const { source: _source, ...metadata } = implementation
  return metadata
}

function projectDefinition(definition: ComponentDefinition) {
  const { dataSchema: _schema, implementation, ...metadata } = definition
  return { ...metadata, implementation: projectImplementation(implementation) }
}

function projectObject(object: ContentObjectDraft): unknown {
  return { definitionId: object.definitionId,
    ...(record(object.data) ? { dataFields: Object.keys(object.data) } : {}),
    ...(object.style ? { styleFields: Object.keys(object.style) } : {}),
    ...(object.frame ? { frameFields: Object.keys(object.frame) } : {}),
    ...(object.implementationOverride ? { implementationOverride: projectImplementation(object.implementationOverride) } : {}),
    ...(object.children ? { children: object.children.map(projectObject) } : {}) }
}

/** Summarize only the canonical edit contract, never recursively filter arbitrary authored JSON. */
function projectEdit(edit: ComponentEdit): Record<string, unknown> {
  const summary: Record<string, unknown> = { type: edit.type }
  for (const key of ['instanceId', 'surfaceId', 'definitionId', 'assetId', 'ownerId', 'path', 'container', 'index', 'rootIds'] as const) {
    if (key in edit) summary[key] = (edit as unknown as Record<string, unknown>)[key]
  }
  // Values stay in raw transactions; these field names explain what the operation changed.
  summary.fields = Object.keys(edit).filter(key => key !== 'type' && !(key in summary))
  if (edit.type === 'definition.set') summary.definition = projectDefinition(edit.definition)
  if (edit.type === 'implementation.set') summary.implementation = projectImplementation(edit.implementation)
  if (edit.type === 'component.files.set') summary.files = edit.files === null ? null : Object.keys(edit.files)
  if (edit.type === 'asset.add' || edit.type === 'asset.replace') {
    const { id, path, filename, mimeType, byteLength } = edit.asset
    summary.asset = { id, path, filename, mimeType, byteLength }
  }
  if (edit.type === 'surface.insert') summary.surface = { id: edit.surface.id, kind: edit.surface.kind }
  if (edit.type === 'instance.insert') summary.instances = edit.instances.map(instance => ({ id: instance.id,
    definitionId: instance.definitionId, ...(instance.implementationOverride
      ? { implementationOverride: projectImplementation(instance.implementationOverride) } : {}) }))
  return summary
}

function projectSource(source: ContentApplySource): Record<string, unknown> {
  switch (source.kind) {
    case 'html': return { kind: source.kind, ...(source.scope ? { scope: source.scope } : {}),
      ...(source.themeCss !== undefined ? { themeCssChanged: true } : {}),
      ...(source.siblingFiles ? { siblingFiles: source.siblingFiles instanceof Map
        ? [...source.siblingFiles.keys()] : Object.keys(source.siblingFiles) } : {}),
      ...(source.original ? { original: { filename: source.original.filename, mimeType: source.original.mimeType } } : {}) }
    case 'objects': return { kind: source.kind, objects: source.objects.map(projectObject),
      ...(source.definitions ? { definitions: source.definitions.map(projectDefinition) } : {}),
      ...(source.componentFiles ? { componentFiles: source.componentFiles.map(projectEdit) } : {}) }
    case 'data': return { kind: source.kind, fields: source.fields.map(({ path }) => ({ path })),
      ...(source.implementation !== undefined ? { implementation: projectImplementation(source.implementation) } : {}),
      ...(source.componentFiles ? { componentFiles: source.componentFiles.map(projectEdit) } : {}) }
    case 'style': return { kind: source.kind, fields: Object.keys(source.style) }
  }
}

function projectInput(input: ContentApplyRequest): unknown {
  if (input.intent === 'canonical') return { ...input, edits: input.edits.map(projectEdit) }
  if (!('source' in input)) return input
  const { source, projection, ...metadata } = input
  return { ...metadata, source: projectSource(source),
    ...(projection ? { projection: { entries: projection.entries } } : {}) }
}

/** Keep usable data addresses ahead of large diagnostics and Source metadata.
 * These are paths already published by the content receipt, not fresh reads or
 * inferred component types. A batch keeps the producer's operation/surface owner. */
function contentApplyFileNavigation(result: ToolResult): Record<string, unknown>[] {
  const navigation: Record<string, unknown>[] = []
  const visit = (value: unknown, owner: { operationIndex?: number; surfaceId?: string } = {}) => {
    if (!record(value) || !['committed', 'unchanged'].includes(String(value.commit)) || !Array.isArray(value.insertedIds)) return
    const scope = { ...owner,
      ...(typeof value.operationIndex === 'number' ? { operationIndex: value.operationIndex } : {}),
      ...(typeof value.surfaceId === 'string' ? { surfaceId: value.surfaceId } : {}) }
    const files = Array.isArray(value.files) ? value.files.flatMap(file => record(file) && file.type === 'data' && typeof file.path === 'string'
      ? [{ path: file.path, type: file.type, ...(typeof file.target === 'string' ? { target: file.target } : {}),
        ...(typeof file.writable === 'boolean' ? { writable: file.writable } : {}) }] : []) : []
    if (files.length) navigation.push({ ...scope,
      ...(typeof value.path === 'string' ? { path: value.path } : {}),
      ...(typeof value.currentPath === 'string' ? { currentPath: value.currentPath } : {}), commit: value.commit, files })
    if (Array.isArray(value.operations)) value.operations.forEach((operation, operationIndex) => {
      if (record(operation) && operation.kind === 'read') visit(operation.data, { ...scope, operationIndex })
    })
    if (Array.isArray(value.contents)) value.contents.forEach(content => visit(content, scope))
  }
  if (result.kind === 'read') visit(result.data)
  return navigation
}

/** A batch owns one last usable observation. Retain intermediate action facts
 * separately so a long path does not repeat every frame and its controls. */
export function viewCheckModelResult(result: ToolResult, includeIssues = false): ToolResult {
  if (result.kind === 'read' && record(result.data) && record(result.data.check)) {
    const { fullObservation: _full, check: original, ...data } = result.data
    const check = original as unknown as ViewCheckReceipt
    if (Array.isArray(check.steps) && check.steps.every(step => step?.result)) {
      const { initial, steps, ...facts } = check
      // There is no intermediate frame when the initial observation failed.
      if (includeIssues && !steps.length) return result
      const problems = (frame: ToolResult | undefined, index: number) => {
        if (!includeIssues || index === check.observationStep || frame?.kind !== 'read' || !record(frame.data)) return
        const { errors, diagnostics, quickFacts, observationIssues } = frame.data
        const issues: Record<string, unknown> = {}
        if (record(quickFacts) && Array.isArray(quickFacts.issues) && quickFacts.issues.length) issues.quickFacts = quickFacts
        if (Array.isArray(observationIssues) && observationIssues.length) issues.observationIssues = observationIssues
        if (Array.isArray(errors) && errors.length) issues.errors = errors
        const extra = Array.isArray(diagnostics) && diagnostics.filter(text => !Array.isArray(data.diagnostics) || !data.diagnostics.includes(text))
        if (extra && extra.length) issues.diagnostics = extra
        if (Object.keys(issues).length) return issues
      }
      const initialIssues = problems(initial, -1)
      return { ...result, data: { ...data, check: {
        ...facts,
        ...(initialIssues && { initial: initialIssues }),
        ...(initial?.kind === 'error' ? { initial: { code: initial.code, message: initial.message } } : {}),
        steps: steps.map(({ result, ...step }) => ({
          ...step,
          ...problems(result, step.index),
          ...(result.kind === 'error' ? { code: result.code, message: result.message } : {}),
          ...((result.kind === 'read' || result.kind === 'error') && record(result.data) ? {
            ...(result.data.actionReceipt ? { actionReceipt: result.data.actionReceipt } : {}),
            ...(record(result.data.image) ? { imageResourceId: result.data.image.resourceId } : {}),
          } : {}),
        })),
      } } }
    }
  }
  return result
}

export interface ObservationProjection {
  detail?: unknown
  read?: { tool: string; input: Record<string, unknown> }
  previous?: ToolResult
}

export const observationBytes = { initial: 6144, action: 3072 }

/** Send the current frame once. The caller owns the unmodified receipt and its image bytes. */
export function projectObservationResult(name: string, result: ToolResult, { detail, previous, read }: ObservationProjection): ToolResult | undefined {
  if (!read || !/^(?:html|view)\.(?:observe|check|click|input|navigate)$/.test(name)
    || detail === 'high' || detail === 'low' || detail === 'full'
    || result.kind !== 'read' || !record(result.data) || 'modelDelivery' in result) return
  const raw = result.data
  if (record(raw.elementsPage) && raw.elementsPage.detail === 'full') return
  const projected = name === 'view.check' ? viewCheckModelResult(result, true) : result
  if (projected.kind !== 'read' || !record(projected.data)) return
  const { images: _transport, ...page } = projected
  const { fullObservation: _full, ...data } = projected.data
  if (record(data.check) && Array.isArray(data.check.steps) && data.check.steps.length > 1) {
    const { steps, ...check } = data.check
    const problems = steps.filter((step, index) => index === steps.length - 1 || step.code || step.errors
      || step.observationIssues || step.quickFacts || step.diagnostics || step.expectation && step.expectation.status !== 'matched')
    data.check = { ...check, stepCount: steps.length, steps: problems }
  }
  const sourceId = typeof read.input.sourceId === 'string' ? read.input.sourceId : undefined
  const nodes = record(raw.fullObservation) && Array.isArray(raw.fullObservation.elements)
    ? ['data', 'fullObservation', 'elements'] : Array.isArray(raw.elements) ? ['data', 'elements'] : undefined
  const field = read.tool === 'operation.read' ? 'path=' : 'keys='
  const nodeRead = !nodes ? '' : (sourceId ? '全部控件可在 sourceId 后加 #/' + nodes.join('/') + '。'
    : '全部控件用 ' + field + JSON.stringify(nodes) + '。') + (raw.elementsPage ? '按名称查当前页用 view.observe 的 query。' : '')
  const fullObservationSource = { ...(sourceId && { sourceId }), read,
    notice: '可按此来源读完整状态。' + nodeRead + (data.originalImage && !sourceId ? '裁剪前原图用 ' + field + '["data","originalImage"]。'
      : data.image ? sourceId ? 'imageIndexes 取原图。' : '原图用 ' + field + '["images",0]。'
      : data.detail === 'state' ? '本次未截图。' : '') }
  const action = !!data.actionReceipt || !!data.check
  const budget = action ? observationBytes.action : observationBytes.initial
  const complete = { ...page, data: { ...data, fullObservationSource } }
  if (modelJsonFits(complete, budget)) return complete
  const prior = previous?.kind === 'read' && record(previous.data) ? previous.data : undefined
  return compactObservation(page, data, prior, raw.fullObservation, fullObservationSource, budget)
}

type ObservationData = Record<string, unknown>
type ObservationRead = Extract<ToolResult, { kind: 'read' }>

// Only compare frames whose control handles share an actual preview load.
// Missing evidence, a new document or an explicit page always gets a fresh window.
function observationBasis(now: ObservationData, previous?: ObservationData) {
  if (!previous || !record(now.identity) || !record(previous.identity) || !now.identity.loadId
    || !now.identity.documentId || now.source !== previous.source || now.currentUrl !== previous.currentUrl
    || now.pageIndex !== previous.pageIndex || typeof now.generation !== 'number' || typeof previous.generation !== 'number'
    || now.generation <= previous.generation || JSON.stringify(now.viewport) !== JSON.stringify(previous.viewport)
    || record(now.elementsPage) && (now.elementsPage.query || now.elementsPage.offset)) return
  for (const key of ['documentId', 'epoch', 'revision', 'bindingVersion', 'runId', 'leaseId', 'loadId', 'url'])
    if (now.identity[key] !== previous.identity[key]) return
  return record(previous.fullObservation) ? previous.fullObservation : previous
}

function compactObservation(page: ObservationRead, data: ObservationData, previous: ObservationData | undefined,
  snapshot: unknown, fullObservationSource: object, budget: number): ToolResult {
  const { elements, structure, observationScope, renderedContent, runtimeDiagnostics, navigation,
    currentUrl, identity, check, actionReceipt, image, ...facts } = data
  const basis = actionReceipt && observationBasis(data, previous)
  // Page boundaries may move after a click. Compare snapshots, never the first
  // page against all previous controls (which would invalidate unseen handles).
  const current = basis && record(snapshot) && Array.isArray(snapshot.elements) ? snapshot.elements : elements
  const all = Array.isArray(current) ? current.filter(record) : []
  const before = record(basis) && Array.isArray(basis.elements) ? basis.elements.filter(record) : undefined
  const old = new Set(before?.map(element => JSON.stringify(element)))
  const controls = before ? all.filter(element => !old.has(JSON.stringify(element))) : all
  const lines = Array.isArray(structure) ? structure : []
  const previousLines = record(basis) && Array.isArray(basis.structure) ? new Set(basis.structure) : undefined
  const text = previousLines ? lines.filter(line => !previousLines.has(line)) : lines
  const currentHandles = new Set(all.map(item => item.handle))
  const removed = before?.filter(item => !currentHandles.has(item.handle)).map(item => item.handle)
  const currentLines = new Set(lines)
  const removedText = previousLines ? Array.from(previousLines).filter(line => !currentLines.has(line)) : []
  const frames = record(observationScope) && Array.isArray(observationScope.frames) ? observationScope.frames : []
  const issues = frames.filter(frame => frame.status !== 'observed' || frame.truncatedElements)
  const selected: ObservationData[] = [], excerpts: string[] = []
  const total = record(data.elementsPage) && typeof data.elementsPage.total === 'number' ? data.elementsPage.total : all.length
  const compact = { ...page, data: { fullObservationSource, actionReceipt, check, identity, image,
    ...facts, ...(record(identity) && currentUrl !== identity.url && { currentUrl }),
    ...(issues.length && { incompleteFrames: issues }), ...(Array.isArray(runtimeDiagnostics) && runtimeDiagnostics.length && { runtimeDiagnostics }),
    ...(navigation ? { navigation } : {}), structure: excerpts, elements: selected,
    window: { total, ...(before && { since: previous!.generation, changed: controls.length,
      removed: removed?.length, invalidated: removed?.slice(0, 8) }), partial: true } } }
  // Only the final step can share the top-level hit. Keep all distinct outcomes.
  if (record(check) && Array.isArray(check.steps) && record(actionReceipt) && actionReceipt.operationId) {
    const last = check.steps.at(-1)
    if (last?.actionReceipt?.operationId === actionReceipt.operationId) {
      const { actionReceipt: _same, ...step } = last
      compact.data.check = { ...check, steps: [...check.steps.slice(0, -1), step] }
    }
  }
  let remaining = budget - modelJsonBytes(compact)
  if (remaining < 0) {
    // A huge diagnostic must not replace an unknown action or a failed
    // step with a null nested preview. Reserve their identities first.
    const { fullObservationSource: source, actionReceipt: hit, check: batch, identity: target, ...rest } = compact.data
    const outcome = record(batch) && Array.isArray(batch.steps) ? {
      status: batch.status, observationStep: batch.observationStep, stepCount: batch.stepCount,
      steps: batch.steps.map(({ index, tool, code, expectation, diagnostics, errors, observationIssues, quickFacts }) => ({
        index, tool, code, ...(expectation && { expectation: { status: expectation.status } }),
        ...((diagnostics || errors || observationIssues || quickFacts) && { issues: true }),
      })),
    } : batch
    const essential = { actionReceipt: hit, check: outcome, identity: target }
    const envelope = { ...page, data: { fullObservationSource: source, partial: true, ...essential } }
    const capacity = budget - modelJsonBytes(envelope) - 8
    if (capacity < 0) return { ...page, data: { fullObservationSource: source, partial: true,
      actionReceipt: hit, check: outcome } }
    const preview = capacity >= 1024 && boundedModelValue(rest, { maxBytes: capacity, prioritizeScalars: true }).value
    return record(preview) ? { ...envelope, data: { ...envelope.data, ...preview } } : envelope
  }
  if (removedText.length && modelJsonFits({ removedText }, Math.floor(remaining / 4))) {
    Object.assign(compact.data.window, { removedText })
    remaining = budget - modelJsonBytes(compact)
  }
  let textBudget = controls.length ? Math.floor(remaining / 3) : remaining
  for (const line of text) {
    if (typeof line !== 'string') continue
    const size = modelJsonBytes(line) + 1
    if (size > textBudget) continue
    excerpts.push(line)
    remaining -= size
    textBudget -= size
  }
  // Reserve room for distinct controls before repeated labels and passive text.
  // Sorting the candidates for admission never changes their reading order.
  const seen = new Set<string>()
  // A query returned only matching rows. Other handles from that raw capture
  // have not reached the caller, even if their content is now unchanged.
  const afterQuery = before && record(previous?.elementsPage) && (previous.elementsPage.query || previous.elementsPage.offset)
  const changed = new Set(controls)
  const choices = (afterQuery ? all : controls).map((control, index) => {
    const { rect: _rect, ...item } = control
    const text = typeof item.text === 'string' ? item.text.trim() : ''
    const interactive = /^(button|a|input|select|textarea|summary|label)$/.test(String(item.tag))
      || /^(button|link|checkbox|radio|switch|menuitem|tab|slider|option|gridcell|treeitem)$/.test(String(item.role))
    const key = JSON.stringify([item.tag, item.role, text || (item.editable ? item.label : '')])
    const priority = !changed.has(control) ? 6 : 0
    const rank = item.editable ? 0 : !interactive ? 5 : (text ? 1 : 2) + (seen.has(key) ? 2 : 0)
    seen.add(key)
    if (item.label === item.text) delete item.text
    if (!item.editable) delete item.editable
    if (!item.role) delete item.role
    return { item, index, priority: priority + rank }
  })
  const kept = new Map<number, ObservationData>()
  for (const { item, index } of choices.sort((a, b) => a.priority - b.priority)) {
    const size = modelJsonBytes(item) + 1
    if (size > remaining) continue
    kept.set(index, item)
    remaining -= size
  }
  for (const index of [...kept.keys()].sort((a, b) => a - b)) selected.push(kept.get(index)!)
  return compact
}

/** Model replies describe committed paths; normalized document values stay in the host receipt. */
function legacyModelToolResult(toolName: string, result: ToolResult): ToolResult {
  result = publicWriteToolResult(toolName, result)
  // Pixel references are host-only transport input, not authored text or model capabilities.
  if (result.kind === 'read' && result.images) {
    const { images: _images, ...textResult } = result
    result = textResult
  }
  if (result.kind === 'document-operation') return { ...result, result: projectReceipt(result.result) }
  if (toolName === 'view.check') return viewCheckModelResult(result)
  if (/^(?:html|view)\.(?:observe|navigate|click|input)$/.test(toolName) && result.kind === 'read'
    && record(result.data) && Object.hasOwn(result.data, 'fullObservation')) {
    const { fullObservation: _full, ...data } = result.data
    return { ...result, data }
  }
  if (result.kind === 'read' && record(result.data)) {
    if (fileWriter(toolName) && operationReceipt(result.data.documentResult))
      return { ...result, data: { ...result.data, documentResult: projectReceipt(result.data.documentResult) } }
    if ((toolName === 'job.status' || toolName === 'file.read') && jobViewReceipt(toolName, result.data)
      && result.data.detail === 'diagnostic') return result
    if (jobViewReceipt(toolName, result.data) && record(result.data.snapshot))
      return { ...result, data: { kind: result.data.kind, jobId: result.data.jobId, status: result.data.status,
        terminal: result.data.terminal, snapshot: projectModelJobSnapshot(result.data.snapshot),
        ...(result.data.output ? { output: result.data.output } : {}) } }
    if (toolName === 'delegate.agent' && result.data.status === 'accepted' && typeof result.data.submissionId === 'string') return result
    if (delegatedJob(toolName))
      return { ...result, data: projectModelJobSnapshot(result.data) }
  }
  if (projectWriter(toolName) && result.kind === 'read' && record(result.data) && Array.isArray(result.data.operations)) {
    return { ...result, data: { ...result.data,
      operations: result.data.operations.map(operation => {
        const item = modelToolResult(toolName, operation as ToolResult)
        if (item.kind !== 'read' || !record(item.data)) return item
        // All committed items share the top-level receipt; do not repeat its full change list per file.
        const { receipt, fileNavigation: _navigation, ...data } = item.data
        // Keep settlement identity on each item when removing the shared change
        // list, including old retained receipts without an explicit operationId.
        return { ...item, data: { ...data, ...(typeof data.operationId !== 'string' && record(receipt)
          && typeof receipt.operationId === 'string' ? { operationId: receipt.operationId } : {}) } }
      }),
      ...(operationReceipt(result.data.receipt) ? { receipt: projectReceipt(result.data.receipt) } : {}) } }
  }
  // Project writers wrap host receipts in read.data. Explicit reads are authored content.
  if (projectWriter(toolName) && result.kind === 'read' && contentApplyResult(result.data)) {
    return { ...result, data: { ...result.data, input: projectInput(result.data.input),
      ...(operationReceipt(result.data.receipt) ? { receipt: projectReceipt(result.data.receipt) } : {}) } }
  }
  if ((toolName === 'image.generate' || toolName === 'image.edit' || toolName === 'image.status') && result.kind === 'read'
    && record(result.data) && record(result.data.application) && operationReceipt(result.data.application.receipt))
    return { ...result, data: { ...result.data, application: { ...result.data.application, receipt: projectReceipt(result.data.application.receipt) } } }
  return result
}

export function isDynamicResourceNotice(item: { level: string; code: string }) {
  return item.level === 'warning' && (item.code === 'unsupported-dynamic-url-sink' || item.code === 'dynamic-html-preserved')
}

/** Several dynamic resource sinks often produce the same static-analysis
 * limitation. Collapse only unlocated notices in the model copy. Keep source
 * addresses, actionable diagnostics and the original journal intact. */
function compactResourceNotices(diagnostics: ContentApplyDiagnostic[]) {
  const counts = new Map<string, number>()
  const plain = (item: ContentApplyDiagnostic) => item && isDynamicResourceNotice(item)
    && Object.keys(item).every(key => ['level', 'code', 'message'].includes(key))
  for (const item of diagnostics) if (plain(item)) counts.set(item.code, (counts.get(item.code) ?? 0) + 1)
  if (![...counts.values()].some(count => count > 1)) return diagnostics
  return diagnostics.flatMap(item => {
    if (!plain(item)) return [item]
    const count = counts.get(item.code)
    if (!count) return []
    counts.delete(item.code)
    if (count === 1) return [item]
    const what = item.code === 'dynamic-html-preserved' ? '动态生成的 HTML' : '动态资源引用'
    return [{ ...item, count, message: what + '已保留，静态分析无法确认全部资源，运行情况另验。' }]
  })
}

/** File search returns source-ordered hits. Share only coordinates from the
 * same revision and view. The individual raw patch ranges stay on each hit. */
function grepOverview(data: Record<string, unknown>) {
  const { matches } = data
  if (!Array.isArray(matches) || matches.length < 2 || !record(matches[0])) return
  const { version, view, offsetUnit } = matches[0]
  if (!matches.every(hit => record(hit) && hit.path === data.path && hit.version === version && hit.view === view
    && hit.offsetUnit === offsetUnit && typeof hit.excerptOffset === 'number' && typeof hit.excerpt === 'string')) return
  const excerpts: { offset: number; text: string }[] = []
  const locations = matches.map(({ path, version, view, offsetUnit, excerptOffset, excerpt, ...location }) => {
    const last = excerpts.at(-1)
    const overlap = last ? last.offset + last.text.length - excerptOffset : -1
    if (last && overlap >= 0) last.text += excerpt.slice(overlap)
    else excerpts.push({ offset: excerptOffset, text: excerpt })
    return location
  })
  return { ...data, version, view, offsetUnit, matches: locations, excerpts }
}

/** Compact only the copy for an agent. Keep the transaction, exact notices
 * and public MCP contract intact for other consumers. */
export function agentFileReceipt(name: string, result: ToolResult, input?: unknown): ToolResult {
  if (result.kind !== 'read' || !record(result.data)) return result
  if (name === 'file.write' && record(input) && input.mode === 'create' && typeof input.content === 'string') {
    const field = record(result.data.text) ? 'text' : 'markdown'
    const preview = result.data[field]
    if (record(preview) && typeof preview.content === 'string' && preview.content.length
      && (preview.truncated === true ? input.content.startsWith(preview.content) : input.content === preview.content)) {
      const { content, ...metadata } = preview
      return { ...result, data: { ...result.data, [field]: { ...metadata, inputPrefixChars: content.length } } }
    }
  }
  if (name === 'file.grep' && !('modelDelivery' in result)) {
    const data = grepOverview(result.data)
    const compact = data && { ...result, data }
    // Omission pointers must always refer to the original tool record.
    return compact && modelJsonFits(compact, MODEL_DELIVERY_BYTES) ? compact : result
  }
  if (name === 'file.patch') {
    const { documentResult, ...facts } = result.data as Record<string, unknown> & { documentResult?: DocumentOperationResult }
    // Only terminal, unambiguous successes. An operation in doubt still
    // needs its full identity. The next edit needs just the resulting version.
    if (facts.beforeVersion && facts.afterVersion && (documentResult?.status === 'applied'
      && !documentResult.appliedChanges && facts.status === documentResult.status && facts.operationId === documentResult.operationId
      || !documentResult && facts.status === 'written' && facts.saved === true)) {
      const { operationId: _operation, beforeVersion: _base, ...current } = facts
      return { ...result, data: current }
    }
  }
  if (name !== 'file.save' || result.data.status !== 'saved') return result
  const warnings = result.data.warnings
  if (!Array.isArray(warnings) || !warnings.every(item => typeof item === 'string')) return result
  const counts = new Map<string, number>()
  for (const text of warnings) counts.set(text, (counts.get(text) ?? 0) + 1)
  if (counts.size === warnings.length) return result
  const summary = { warnings: [...counts.keys()], warningCounts: [...counts.values()] }
  if (modelJsonBytes(summary) >= modelJsonBytes(warnings)) return result
  return { ...result, data: { ...result.data, ...summary } }
}

/** Legacy journal projection and all current public consumers share one delivery ceiling. */
export function modelToolResult(toolName: string, result: ToolResult, origin?: Parameters<typeof boundedToolResult>[2]): ToolResult {
  let value = legacyModelToolResult(toolName, result)
  let data = value.kind === 'read' && record(value.data) ? value.data : undefined
  if (projectWriter(toolName) && data && 'commit' in data) {
    const apply = contentApplyFact(toolName, value)
    if (apply && (apply.commit === 'committed' || apply.commit === 'unchanged')) {
      const diagnostics = compactResourceNotices(apply.diagnostics)
      if (diagnostics !== apply.diagnostics) {
        data = { ...data, diagnostics }
        value = { ...value, data } as ToolResult
      }
    }
    // Build from the original operations before their individual bounds can
    // erase later files. Preserve this same index on subsequent projections.
    const navigation = Array.isArray(data.fileNavigation) ? data.fileNavigation : contentApplyFileNavigation(result)
    const pageDiagnostics = Array.isArray(data.pageDiagnostics) ? data.pageDiagnostics : []
    if (navigation.length || pageDiagnostics.length) {
      const { fileNavigation: _previous, ...rest } = data
      // Whole-page addresses let the author continue a newly created deck, even
      // when individual object directories and change records need pagination.
      data = { ...(data.playbackChecks ? { playbackChecks: data.playbackChecks } : {}), ...(pageDiagnostics.length ? { pageDiagnostics } : {}),
        ...(Array.isArray(rest.contents) && Array.isArray(rest.targets) ? { targets: rest.targets } : {}),
        ...(navigation.length ? { fileNavigation: navigation } : {}), ...rest }
      value = { ...value, data } as ToolResult
    }
  }
  const source = origin ?? ((toolName === 'project.read' || toolName === 'project.apply' || projectWriter(toolName) && data?.commit)
    && typeof data?.path === 'string' ? { tool: 'file.read', input: { source: 'project', path: data.path } } : undefined)
  if (toolName === 'office.inspect' || toolName === 'office.create' || toolName === 'office.edit')
    return officeModelResult(toolName, value, source)
  return boundedToolResult(toolName, value, source)
}

/** Business receipt facts shared by every consumer; ordinary read data is not a write receipt. */
const revision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
type SuccessfulReceipt = Extract<DocumentOperationResult, { status: 'applied' | 'unchanged' }>

/** Read only the named write tool's host envelope; authored reads are never execution facts. */
export function contentApplyFact(name: string, result?: ToolResult): Omit<ContentApplyResult, 'input'> | null {
  if (!projectWriter(name) || result?.kind !== 'read' || !record(result.data)) return null
  const data = result.data
  return ['committed', 'unchanged', 'not_committed', 'unknown'].includes(String(data.commit))
    && ['usable', 'partial', 'unusable', 'unverified'].includes(String(data.usability))
    && data.delivery === 'not_requested' && Array.isArray(data.diagnostics) && Array.isArray(data.insertedIds)
    ? data as unknown as Omit<ContentApplyResult, 'input'> : null
}

export function operationFact(name: string, result?: ToolResult): DocumentOperationResult | null {
  if (result?.kind === 'document-operation') return result.result
  if (fileWriter(name) && result?.kind === 'read' && record(result.data)
    && operationReceipt(result.data.documentResult)) return result.data.documentResult
  if (name === 'course.createFromHtml' && result?.kind === 'read' && record(result.data)
    && record(result.data.import) && result.data.import.kind === 'document-operation'
    && operationReceipt(result.data.import.result)) return result.data.import.result
  if (result?.kind === 'read' && record(result.data)) {
    const application = imageApplication(name, result.data)
    if (record(application) && operationReceipt(application.receipt)) return application.receipt
  }
  return contentApplyFact(name, result)?.receipt ?? null
}
export function committedFact(name: string, result?: ToolResult): SuccessfulReceipt | null {
  const apply = contentApplyFact(name, result), receipt = operationFact(name, result)
  if (apply && apply.commit !== 'committed' && apply.commit !== 'unchanged') return null
  return receipt && (receipt.status === 'applied' || receipt.status === 'unchanged')
    && typeof receipt.documentId === 'string' && typeof receipt.operationId === 'string'
    && revision(receipt.beforeRevision) && revision(receipt.revision) && receipt.persistence === 'recoverable' ? receipt : null
}
/** An equivalent content result can be known without a receipt, but supplies no invented revision. */
export function knownApplication(name: string, result?: ToolResult): boolean {
  const apply = contentApplyFact(name, result)
  return !!committedFact(name, result) || apply?.commit === 'committed' || apply?.commit === 'unchanged'
}
export function applicationEventFacts(name: string, result?: ToolResult) {
  const receipt = operationFact(name, result), apply = contentApplyFact(name, result)
  if (receipt) return { applicationStatus: receipt.status, operationId: receipt.operationId, documentId: receipt.documentId,
    ...('revision' in receipt ? { revision: receipt.revision } : { error: receipt.message }) }
  if (result?.kind === 'error' && result.code === 'target-conflict' && (name === 'text.replace' || projectWriter(name)))
    return { applicationStatus: 'conflict' as const }
  if (apply?.commit === 'unchanged') return { applicationStatus: 'unchanged' as const }
  return {}
}

export function saveFact(name: string, result?: ToolResult): SaveReceipt | null {
  if (!['file.save', 'project.save', 'task.delivery'].includes(name) || result?.kind !== 'read' || !record(result.data)) return null
  const data = result.data
  return data.status === 'saved' && typeof data.documentId === 'string' && revision(data.savedRevision)
    && revision(data.currentRevision) && typeof data.dirty === 'boolean'
    && (name === 'file.save' || typeof data.path === 'string' && typeof data.epoch === 'string')
    ? data as unknown as SaveReceipt : null
}
export const currentSave = (fact: SaveReceipt | null): boolean => !!fact && !fact.dirty && fact.savedRevision === fact.currentRevision

type SaveTool = Pick<ExecutionToolRecord, 'origin' | 'hostExpectedDocument' | 'call' | 'result'>

/** Only the host's explicit Save As can complete a selected version while
 * leaving a newer draft dirty. An ordinary save still promises current content. */
export function savedSelection(tool: SaveTool) {
  const expected = tool.hostExpectedDocument
  if (!expected || tool.origin !== 'host' || tool.call.name !== 'file.save' || !record(tool.call.input) || !tool.call.input.destination) return
  const saved = saveFact(tool.call.name, tool.result)
  if (saved?.path && saved.documentId === expected.documentId && saved.epoch === expected.epoch
    && saved.savedRevision === expected.revision) return saved
}

/** A file action refers only to a user delivery acknowledged by its writer. */
export function savedFilePath(tool: SaveTool): string | undefined {
  const { call: { name }, result } = tool
  if (result?.kind !== 'read' || !record(result.data)) return
  const data = result.data
  if (typeof data.path !== 'string' || !data.path || data.purpose === 'assembly') return
  if (artifactReceipt(name, data)) return data.status === 'written' ? data.path : undefined
  if (name === 'file.write') return data.saved === true ? data.path : undefined
  return currentSave(saveFact(name, result)) || savedSelection(tool) ? data.path : undefined
}

export function exportFact(name: string, result?: ToolResult): ExportReceipt | null {
  if (!['document.export', 'task.delivery'].includes(name) || result?.kind !== 'read' || !record(result.data)) return null
  const data = result.data
  return (data.status === 'written' || data.status === 'generated') && typeof data.documentId === 'string'
    && typeof data.epoch === 'string' && typeof data.format === 'string' && revision(data.exportedRevision)
    && revision(data.currentRevision) && (data.files === undefined || Array.isArray(data.files)) ? data as unknown as ExportReceipt : null
}
export const currentExport = (fact: ExportReceipt | null): boolean => !!fact && fact.status === 'written'
  && fact.exportedRevision === fact.currentRevision

/** Lookup proves the transaction, never runtime usability. Preserve the original apply diagnostics/source. */
export function reconciledToolResult(name: string, previous: ToolResult | undefined, receipt: ToolResult): ToolResult {
  const apply = contentApplyFact(name, previous)
  if (!apply || previous?.kind !== 'read' || receipt.kind !== 'document-operation') return receipt
  const data = record(previous.data) ? previous.data : {}
  return { ...previous, data: { ...apply, ...(Array.isArray(data.operations) ? { operations: data.operations.map(operation => {
    const item = operation as ToolResult
    return contentApplyFact(name, item)?.commit === 'unknown' ? reconciledToolResult(name, item, receipt) : item
  }) } : {}), receipt: receipt.result,
    commit: receipt.result.status === 'applied' ? 'committed' : receipt.result.status === 'unchanged' ? 'unchanged' : 'not_committed' } }
}

export interface ServiceToolOutcome { status: 'failed' | 'unknown' | 'pending' | 'stopped' | 'saved' | 'generated' | 'written' | 'draft-applied' | 'applied-with-diagnostics'; message: string }
const fileMutations = new Set<string>(agentFileMutationNames)

function imageApplicationFailure(application: unknown): ServiceToolOutcome | null {
  if (!record(application) || ['applied', 'unchanged', 'pending'].includes(String(application.status))) return null
  return { status: application.status === 'unknown' ? 'unknown' : 'failed',
    message: typeof application.reason === 'string' ? application.reason
      : record(application.receipt) && typeof application.receipt.message === 'string' ? application.receipt.message : '图片已生成，正式应用未完成；候选保留' }
}
/** Only tools whose read receipt is itself a service job use its status for task settlement. */
export const serviceToolOutcome = (name: string, result?: ToolResult): ServiceToolOutcome | null => {
  // This host-only Workflow node starts the existing native delegation Job.
  if (name === 'workflow.interaction-review') name = 'delegate.agent'
  if (name === 'html.import' && result?.kind === 'error' && result.code === 'html-import-cancelled')
    return { status: 'stopped', message: result.message }
  if (result?.kind !== 'read' || !result.data || typeof result.data !== 'object') return null
  const data = result.data as Record<string, unknown>
  if (name === 'view.check' && record(data.actionReceipt) && data.actionReceipt.application === 'unknown')
    return { status: 'unknown', message: '原预览动作结果未知。请观察当前状态并保留原回执，避免重发动作。' }
  // An explicit diagnostic read reports an existing job; it neither starts nor
  // settles that underlying operation and is not a new failed execution attempt.
  if (jobViewReceipt(name, data)) {
    if (data.detail === 'diagnostic') return null
    const snapshot = record(data.snapshot) ? data.snapshot : data
    const status = data.status ?? snapshot.status
    const failure = record(snapshot.failure) ? snapshot.failure : null
    const reason = typeof snapshot.reason === 'string' ? snapshot.reason
      : typeof failure?.message === 'string' ? failure.message : undefined
    if (status === 'unknown' || failure?.outcome === 'unknown') return { status: 'unknown',
      message: reason ?? '原作业结果未知；请查询原作业和日志，不要重新提交可能已执行的操作' }
    if (['preparing', 'running', 'queued'].includes(String(status))) return { status: 'pending',
      message: '原作业仍在执行；请等待同一作业并按需读取结果' }
    if (['cancelled', 'stopped', 'unapplied'].includes(String(status)) || snapshot.stopped === true)
      return { status: 'stopped', message: reason ?? '原作业已停止；保留原回执和候选，按需明确续接' }
    if (['failed', 'unconfigured', 'not-configured', 'rejected'].includes(String(status)))
      return { status: 'failed', message: reason ?? '原作业未完成；请读取原日志，修复后明确续接' }
    return imageApplicationFailure(imageApplication(name, data))
  }
  if (['asset.save', 'asset.import', 'asset.delete'].includes(name)) {
    if (['saved', 'imported', 'deleted'].includes(String(data.status))) return { status: 'saved', message: '资产库修改已完成' }
    if (['rejected', 'failed', 'stopped'].includes(String(data.status))) return { status: 'failed', message: typeof data.reason === 'string' ? data.reason : '资产库修改未完成' }
    if (data.status === 'unknown') return { status: 'unknown', message: '资产库修改结果未知，请查询原操作' }
  }
  const apply = contentApplyFact(name, result)
  if (apply) {
    const error = apply.diagnostics.find(item => item.level === 'error'), diagnostic = error?.message
    if (apply.commit === 'unknown') return { status: 'unknown', message: diagnostic ?? '内容提交结果未知；请查询原操作回执，不要重放' }
    if (apply.commit === 'not_committed') return { status: 'failed', message: diagnostic ?? '内容修改未提交' }
    // A committed local warning is an application fact, not a failed transaction.
    if (apply.usability === 'unusable' || apply.usability === 'partial' && error)
      return { status: 'applied-with-diagnostics', message: diagnostic ?? (apply.usability === 'unusable' ? '内容已提交，但当前不能使用' : '内容已提交，仍有局部问题待修复') }
  }
  if (name === 'course.createFromHtml') {
    if (data.status === 'saved' && data.saved === true) return { status: 'saved', message: 'HTML 课件已创建并保存' }
    if (data.status === 'imported') return { status: 'failed', message: typeof data.saveError === 'string' ? data.saveError : 'HTML 已导入，保存尚未成功' }
  }
  if (name === 'course.importPptx' && data.status === 'saved' && record(data.operation) && data.operation.status === 'success')
    return { status: 'saved', message: 'PPTX 已导入并保存为新课件' }
  if ((name === 'office.create' || name === 'office.edit' || name === 'office.acceptCandidate' || name === 'office.save') && data.status === 'saved' && data.saved === true)
    return { status: 'saved', message: 'Office 文件已保存' }
  if ((name === 'office.edit' || name === 'office.deepEdit' || name === 'office.acceptCandidate') && data.status === 'draft' && data.applied === true)
    return { status: 'draft-applied', message: '已应用到 Office 编辑稿，原件尚未保存' }
  if (fileMutations.has(name) && data.operation && typeof data.operation === 'object') {
    const operation = data.operation as { status?: unknown; items?: { error?: { message?: string } }[] }
    if (operation.status === 'failed' || operation.status === 'cancelled' || operation.status === 'partial')
      return { status: 'failed', message: operation.items?.find(item => item.error?.message)?.error?.message ?? '文件整理未完整成功' }
  }
  if (fileMutations.has(name) && data.documentResult && typeof data.documentResult === 'object') {
    const document = data.documentResult as { status?: unknown; message?: unknown; operationId?: unknown }
    if (document.status !== 'applied' && document.status !== 'unchanged')
      return { status: 'failed', message: typeof document.message === 'string' ? document.message : '文件文档事务未提交' }
    // AgentFileText edits an open document through its transaction owner, without writing the file.
    if (data.saved === false && data.dirty === true && data.status === document.status &&
      typeof data.operationId === 'string' && document.operationId === data.operationId)
      return { status: 'draft-applied', message: document.status === 'applied' ? '已应用到当前编辑稿，尚未写盘' : '当前编辑稿已是目标内容，本次未写盘' }
  }
  if(fileMutations.has(name)&&data.operation&&typeof data.operation==='object'
    &&(data.operation as {status?:unknown}).status==='success')return {status:'written',message:'文件操作已完成'}
  if(fileMutations.has(name)&&data.saved===true&&data.dirty!==true&&typeof data.path==='string')
    return {status:'written',message:'文件当前内容已保存'}
  const saved = saveFact(name, result)
  if (saved) return { status: 'saved', message: currentSave(saved) ? '文件已保存' : '文件已保存到原版本，期间的新修改仍未保存' }
  if (artifactReceipt(name, data)) {
    if (data.status === 'written') return { status: 'written', message: data.purpose === 'assembly'
      ? '内部装配文件已写入，尚未作为用户文件交付' : '作业成果已保存为新文件' }
    if (data.status === 'unknown') return { status: 'unknown', message: '成果交付回执未知，请核对目标文件，不要重试同一操作' }
    if (data.status === 'rejected' || data.status === 'conflict' || data.status === 'stopped') return { status: 'failed', message: typeof data.message === 'string' ? data.message : '成果未保存' }
  }
  if (name === 'file.save' && data.status === 'saved') return { status: 'saved', message: data.dirty === true ? '文件已保存到原版本，期间的新修改仍未保存' : '文件已保存' }
  if (name === 'file.save' || name === 'project.save') return { status: 'failed', message: typeof data.reason === 'string' ? data.reason : '当前文档保存尚未确认' }
  if (name === 'task.delivery') {
    const exported = exportFact(name, result)
    if (currentExport(exported)) return { status: 'written', message: '导出文件已写入' }
    if (exported?.status === 'generated') return { status: 'failed', message: '导出内容已生成，但尚未写入交付文件' }
    return { status: 'failed', message: typeof data.reason === 'string' ? data.reason : '当前文档交付尚未完成' }
  }
  if (name === 'document.export' && data.status === 'generated') return { status: 'generated', message: '导出内容已生成，尚未写入文件' }
  if (name === 'document.export' && data.status === 'written') return { status: 'written', message: '导出文件已写入' }
  if (name === 'build.compile' && data.ok === false) return { status: 'failed', message: typeof data.message === 'string' ? data.message : '构建语法编译未通过' }
  if (name === 'build.check' && (data.status === 'failed' || data.status === 'cancelled')) {
    return { status: 'failed', message: data.status === 'failed' ? '构建检查未通过，请读取构建日志' : '构建检查已取消' }
  }
  if (name === 'web.search' || name === 'web.open' || name === 'mcp.discover' || name === 'mcp.invoke'
    || name === 'media.start' || name === 'compute.run' || delegatedJob(name) || name === 'delegate.message'
    || name === 'image.search' || name === 'image.preview' || name === 'image.fetch' || name === 'asset.search'
    || name === 'asset.use' || name === 'asset.save') {
    const message = typeof data.reason === 'string' ? data.reason.slice(0, 240) : '外部能力未返回可用成果'
    if (data.status === 'unknown') return { status: 'unknown', message }
    if (name === 'compute.run' && (data.status === 'preparing' || data.status === 'running'))
      return { status: 'pending', message: '受限计算作业仍在运行，请等待并读取成果' }
    if ((name === 'delegate.start' || name === 'delegate.acp') && (data.status === 'preparing' || data.status === 'running' || data.status === 'ready'))
      return { status: 'pending', message: '外部委派须等待并回读封存成果' }
    if ((name === 'local.run' || name === 'delegate.readonly') && (data.status === 'preparing' || data.status === 'running' || data.status === 'ready'))
      return { status: 'pending', message: name === 'local.run' ? '本地作业需等待终态并读取退出结果和所需成果' : '只读子任务需等待终态并回读结果' }
    if ((name === 'delegate.agent' || name === 'delegate.resume') && (data.status === 'preparing' || data.status === 'running' || data.status === 'ready'))
      return { status: 'pending', message: '原生子任务须等待真实终态并回读候选；主任务审阅和正式采用仍需完成' }
    if (data.status === 'not-configured' || data.status === 'rejected' || data.status === 'failed'
      || data.status === 'stopped' || data.status === 'unconfigured' || data.status === 'access-required' || data.status === 'needs-material-reader'
      || (name === 'compute.run' || delegatedJob(name)) && (data.status === 'cancelled' || data.status === 'unapplied'))
      return { status: 'failed', message }
  }
  if (name === 'image.generate' || name === 'image.edit' || name === 'image.status') {
    const failure = data.failure && typeof data.failure === 'object' ? data.failure as Record<string, unknown> : null
    const message = typeof failure?.message === 'string' && failure.message.trim() ? failure.message.slice(0, 240) : undefined
    // Stopping after dispatch leaves the provider outcome and charge unknown.
    // The user-facing stop flag must not authorize a fresh paid call ID.
    if (data.status === 'unknown' || failure?.outcome === 'unknown') return { status: 'unknown', message: message ?? '图片请求结果未知，未自动重试' }
    if (data.stopped === true) return { status: 'stopped', message: message ?? '图片任务已停止，成果尚未应用' }
    if (data.status === 'failed') return { status: 'failed', message: message ?? '图片请求失败，未得到可应用成果' }
    if (data.status === 'stopped' || data.status === 'unapplied') return { status: 'stopped', message: message ?? '图片任务已停止，成果尚未应用' }
    if (data.status === 'preparing' || data.status === 'running') return { status: 'pending', message: '图片作业仍在运行，请等待并读取成果' }
    return imageApplicationFailure(imageApplication(name, data))
  }
  return null
}

export const toolFailed = (name: string, result?: ToolResult) => result?.kind === 'error' ||
  result?.kind === 'document-operation' && result.result.status !== 'applied' && result.result.status !== 'unchanged' ||
  !!saveFact(name, result) && !currentSave(saveFact(name, result)) ||
  ['failed', 'unknown', 'pending', 'stopped'].includes(serviceToolOutcome(name, result)?.status ?? '')
