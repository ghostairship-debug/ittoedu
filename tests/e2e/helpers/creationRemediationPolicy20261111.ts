import { z } from 'zod'
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { createHash } from 'node:crypto'
import { parseExecutionCommand } from '../../../src/shared/workbench/execution'
import { matchesAcceptanceModel, resolveOAuthAcceptanceSelection } from './oauthLunaLaunch'

const nonempty = z.string().trim().min(1)
const schema = z.object({
  policy: z.enum(['remediation-small', 'remediation-24pages']),
  root: z.object({ model: z.enum(['gpt-6-luna', 'gpt-6.1-sol']), effort: z.literal('high') }).strict(),
  planning: z.object({ required: z.literal(true), title: nonempty, filename: nonempty.optional(), minCharacters: z.number().int().min(100) }).strict(),
  quality: z.object({ criteria: nonempty, checks: z.array(z.enum(['content', 'visual'])).min(1),
    maxRepairs: z.literal(1), requireInteractionReview: z.literal(true) }).strict(),
  authoring: z.object({ allRootsNativeText: z.literal(true), minNativeObjectsPerRoot: z.literal(2),
    minBodyCharacters: z.number().int().min(10), expectedTitleTexts: z.array(nonempty).optional() }).strict(),
  posterior: z.object({ representativeRootIndices: z.array(z.number().int().nonnegative()).min(1),
    requiredEvidence: z.array(z.enum(['navigation', 'over-budget-retains-selection', 'budget-change-retains-selection', 'suggestion-input'])).min(1),
    maxRequiredRoots: z.number().int().min(1).max(6) }).strict(),
}).strict()

export type CreationRemediationExpectations = z.infer<typeof schema>
export const isCreationRemediationPolicy = (value: unknown): value is CreationRemediationExpectations['policy'] =>
  value === 'remediation-small' || value === 'remediation-24pages'

export function readCreationRemediationExpectations(value: unknown, rootCount: number): CreationRemediationExpectations | undefined {
  if (value === undefined) return undefined
  const parsed = schema.parse(value)
  const small = parsed.policy === 'remediation-small'
  if (rootCount !== (small ? 3 : 24) || parsed.root.model !== (small ? 'gpt-6-luna' : 'gpt-6.1-sol'))
    throw new Error('Remediation case root count/model does not match its explicit policy')
  if (parsed.planning.filename && (basename(parsed.planning.filename) !== parsed.planning.filename || !parsed.planning.filename.endsWith('.md')))
    throw new Error('Planning expectation must name a simple Markdown filename')
  if (!parsed.quality.checks.includes('content') || !parsed.quality.checks.includes('visual')) throw new Error('Both necessary content and visual checks are required')
  if (parsed.posterior.representativeRootIndices.some(index => index >= rootCount)
    || new Set(parsed.posterior.representativeRootIndices).size !== parsed.posterior.representativeRootIndices.length)
    throw new Error('Representative roots must be distinct actual root indices')
  return parsed
}

/** Current persisted records prove selection and actual model identity. They do
 * not contain wire parameters; missing effort telemetry is never invented. */
