import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const statuses = new Set(['achieved', 'partial', 'unmet', 'unverified', 'deferred', 'decision'])
const dispositions = new Set(['active', 'later', 'blocked', 'decision', 'authorized-defer'])
const purposes = new Set(['capability', 'effect', 'experiment', 'blocker'])
const purpose = (goal, criterion) => criterion.purpose ?? goal.kind
const productCriterion = (goal, criterion) => ['capability', 'effect'].includes(purpose(goal, criterion))
const digest = value => crypto.createHash('sha256').update(value).digest('hex')
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const fail = message => { throw new Error('Goal guard: ' + message) }

function resolveReference(root, reference) {
  if (!nonempty(reference)) fail('evidence/source path is required')
  const resolved = path.resolve(root, reference)
  const relative = path.relative(root, resolved)
  if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) fail('reference must be inside the workspace: ' + reference)
  return { resolved, relative }
}

function file(root, reference, unavailableHistoricalBuildFiles) {
  const { resolved, relative } = resolveReference(root, reference)
  if (!fs.existsSync(resolved)) {
    const [directory, ...parts] = relative.split(path.sep)
    if (unavailableHistoricalBuildFiles && directory === 'output' && parts.slice(0, -1).includes('win-unpacked')) {
      unavailableHistoricalBuildFiles.add(relative.split(path.sep).join('/'))
      return null
    }
    fail('missing evidence/source file: ' + reference)
  }
  if (!fs.statSync(resolved).isFile()) fail('missing evidence/source file: ' + reference)
  return resolved
}

export function requireTaskEvidence(root, evidence) {
  if (!Array.isArray(evidence) || !evidence.length) fail('verified task requires evidence')
  for (const reference of evidence) file(root, typeof reference === 'string' ? reference : reference.path)
}

// Check new work at admission, not during historical audits or recovery.
export function checkTaskFocus(state, root, next) {
  if (!state.goals || !next.id.startsWith('AI-NATIVE-') || !['in_progress', 'verified'].includes(next.status)) return
  const previous = state.tasks[next.id]
  if (next.status === 'verified' && previous?.status === 'verified') return
  const ref = next.criterionRef
  const goal = Array.isArray(next.goalRefs) && next.goalRefs.find(id => ref?.startsWith(id + '.'))
  const condition = state.goals[goal]?.criteria.find(c => goal + '.' + c.id === ref)
  if (next.supportOnly || !condition || condition.required === false)
    fail(next.id + ': criterionRef must identify a required condition in goalRefs')
  // A task can finish after its own evidence has just closed the condition.
  const closing = next.status === 'verified' && previous?.status === 'in_progress' && previous.criterionRef === ref
  // Prior acceptance may cover a narrower use case than the approved outcome.
  if (condition.status === 'verified' && !closing && !nonempty(next.regressionEvidence) && !nonempty(next.gapEvidence))
    fail(ref + ': supply regressionEvidence for a reproduced failure or gapEvidence for an uncovered user outcome')
  if (next.regressionEvidence !== undefined) file(root, next.regressionEvidence)
  if (next.gapEvidence !== undefined) file(root, next.gapEvidence)
}

function contract(goal) {
  return { source: goal.source, promise: goal.promise, kind: goal.kind,
    ...(goal.layer === undefined ? {} : { layer: goal.layer }),
    criteria: goal.criteria.map(({ id, text, required = true, requires, assertions, reviewRequired, purpose }) => ({ id, text, required, requires, assertions, reviewRequired, ...(purpose === undefined ? {} : { purpose }) })) }
}
function contractHash(goal) { return digest(JSON.stringify(contract(goal))) }

// A past source identity describes the implementation tested then. Product
// files and test code can be moved or replaced. Deliverables, fixtures, output
// scripts, human edits, receipts and reviews still name the actual evidence.
function developmentSource(root, subject) {
  const { relative } = resolveReference(root, subject.path)
  const [dir, ...parts] = relative.split(path.sep)
  return ['src', 'tests', 'scripts'].includes(dir) && !parts.includes('fixtures')
    && /\.(?:[cm]?[jt]sx?|css)$/i.test(relative)
}