export function observeRemediationModelPolicy(records: any, expected: CreationRemediationExpectations,
  prompt: string, configured: { connectionId: string; nativeConcurrencyLimit: number }) {
  const violations: string[] = [], runs: any[] = records.runs ?? [], jobs: any[] = records.jobs ?? []
  const root = runs.find(run => run.runId === records.rootRunId), command = parseExecutionCommand(prompt)
  const check = (condition: unknown, message: string) => { if (!condition) violations.push(message) }
  check(command.orchestration === 'workflow' && !!command.instruction, 'The original composer message must carry /workflow')
  check(root && !root.delegatedBy, 'The captured root must be a real root run')
  check(root?.input.instruction === command.instruction && root?.input.originalInstruction === prompt
    && root?.input.orchestration === command.orchestration, 'Root normalized instruction/originalInstruction must preserve the slash command semantics')
  check(records.rootRuns?.length === 1 && records.rootRuns[0].runId === records.rootRunId,
    'Exactly one original root may start in this isolated workspace')
  const choices = runs.map(run => {
    const frozen = run.input.selection, effort = frozen?.parameters?.reasoning?.effort
    let selected: ReturnType<typeof resolveOAuthAcceptanceSelection> | undefined
    try { selected = resolveOAuthAcceptanceSelection(frozen?.model, effort) }
    catch { violations.push('Unsupported frozen child model/effort: ' + run.runId) }
    if (run.runId === records.rootRunId) check(frozen?.model === expected.root.model && effort === expected.root.effort, 'Root model/effort changed')
    check(frozen?.connection?.id === configured.connectionId && frozen?.connection?.provider === 'openai'
      && frozen?.connection?.protocol === 'chatgpt-responses' && frozen?.connection?.auth?.kind === 'oauth',
    'Run changed the existing authorized GPT OAuth connection: ' + run.runId)
    check(run.input.nativeConcurrencyLimit === configured.nativeConcurrencyLimit, 'Run changed the frozen product capacity: ' + run.runId)
    const compression = run.input.compressionSelection
    check(compression?.model === 'gpt-6-luna' && compression?.parameters?.reasoning?.effort === 'low'
      && compression?.connection?.id === configured.connectionId, 'Run changed the frozen compression route: ' + run.runId)
    check(run.input.visionSelection === undefined, 'Unexpected independent vision route: ' + run.runId)
    const requests = (run.requests ?? []).map((request: any) => {
      const model = request.kind === 'context-summary' ? 'gpt-6-luna' : request.kind === undefined ? selected?.model : undefined
      check(!!model, 'Unexpected request kind: ' + request.requestId)
      if (request.selection) check(request.selection.model === model && request.selection.connectionId === configured.connectionId
        && request.selection.provider === 'openai' && (request.selection.connectionRevision === undefined
          || request.selection.connectionRevision === (request.kind === 'context-summary' ? compression : frozen)?.connection?.revision),
      'Request changed its frozen model/connection: ' + request.requestId)
      if (request.actualModel) check(!!model && matchesAcceptanceModel(request.actualModel, model), 'Provider model differs from this run selection: ' + request.requestId)
      else if (request.state === 'completed') check(false, 'Completed request lacks an actual provider model: ' + request.requestId)
      return { requestId: request.requestId, kind: request.kind ?? 'conversation', expectedModel: model,
        actualModel: request.actualModel ?? null, selectionReceipt: request.selection ?? null,
        selectionBasis: request.selection ? 'original request selection receipt' : 'original owning run frozen input; request has no duplicate selection field' }
    })
    return { runId: run.runId, root: run.runId === records.rootRunId, frozen: { model: frozen?.model, effort,
      connectionId: frozen?.connection?.id, connectionRevision: frozen?.connection?.revision }, requests }
  })
  const readonly = jobs.filter(job => job.executionKind === 'readonly' && job.requestId).map(job => {
    const parent = runs.find(run => run.runId === job.runId)?.input.selection
    check(job.configuredModel === parent?.model && job.connectionId === configured.connectionId,
      'Readonly request differs from its own parent frozen route: ' + job.jobId)
    if (job.actualModel) check(!!parent && matchesAcceptanceModel(job.actualModel, parent.model), 'Readonly provider model changed: ' + job.jobId)
    else if (job.status === 'ready') check(false, 'Ready readonly request lacks provider model: ' + job.jobId)
    return { jobId: job.jobId, requestId: job.requestId, configuredModel: job.configuredModel,
      actualModel: job.actualModel ?? null, connectionId: job.connectionId, frozenParentRunId: job.runId }
  })
  return { policy: expected.policy, rootRunId: records.rootRunId, rootRuns: records.rootRuns ?? [],
    choices, readonly, violations,
    boundary: 'Root model/effort is fixed. Every native child is checked against its own frozen selection, never forced to root model. Persisted provider actualModel and request routing are checked. Wire reasoning parameters are not recorded, so no independent wire-effort claim is made.' }
}

export function observeRemediationQuality(records: any, expected: CreationRemediationExpectations) {
  const violations: string[] = [], runs: any[] = records.runs ?? []
  const declarations = runs.flatMap(run => (run.workflow?.definition.nodes ?? []).filter((node: any) => node.call?.name === 'workflow.candidate')
    .map((node: any) => ({ runId: run.runId, nodeId: node.id, input: node.call.input })))
  const tools = runs.flatMap(run => (run.tools ?? []).map((tool: any) => ({ runId: run.runId, ...tool })))
  const candidates = tools.filter(tool => tool.call.name === 'workflow.candidate' && tool.result?.kind === 'read')
  // The real small case changed one list separator (、 to ，) without changing
  // any requirement. Keep the original text in evidence; tolerate only this
  // punctuation equivalence, never missing words, numbers or conditions.
  const comparableCriteria = (value: unknown) => typeof value === 'string' ? value.replace(/[、，]/gu, '，') : undefined
  const includesCriteria = (value: unknown) => comparableCriteria(value)?.includes(comparableCriteria(expected.quality.criteria)!) === true
  const valid = (input: any) => includesCriteria(input?.requirements?.criteria)
    && expected.quality.checks.every(check => input.requirements.checks?.includes(check) && input.review?.checks?.includes(check))
    && includesCriteria(input.review?.criteria)
    && (input.requirements.maxRepairs ?? 1) <= 1 && (input.review.maxRepairs ?? 1) <= 1
  if (!declarations.length || declarations.some(node => !valid(node.input))) violations.push('Compiled candidates omitted or weakened complete necessary quality requirements')
  if (!candidates.length || candidates.some(tool => !valid(tool.call.input))) violations.push('Actual candidate calls did not consume the complete necessary quality contract')
  const reviews = tools.filter(tool => tool.call.name === 'workflow.review-gate' && tool.call.input?.mode === 'review')
    .map(tool => ({ runId: tool.runId, callId: tool.callId, input: tool.call.input, result: tool.result }))
  for (const check of [...expected.quality.checks, ...(expected.quality.requireInteractionReview ? ['interaction'] : [])]) {
    if (!reviews.some(tool => tool.result?.kind === 'read' && tool.result.data?.next === 'accept'
      && tool.result.data.verdict === 'pass' && tool.result.data.checked?.includes(check)))
      violations.push('No actual accepted independent ' + check + ' result was consumed')
  }
  const deliveries = tools.filter(tool => tool.call.name === 'workflow.review-gate' && tool.call.input?.mode === 'delivery')
    .map(tool => ({ runId: tool.runId, callId: tool.callId, result: tool.result }))
  if (!deliveries.some(tool => tool.result?.kind === 'read' && tool.result.data?.status === 'ready-to-save'
    && tool.result.data.quality === 'necessary-conditions-passed')) violations.push('Original delivery gate did not confirm necessary conditions before save')
  return { expected: expected.quality, declarations, candidates: candidates.map(tool => ({ runId: tool.runId, callId: tool.callId,
    input: tool.call.input, candidateId: tool.result.data?.candidate?.id, necessary: tool.result.data?.candidate?.necessary })),
    reviews, deliveries, violations,
    criteriaComparison: { punctuationEquivalence: 'Chinese list separator 、 and comma ， only; original text retained',
      presentationDifferences: [...declarations.map(value => ({ owner: 'declaration', id: value.nodeId, input: value.input })),
        ...candidates.map(value => ({ owner: 'call', id: value.callId, input: value.call.input }))].flatMap(value =>
        ['requirements', 'review'].filter(field => includesCriteria(value.input?.[field]?.criteria)
          && !value.input[field].criteria.includes(expected.quality.criteria)).map(field => ({ owner: value.owner, id: value.id, field: field + '.criteria' }))) },
    boundary: 'Original accepted contracts and consumed same-candidate gates; independent saved-work posterior remains required.' }
}

export function observeRemediationPlanning(workspace: string, expected: CreationRemediationExpectations) {
  const walk = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() && !entry.name.startsWith('.') ? walk(join(folder, entry.name))
      : entry.isFile() && entry.name.endsWith('.md') ? [join(folder, entry.name)] : [])
  const files = walk(workspace).map(path => { const bytes = readFileSync(path), text = bytes.toString('utf8')
    return { path, relativePath: relative(workspace, path), sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length,
      text, headings: text.split(/\r?\n/).filter(line => /^#{1,6}\s+\S/.test(line)),
      matches: (!expected.planning.filename || basename(path) === expected.planning.filename)
        && text.includes(expected.planning.title) && text.trim().length >= expected.planning.minCharacters }
  })
  return { expected: expected.planning, files, violations: files.some(file => file.matches && file.headings.length >= 3) ? []
    : ['No saved substantive planning Markdown matches the case; model summary is not a planning file'],
    boundary: 'Actual saved Markdown bytes are retained for independent semantic review. Existence/length/headings do not certify planning quality.' }
}