function checkEvidence(root, goal, criterion, evidence, historicalSource, unavailableHistoricalBuildFiles) {
  const name = goal.id + '.' + criterion.id
  if (!evidence || !Array.isArray(evidence.kinds) || !evidence.kinds.length
      || !Array.isArray(evidence.covers) || !evidence.covers.includes(name)) fail(name + ': evidence does not declare its acceptance scope')
  const bytes = fs.readFileSync(file(root, evidence.path))
  if (!/^[a-f0-9]{64}$/.test(evidence.sha256 ?? '') || digest(bytes) !== evidence.sha256) fail(name + ': evidence identity changed')
  if (!Array.isArray(evidence.subjects) || !evidence.subjects.length) fail(name + ': evidence must identify the tested source/build/artifact')
  for (const subject of evidence.subjects) {
    if (!/^[a-f0-9]{64}$/.test(subject.sha256 ?? '')) fail(name + ': tested subject changed: ' + subject.path)
    if (historicalSource && developmentSource(root, subject)) continue
    const testedFile = file(root, subject.path, unavailableHistoricalBuildFiles)
    if (testedFile && digest(fs.readFileSync(testedFile)) !== subject.sha256) fail(name + ': tested subject changed: ' + subject.path)
  }
  if (!Array.isArray(criterion.target) || !criterion.target.length) fail(name + ': current acceptance target is required')
  for (const expected of criterion.target) {
    if (!evidence.subjects.some(subject => subject.path === expected.path && subject.sha256 === expected.sha256)) fail(name + ': evidence belongs to a different acceptance target')
  }
  const requiredChecks = (criterion.assertions ?? []).filter(check => evidence.kinds.includes(check.kind))
  if (criterion.reviewRequired || evidence.review !== undefined) {
    if (!evidence.review?.path || !evidence.review.sha256 || digest(fs.readFileSync(file(root, evidence.review.path))) !== evidence.review.sha256) fail(name + ': independent acceptance review is missing or changed')
  }
  const checks = [...requiredChecks, ...(evidence.checks ?? [])]
  // Required predicates belong to the preserved goal contract, not the evidence submitter.
  if (checks.length) {
    let result
    try { result = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')) } catch { fail(name + ': structured checks need a JSON receipt') }
    for (const check of checks) {
      if (!nonempty(check.pointer) || !check.pointer.startsWith('/')) fail(name + ': invalid result pointer')
      const value = check.pointer.slice(1).split('/').reduce((v, key) => v?.[key.replaceAll('~1', '/').replaceAll('~0', '~')], result)
      if ('equals' in check && JSON.stringify(value) !== JSON.stringify(check.equals)) fail(name + ': result assertion failed: ' + check.pointer)
      if ('gte' in check && !(typeof value === 'number' && Number.isFinite(value) && value >= check.gte)) fail(name + ': result count failed: ' + check.pointer)
      if (!('equals' in check) && !('gte' in check)) fail(name + ': empty result assertion')
    }
  }
  if (evidence.kinds.includes('test') && !checks.length) fail(name + ': automated test evidence needs actual result assertions')
  return { kinds: evidence.kinds, reviewed: evidence.review !== undefined }
}

// Layer membership belongs to the approved goal contract. There is no separate
// progress register: only a successful closeout advances the current operation.
function layers(state) {
  return Object.values(state.goals ?? {}).filter(goal => goal.layer !== undefined)
    .sort((a, b) => a.layer.number - b.layer.number)
}

function layerScope(goal) {
  const { number, joint, benefit, include = [] } = goal.layer
  const required = goal.criteria.filter(c => c.required !== false)
  const whole = required.find(c => c.id === joint)
  const gain = required.find(c => c.id === benefit)
  if (!whole || !productCriterion(goal, whole) || !gain || joint === benefit || purpose(goal, gain) !== 'effect')
    fail(goal.id + ': layer needs distinct required whole-work and benefit conditions')
  if (!Array.isArray(include) || !include.every(nonempty)) fail(goal.id + ': invalid included conditions')
  return { number, goalId: goal.id, refs: [...required.map(c => goal.id + '.' + c.id), ...include] }
}

export function goalSummary(state) {
  const goals = Object.values(state.goals ?? {})
  const ordered = layers(state)
  const current = ordered[state.lastCloseout?.layer?.number ?? 0]
  return { goals: goals.map(goal => ({ id: goal.id, promise: goal.promise, kind: goal.kind, status: goal.status,
    remaining: goal.criteria.filter(c => c.required !== false && c.status !== 'verified').map(c => ({ id: c.id, text: c.text, purpose: purpose(goal, c) })),
    continuation: goal.continuation, decisionRef: goal.decisionRef })),
    ...(ordered.length ? { currentLayer: current ? layerScope(current) : null } : {}),
    productComplete: !current && goals.length > 0 && goals.every(goal => goal.status === 'achieved'),
    incompleteGoalIds: goals.filter(goal => goal.status !== 'achieved').map(goal => goal.id) }
}

export function auditLayer(state, root) {
  const layer = goalSummary(state).currentLayer
  if (!layer) fail('no pending layer to assess')
  const scoped = new Set(layer.refs)
  const gaps = [], diagnostics = []
  const result = validateGoals(state, root, { auditHistory: true, scoped, gaps, diagnostics })
  for (const goal of Object.values(state.goals)) {
    for (const criterion of goal.criteria) {
      const ref = goal.id + '.' + criterion.id
      if (scoped.has(ref) && criterion.status !== 'verified')
        gaps.push({ ref, reason: criterion.text, nextAction: goal.continuation.action })
    }
  }
  return { ...result, layer: { ...layer, passed: !gaps.length, gaps }, diagnostics }
}

function validateIntegrity(state) {
  if (!state.goals) { if (state.goalSetHash) fail('initialized goals were removed'); return }
  if (state.goalSetHash !== digest(JSON.stringify(Object.keys(state.goals).sort()))) fail('goal set changed outside the additive goal update path')
  for (const [id, goal] of Object.entries(state.goals)) {
    if (goal.contractHash !== contractHash(goal)) fail(id + ': promise/criteria changed outside the goal update path')
  }
}

export function validateGoals(state, root, options = {}) {
  validateIntegrity(state)
  if (!state.goals) { if (state.goalSetHash) fail('initialized goals were removed'); return goalSummary(state) }
  // Unpacked builds are disposable after acceptance. The receipt, reviewed
  // identity and assertions still have to match in a historical audit.
  const unavailableHistoricalBuildFiles = options.auditHistory ? new Set() : undefined
  if (state.goalSetHash !== digest(JSON.stringify(Object.keys(state.goals).sort()))) fail('goal set changed outside the additive goal update path')
  if (!Object.keys(state.goals).length) fail('initialized goal set cannot be empty')
  const ordered = layers(state)
  if (ordered.length) {
    if (ordered.length !== 5 || ordered.some((goal, i) => goal.layer.number !== i + 1))
      fail('the approved plan requires all five layers in order')
    const required = new Set(Object.values(state.goals).flatMap(goal =>
      goal.criteria.filter(c => c.required !== false).map(c => goal.id + '.' + c.id)))
    for (const goal of ordered) for (const ref of layerScope(goal).refs)
      if (!required.has(ref)) fail(goal.id + ': missing required condition ' + ref)
  }
  for (const [id, goal] of Object.entries(state.goals)) {
    if (goal.id !== id || !nonempty(goal.promise) || !nonempty(goal.source) || !['capability', 'effect'].includes(goal.kind) || !statuses.has(goal.status)) fail(id + ': invalid goal')
    file(root, goal.source.split('#')[0])
    if (!Array.isArray(goal.criteria) || !goal.criteria.length) fail(id + ': acceptance criteria required')
    if (new Set(goal.criteria.map(c => c.id)).size !== goal.criteria.length) fail(id + ': duplicate criteria')
    for (const c of goal.criteria) {
      if (!nonempty(c.id) || !nonempty(c.text) || !['pending', 'verified'].includes(c.status)
          || !Array.isArray(c.requires) || !c.requires.length) fail(id + ': invalid acceptance condition')
      if (c.purpose !== undefined && !purposes.has(c.purpose)) fail(id + '.' + c.id + ': invalid acceptance purpose')
      if (c.status === 'verified') {
        if (!Array.isArray(c.evidence) || !c.evidence.length) fail(id + '.' + c.id + ': verified condition needs evidence')
        const strict = options.evidence !== false && (!options.only || options.only.includes(id))
        const ref = id + '.' + c.id
        const evidence = c.evidence.map(e => {
          if (strict) {
            try {
              const historical = options.retained ? options.retained.has(c)
                : goal.status === 'achieved' || goal.status === 'partial'
              const historicalSource = options.auditHistory && (!options.reused || options.reused.has(c))
              return checkEvidence(root, goal, c, e, historicalSource,
                historical && !options.scoped?.has(ref) ? unavailableHistoricalBuildFiles : undefined)
            } catch (error) {
              if (!options.scoped) throw error
              const finding = { ref, reason: error.message }
              if (options.scoped.has(ref)) options.gaps.push({ ...finding, nextAction: 'Refresh evidence for ' + ref })
              else options.diagnostics.push(finding)
            }
          }
          return { kinds: e.kinds ?? [], reviewed: Boolean(e.review?.path && e.review?.sha256) }
        })
        const kinds = new Set(evidence.flatMap(e => e.kinds))
        const reviewedKinds = new Set(evidence.filter(e => e.reviewed).flatMap(e => e.kinds))
        if (!c.assertions?.length && !c.reviewRequired && !reviewedKinds.size) fail(id + '.' + c.id + ': acceptance contract needs fixed assertions or an independent review')
        for (const kind of c.requires) {
          if (!kinds.has(kind)) fail(id + '.' + c.id + ': missing ' + kind + ' acceptance evidence')
          if (!c.reviewRequired && !c.assertions?.some(check => check.kind === kind) && !reviewedKinds.has(kind)) fail(id + '.' + c.id + ': required evidence kind has no fixed acceptance predicate: ' + kind)
        }
      }
    }
    const required = goal.criteria.filter(c => c.required !== false)
    if (['achieved', 'partial'].includes(goal.status) && !required.some(c => productCriterion(goal, c)))
      fail(id + ': a product goal needs a required capability/effect condition; experiments and blocker checks cannot replace it')
    if (goal.status === 'partial' && required.every(c => c.status === 'verified'))
      fail(id + ': partial goal has no unfinished necessary condition; record the actual product gap')
    if (goal.status === 'achieved') {
      if (goal.criteria.some(c => c.required !== false && c.status !== 'verified')) fail(id + ': product completion requires every necessary condition')
    } else {
      const next = goal.continuation
      if (!next || !dispositions.has(next.disposition) || !nonempty(next.action)) fail(id + ': unfinished goal has no continuation')
      if (['active', 'later'].includes(next.disposition)) {
        if (!Array.isArray(next.taskIds) || !next.taskIds.length) fail(id + ': continuation needs a task')
        for (const taskId of next.taskIds) {
          const task = state.tasks[taskId]
          if (!task || !task.goalRefs?.includes(id)) fail(id + ': continuation references an unknown or unrelated task: ' + taskId)
        }
        if (!next.taskIds.some(taskId => state.tasks[taskId].status !== 'verified')) fail(id + ': continuation must name an unfinished linked task')
      }
      if (['blocked', 'decision'].includes(next.disposition) && !nonempty(next.reason)) fail(id + ': concrete blocker/decision required')
      if (goal.status === 'deferred' || next.disposition === 'authorized-defer') {
        if (!nonempty(goal.decisionRef)) fail(id + ': deferral requires a user decision reference')
      }
    }
  }
  return { ...goalSummary(state), ...(unavailableHistoricalBuildFiles?.size
    ? { unavailableHistoricalBuildFiles: [...unavailableHistoricalBuildFiles].sort() } : {}) }
}

export function mergeGoals(state, input, root) {
  validateIntegrity(state)
  if (!Array.isArray(input.goals) || !input.goals.length) fail('goal update needs a nonempty goals array')
  state.goals ??= {}
  const retained = new Set(), reused = new Set()
  for (const patch of input.goals) {
    if (!nonempty(patch.id)) fail('goal id required')
    const old = state.goals[patch.id]
    const next = { ...old, ...patch }
    // Opening or closing a gap preserves unchanged, previously accepted
    // siblings. A new proof or resubmitting a completed goal remains strict.
    if (old) {
      for (const criterion of next.criteria ?? []) {
        const previous = old.criteria.find(item => item.id === criterion.id)
        if (previous?.status !== 'verified' || JSON.stringify(previous) !== JSON.stringify(criterion)) continue
        reused.add(criterion)
        if (next.status === 'partial' || old.status === 'partial' && next.status === 'achieved') retained.add(criterion)
      }
    }
    if (old && (JSON.stringify(contract(old)) !== JSON.stringify(contract(next))
        || (old.status !== 'deferred' && next.status === 'deferred'))) {
      const change = patch.change
      if (!change || change.kind !== 'scope' || !nonempty(change.reason) || !nonempty(change.reviewRef) || !nonempty(change.decisionRef)) fail(patch.id + ': changing a product promise or necessary acceptance is a scope change requiring a user decision; append clarifying notes without replacing the promise')
      file(root, change.reviewRef.split('#')[0])
      file(root, change.decisionRef.split('#')[0])
      next.contractChanges = [...(old.contractChanges ?? []), { at: new Date().toISOString(), before: old.contractHash, ...change }]
    }
    if (!old && !nonempty(input.authorizationRef)) fail(patch.id + ': initial/new goal needs its authorization reference')
    next.authorizationRef ??= input.authorizationRef
    next.contractHash = contractHash(next)
    delete next.change
    state.goals[next.id] = next
  }
  state.goalSetHash = digest(JSON.stringify(Object.keys(state.goals).sort()))
  validateGoals(state, root, { only: input.goals.map(goal => goal.id), auditHistory: true, retained, reused })
  return state
}
