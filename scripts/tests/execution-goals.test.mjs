import test from 'node:test'

const scope = { kind: 'scope', reason: 'Separate product acceptance from investigation', reviewRef: 'decision.md', decisionRef: 'decision.md' };

test('purpose is part of the preserved contract, while legacy omitted purpose remains valid', t => {
  const f=fixture(t);
  f.ok('goal-audit');
  const criteria=f.ppt.criteria.map(c=>({...c,purpose:'capability'}));
  f.reject(/scope change/,'goals',f.write('purpose-without-scope.json',{goals:[{...f.ppt,criteria}]}));
  f.ok('goals',f.write('purpose-with-scope.json',{goals:[{...f.ppt,criteria,change:scope}]}));
  f.ok('goal-audit');
});

test('invalid explicit acceptance purposes are rejected atomically', t => {
  const f=fixture(t), before=f.state();
  for(const purpose of [null,'','investigated'])
    f.reject(/invalid acceptance purpose/,'goals',f.write('invalid-purpose.json',{goals:[{...f.ppt,criteria:f.ppt.criteria.map(c=>({...c,purpose})),change:scope}]}));
  assert.deepEqual(f.state(),before);
});

test('partial cannot hide an unrecorded product gap behind all verified conditions', t => {
  const f=fixture(t);
  f.write('preview.json',{passed:true,objectCoediting:true,savedAndColdOpened:true});
  const criteria=f.ppt.criteria.map(c=>({...c,status:'verified',evidence:[f.evidence('PPT.'+c.id,c.requires)]}));
  f.reject(/partial goal has no unfinished necessary condition/,'goals',f.write('all-verified-partial.json',{goals:[{...f.ppt,criteria}]}));
  f.ok('goals',f.write('actually-achieved.json',{goals:[{...f.ppt,status:'achieved',criteria}]}));
});

test('experiments and blocker reviews retain their results but cannot replace a required product condition', t => {
  const f=fixture(t);
  for(const purpose of ['experiment','blocker']){
    const criteria=f.ppt.criteria.map(c=>({...c,purpose}));
    f.reject(/required capability\/effect condition/,'goals',f.write('no-product.json',{goals:[{...f.ppt,criteria,change:scope}]}));
    f.reject(/required capability\/effect condition/,'goals',f.write('optional-product.json',{goals:[{...f.ppt,criteria:[criteria[0],{...criteria[1],purpose:'capability',required:false}],change:scope}]}));
  }
});

test('completed investigations and blockers leave a separately identified product capability pending', t => {
  const f=fixture(t);
  for(const purpose of ['experiment','blocker']){
    const criteria=[{...f.ppt.criteria[0],purpose,status:'verified',evidence:[f.evidence('PPT.preview')]},{...f.ppt.criteria[1],purpose:'capability'}];
    const result=f.ok('goals',f.write('honest-partial.json',{goals:[{...f.ppt,criteria,change:scope}]}));
    assert.deepEqual(result.goals.find(g=>g.id==='PPT').remaining.map(c=>({id:c.id,purpose:c.purpose})),[{id:'coedit',purpose:'capability'}]);
    f.reject(/every necessary condition/,'goals',f.write('investigation-is-not-product.json',{goals:[{id:'PPT',status:'achieved'}]}));
    f.reject(/acceptance scope/,'goals',f.write('relabel-old-evidence.json',{goals:[{id:'PPT',criteria:[criteria[0],{...criteria[1],status:'verified',evidence:[f.evidence('PPT.preview',['human-ai','save-cold'])]}]}]}));
  }
});

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const script = fileURLToPath(new URL('../execution-checkpoint.mjs', import.meta.url))
const hash = text => crypto.createHash('sha256').update(text).digest('hex')
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guoling-goals-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, content) => { fs.writeFileSync(path.join(root, name), typeof content === 'string' ? content : JSON.stringify(content)); return name }
  const call = (...args) => spawnSync(process.execPath, [script, '--root', root, ...args], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  const ok = (...args) => { const r = call(...args); assert.ifError(r.error); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout) }
  const reject = (pattern, ...args) => { const r = call(...args); assert.ifError(r.error); assert.notEqual(r.status, 0, r.stdout); assert.match(r.stderr, pattern) }
  const file = path.join(root, 'docs/development-plan/EXECUTION_CHECKPOINT.json')
  const state = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  write('plan.md', 'PPT preview AND human/AI object coediting remain required. Word preview also remains required.')
  write('artifact.pptx', 'current original package')
  write('decision.md', 'User explicitly chose to defer Word; independent reviewer checked original instruction.')
  write('preview.json', { passed: true, objectCoediting: false, numPassedTests: 2 })
  ok('init', 'goal-regression')
  ok('task', write('preview-task.json', { id: 'preview', status: 'in_progress', goalRefs: ['PPT'] }))
  ok('task', write('edit-task.json', { id: 'coedit', status: 'pending', goalRefs: ['PPT'] }))
  ok('task', write('word-task.json', { id: 'word', status: 'pending', goalRefs: ['WORD'] }))
  const ppt = { id: 'PPT', source: 'plan.md', promise: 'Preview and object coediting', kind: 'capability', status: 'partial',
    criteria: [{ id: 'preview', text: 'Formal preview', status: 'pending', requires: ['ui'], assertions: [{ kind: 'ui', pointer: '/passed', equals: true }], target: [{ path: 'artifact.pptx', sha256: hash('current original package') }] },
      { id: 'coedit', text: 'Human edit then AI edit, save and cold open', status: 'pending', requires: ['human-ai', 'save-cold'], assertions: [{ kind: 'human-ai', pointer: '/objectCoediting', equals: true }, { kind: 'save-cold', pointer: '/savedAndColdOpened', equals: true }], target: [{ path: 'artifact.pptx', sha256: hash('current original package') }] }],
    continuation: { disposition: 'active', taskIds: ['coedit'], action: 'Implement the second batch object editor.' } }
  const word = { id: 'WORD', source: 'plan.md', promise: 'Original Word paginated preview', kind: 'capability', status: 'unmet',
    criteria: [{ id: 'preview', text: 'Original page layout in formal UI', status: 'pending', requires: ['ui'] }],
    continuation: { disposition: 'later', taskIds: ['word'], action: 'Implement Word preview in D2.' } }
  ok('goals', write('seed.json', { authorizationRef: 'user-authorized-audit-plan', goals: [ppt, word] }))
  const evidence = (criterion, kinds = ['ui']) => ({ path: 'preview.json', sha256: hash(fs.readFileSync(path.join(root, 'preview.json'))),
    covers: [criterion], kinds, subjects: [{ path: 'artifact.pptx', sha256: hash('current original package') }] })
  return { root, write, ok, reject, state, file, ppt, word, evidence }
}

test('AI-native tasks need an open condition, regression or documented gap, including direct verification and run', t => {
  const f = fixture(t)
  const task = { id: 'AI-NATIVE-EDIT', status: 'in_progress', goalRefs: ['PPT'] }
  const save = patch => f.write('task.json', { ...task, ...patch })
  f.reject(/criterionRef/, 'task', save({}))
  f.reject(/criterionRef/, 'task', save({ criterionRef: 'WORD.preview' }))
  f.reject(/criterionRef/, 'task', save({ status: 'verified', supportOnly: true, evidence: ['preview.json'] }))
  f.reject(/criterionRef/, 'run', f.write('run.json', { taskId: task.id, command: [process.execPath, '-v'], timeoutMs: 5000 }))
  assert.equal(f.state().tasks[task.id], undefined)
  f.ok('task', save({ criterionRef: 'PPT.preview' }))
  const [preview, edit] = f.ppt.criteria
  f.ok('goals', f.write('accept.json', { goals: [{ id: 'PPT', criteria: [
    { ...preview, status: 'verified', evidence: [f.evidence('PPT.preview')] }, edit,
  ] }] }))
  f.ok('task', save({ status: 'verified', evidence: ['preview.json'] }))
  const revisit = { id: 'AI-NATIVE-REVISIT', criterionRef: 'PPT.preview' }
  f.reject(/regressionEvidence/, 'task', save(revisit))
  f.reject(/missing evidence/, 'task', save({ ...revisit, regressionEvidence: 'missing.json' }))
  f.ok('task', save({ ...revisit, regressionEvidence: 'preview.json' }))
  const gap = { id: 'AI-NATIVE-NEW-INPUT', criterionRef: 'PPT.preview' }
  f.reject(/missing evidence/, 'task', save({ ...gap, gapEvidence: 'missing.md' }))
  f.reject(/criterionRef/, 'task', save({ ...gap, criterionRef: 'WORD.preview', gapEvidence: 'plan.md' }))
  f.ok('task', save({ ...gap, gapEvidence: 'plan.md' }))
  assert.equal(f.state().goals.PPT.criteria[0].status, 'verified')
  f.ok('goal-audit')
})

test('a verified preview stage retains coediting and Word goals; product closeout is rejected', t => {
  const f = fixture(t)
  f.ok('task', f.write('done.json', { id: 'preview', status: 'verified', evidence: ['preview.json'] }))
  const stage = f.ok('closeout', 'stage')
  assert.equal(stage.productComplete, false)
  assert.deepEqual(stage.incompleteGoalIds, ['PPT', 'WORD'])
  assert.equal(stage.goals[0].remaining.length, 2)
  f.reject(/remain incomplete/, 'closeout', 'product')
  assert.equal(f.state().goals.WORD.status, 'unmet')
})

test('readonly-only evidence cannot close human/AI object editing; failed update is atomic', t => {
  const f = fixture(t), before = f.state()
  const goals = { ...f.ppt, status: 'achieved', criteria: f.ppt.criteria.map(c => ({ ...c, status: 'verified', evidence: [f.evidence('PPT.' + c.id)] })) }
  f.reject(/missing human-ai/, 'goals', f.write('false-completion.json', { goals: [goals] }))
  assert.deepEqual(f.state(), before)
  f.reject(/missing evidence/, 'task', f.write('fake.json', { id: 'preview', status: 'verified', evidence: ['does-not-exist.json'] }))
})

test('required conditions cannot be removed as a clarification; direct deletion fails audit', t => {
  const f = fixture(t)
  const reduced = { ...f.ppt, criteria: [f.ppt.criteria[0]], change: { kind: 'clarification', reason: 'preview first', reviewRef: 'review.md' } }
  f.reject(/scope change/, 'goals', f.write('reduced.json', { goals: [reduced] }))
  const changed = f.state(); changed.goals.PPT.criteria.pop()
  fs.writeFileSync(f.file, JSON.stringify(changed))
  f.reject(/changed outside/, 'goal-audit')
})

test('a goal cannot disappear from the checkpoint and remaining work cannot point to a completed task', t => {
  const f = fixture(t), before = f.state()
  f.reject(/unfinished linked task/, 'task', f.write('close-edit.json', { id: 'coedit', status: 'verified', evidence: ['preview.json'] }))
  assert.deepEqual(f.state(), before)
  const edited = f.state(); delete edited.goals.WORD; fs.writeFileSync(f.file, JSON.stringify(edited))
  f.reject(/goal set changed/, 'goal-audit')
})

test('test counts and source/build identity are checked from real bytes, not the receipt label', t => {
  const f = fixture(t)
  f.write('preview.json', { passed: true, numPassedTests: 0 })
  let ev = { ...f.evidence('PPT.preview', ['ui', 'test']), checks: [{ pointer: '/passed', equals: true }, { pointer: '/numPassedTests', gte: 1 }] }
  let patch = { ...f.ppt, criteria: [{ ...f.ppt.criteria[0], status: 'verified', evidence: [ev] }, f.ppt.criteria[1]] }
  f.reject(/result count failed/, 'goals', f.write('zero.json', { goals: [patch] }))
  f.write('preview.json', { passed: true, numPassedTests: 2 }); ev = { ...f.evidence('PPT.preview'), kinds: ['ui', 'package'] }
  f.write('artifact.pptx', 'newer source/build')
  patch.criteria[0].evidence = [ev]
  f.reject(/tested subject changed/, 'goals', f.write('old-build.json', { goals: [patch] }))
})

test('explicit later work and authorized deferral permit honest stage completion', t => {
  const f = fixture(t)
  f.ok('task', f.write('followup.json', { id: 'coedit-next', status: 'pending', goalRefs: ['PPT'] }))
  f.ok('goals', f.write('next.json', { goals: [{ id: 'PPT', continuation: { disposition: 'later', taskIds: ['coedit-next'], action: 'Next object-editing increment.' } }] }))
  f.ok('task', f.write('done.json', { id: 'coedit', status: 'verified', evidence: ['preview.json'] }))
  const deferred = { id: 'WORD', status: 'deferred', continuation: { disposition: 'authorized-defer', action: 'Resume on the explicit agreed condition.' },
    change: { kind: 'scope', reason: 'User chose to postpone', reviewRef: 'decision.md', decisionRef: 'decision.md' } }
  f.reject(/deferral requires/, 'goals', f.write('missing-decision.json', { goals: [deferred] }))
  f.ok('goals', f.write('defer.json', { goals: [{ ...deferred, decisionRef: 'decision.md' }] }))
  const result = f.ok('closeout', 'stage')
  assert.equal(result.productComplete, false)
  assert.equal(result.goals.find(g => g.id === 'WORD').status, 'deferred')
})

test('a normal merge cannot legitimize an already missing goal', t => {
  const f = fixture(t), changed = f.state(); delete changed.goals.WORD
  fs.writeFileSync(f.file, JSON.stringify(changed))
  f.reject(/goal set changed/, 'goals', f.write('update.json', { goals: [{ id: 'PPT', status: 'partial' }] }))
})

test('labeling readonly evidence as human/AI cannot override the fixed predicate', t => {
  const f = fixture(t)
  const changed = { ...f.ppt, criteria: [f.ppt.criteria[0], { ...f.ppt.criteria[1], status: 'verified', evidence: [f.evidence('PPT.coedit', ['human-ai', 'save-cold'])] }] }
  f.reject(/result assertion failed/, 'goals', f.write('false-labels.json', { goals: [changed] }))
})

test('an unchanged older package at another path cannot prove the selected current package', t => {
  const f = fixture(t)
  f.write('older-package.pptx', 'old package left on disk')
  const ev = f.evidence('PPT.preview')
  ev.subjects = [{ path: 'older-package.pptx', sha256: hash('old package left on disk') }]
  const changed = { ...f.ppt, criteria: [{ ...f.ppt.criteria[0], status: 'verified', evidence: [ev] }, f.ppt.criteria[1]] }
  f.reject(/different acceptance target/, 'goals', f.write('old-package.json', { goals: [changed] }))
})

test('ordinary task progress remains possible when the accepted Office artifact changed, but audit rejects the swap', t => {
  const f = fixture(t)
  f.ok('goals', f.write('accepted-preview.json', { goals: [{ ...f.ppt, criteria: [{ ...f.ppt.criteria[0], status: 'verified', evidence: [f.evidence('PPT.preview')] }, f.ppt.criteria[1]] }] }))
  f.write('artifact.pptx', 'updated for the next increment')
  f.ok('task', f.write('continue-word.json', { id: 'word', status: 'in_progress' }))
  f.reject(/subject changed/, 'goal-audit')
})

test('a removed unpacked build is reported on historical audit and required for new evidence', t => {
  const f = fixture(t)
  const artifact = 'output/past-build/win-unpacked/resources/app.asar'
  fs.mkdirSync(path.dirname(path.join(f.root, artifact)), { recursive: true })
  f.write(artifact, 'original tested build')
  f.write('preview.json', { passed: true, objectCoediting: true, savedAndColdOpened: true })
  const target = [{ path: artifact, sha256: hash('original tested build') }]
  const criteria = f.ppt.criteria.map(criterion => ({ ...criterion, target, status: 'verified',
    evidence: [{ ...f.evidence('PPT.' + criterion.id, criterion.requires), subjects: target }] }))
  const patch = f.write('accepted-build.json', { goals: [{ id: 'PPT', status: 'achieved', criteria }] })
  f.ok('goals', patch)
  fs.unlinkSync(path.join(f.root, artifact))

  const audit = f.ok('goal-audit')
  assert.deepEqual(audit.unavailableHistoricalBuildFiles, [artifact])
  assert.deepEqual(audit.incompleteGoalIds, ['WORD'])
  assert.deepEqual(f.ok('closeout', 'stage').unavailableHistoricalBuildFiles, [artifact])
  f.reject(/missing evidence\/source file/, 'goals', patch)

  const reopen = { ...f.ppt, criteria: [criteria[0], { ...criteria[1], status: 'pending' }] }
  f.ok('goals', f.write('reopen.json', { goals: [reopen] }))
  assert.deepEqual(f.ok('goal-audit').unavailableHistoricalBuildFiles, [artifact])
  f.reject(/missing evidence\/source file/, 'goals', patch)
  const altered = { ...criteria[0], evidence: [{ ...criteria[0].evidence[0], kinds: [...criteria[0].requires, 'extra'] }] }
  f.reject(/missing evidence\/source file/, 'goals', f.write('altered.json', {
    goals: [{ ...reopen, criteria: [altered, reopen.criteria[1]] }] }))

  // Close the last gap with a fresh, available target. Only the untouched
  // historical sibling can refer to the removed directory.
  const current = { ...f.ppt.criteria[1], status: 'verified',
    evidence: [f.evidence('PPT.coedit', f.ppt.criteria[1].requires)] }
  const finish = first => f.write('finish.json', { goals: [{ id: 'PPT', status: 'achieved', criteria: [first, current] }] })
  f.reject(/missing evidence\/source file/, 'goals', finish(altered))
  f.ok('goals', finish(criteria[0]))
  assert.deepEqual(f.ok('goal-audit').unavailableHistoricalBuildFiles, [artifact])

  f.write(artifact, 'different build at the same path')
  f.reject(/tested subject changed/, 'goal-audit')
  fs.unlinkSync(path.join(f.root, 'preview.json'))
  f.reject(/missing evidence\/source file: preview\.json/, 'goal-audit')
})

function legacyReviewFixture(t) {
  const f = fixture(t)
  const criterion = { id: 'manual', text: 'Actual manual editing in the formal UI', status: 'pending',
    requires: ['ui', 'human-edit'], target: [{ path: 'artifact.pptx', sha256: hash('current original package') }] }
  const goal = { id: 'LEGACY', source: 'plan.md', promise: 'Actual manual editing remains required', kind: 'capability', status: 'unmet',
    criteria: [criterion], continuation: { disposition: 'blocked', reason: 'The actual manual acceptance is not recorded yet.', action: 'Record actual independently reviewed manual evidence.' } }
  f.ok('goals', f.write('legacy-seed.json', { authorizationRef: 'existing-authorized-manual-acceptance', goals: [goal] }))
  const reviewText = 'Independent reviewer checked the actual formal UI and manual editing receipt and the tested artifact.'
  f.write('independent-review.md', reviewText)
  const review = { path: 'independent-review.md', sha256: hash(reviewText) }
  const evidence = (kinds = criterion.requires) => ({ ...f.evidence('LEGACY.manual', kinds), review })
  const patch = evidence => f.write('legacy-completion.json', { goals: [{ id: 'LEGACY', status: 'achieved',
    criteria: [{ ...criterion, status: 'verified', evidence }] }] })
  return { ...f, criterion, review, evidence, patch }
}

test('legacy acceptance uses actually provided independent reviews without changing its contract', t => {
  const f = legacyReviewFixture(t), before = f.state().goals.LEGACY
  f.ok('goals', f.patch([f.evidence(['ui']), f.evidence(['human-edit'])]))
  const after = f.state().goals.LEGACY
  assert.equal(after.status, 'achieved')
  assert.equal(after.contractHash, before.contractHash)
  for (const key of ['text', 'requires', 'required', 'assertions', 'reviewRequired'])
    assert.deepEqual(after.criteria[0][key], before.criteria[0][key])
  f.ok('goal-audit')
})

test('legacy acceptance still rejects evidence without an actual independent review', t => {
  const f = legacyReviewFixture(t), before = f.state()
  const { review: _review, ...unreviewed } = f.evidence()
  f.reject(/fixed assertions or an independent review/, 'goals', f.patch([unreviewed]))
  assert.deepEqual(f.state(), before)
})

test('a provided independent review is checked even when the contract already has fixed assertions', t => {
  const f = fixture(t), before = f.state()
  const reviewText = 'Independent acceptance review of the existing receipt.'
  f.write('optional-review.md', reviewText)
  for (const review of [
    { path: 'missing-review.md', sha256: hash(reviewText) },
    { path: 'optional-review.md' },
    { path: 'optional-review.md', sha256: hash('older review content') },
  ]) {
    const ev = { ...f.evidence('PPT.preview'), review }
    f.reject(/missing evidence\/source file|independent acceptance review is missing or changed/, 'goals',
      f.write('invalid-optional-review.json', { goals: [{ id: 'PPT', criteria: [
        { ...f.ppt.criteria[0], status: 'verified', evidence: [ev] }, f.ppt.criteria[1],
      ] }] }))
    assert.deepEqual(f.state(), before)
  }
})

test('a legacy independent review must cover each required kind', t => {
  const f = legacyReviewFixture(t), before = f.state()
  const { review: _review, ...unreviewedHuman } = f.evidence(['human-edit'])
  f.reject(/required evidence kind has no fixed acceptance predicate: human-edit/, 'goals',
    f.patch([f.evidence(['ui']), unreviewedHuman]))
  assert.deepEqual(f.state(), before)
})

test('a valid provided review cannot replace an existing fixed acceptance predicate', t => {
  const f = fixture(t), before = f.state(), reviewText = 'Independent review does not remove the preserved object-coediting predicate.'
  f.write('review.md', reviewText)
  const ev = { ...f.evidence('PPT.coedit', ['human-ai', 'save-cold']), review: { path: 'review.md', sha256: hash(reviewText) } }
  f.reject(/result assertion failed: \/objectCoediting/, 'goals', f.write('review-with-failed-predicate.json', { goals: [{ id: 'PPT', criteria: [
    f.ppt.criteria[0], { ...f.ppt.criteria[1], status: 'verified', evidence: [ev] },
  ] }] }))
  assert.deepEqual(f.state(), before)
})

function layerFixture(t) {
  const f = fixture(t)
  const condition = (id, text, pointer, purpose) => ({
    id, text, status: 'pending', purpose, requires: ['desktop'],
    assertions: [{ kind: 'desktop', pointer, equals: true }], target: f.ppt.criteria[0].target,
  })
  const goals = [1, 2, 3, 4, 5].map(number => ({
    id: 'L' + number, promise: 'Joint user operation ' + number, kind: 'capability', source: 'plan.md',
    status: 'unmet', continuation: { disposition: 'blocked', reason: 'No joint run yet', action: 'Test the actual combined work.' },
    layer: { number, joint: 'combined', benefit: 'gain', include: number === 1 ? ['PPT.preview'] : [] },
    criteria: [condition('combined', 'Edit all regions in one work', '/sameWork', 'capability'),
      condition('gain', 'Avoid repairing the image again', '/noReposition', 'effect')],
  }))
  const seed = goals => f.write('layers.json', { goals, authorizationRef: 'decision.md' })
  const verify = (goal, path) => ({ ...goal, status: 'achieved',
    criteria: goal.criteria.map(c => ({ ...c, status: 'verified', evidence: [{
      ...f.evidence(goal.id + '.' + c.id, ['desktop']), path, sha256: hash(fs.readFileSync(f.root + '/' + path)),
    }] })) })
  return { ...f, condition, goals, seed, verify }
}

test('completed tasks and an effect cannot replace mixed editing on the same work', t => {
  const f = layerFixture(t)
  f.reject(/all five layers/, 'goals', f.seed(f.goals.slice(1)))
  const [first, ...rest] = f.goals
  f.reject(/whole-work and benefit/, 'goals', f.seed([{ ...first, criteria: [
    { ...first.criteria[0], purpose: 'experiment' }, first.criteria[1],
  ] }, ...rest]))
  const gain = f.verify(first, f.write('gain.json', { noReposition: true })).criteria[1]
  f.ok('goals', f.seed([{ ...first, status: 'partial', criteria: [first.criteria[0], gain] }, ...rest]))
  f.ok('task', f.write('leaf.json', { id: 'leaf', status: 'verified', goalRefs: ['L1'], evidence: ['gain.json'] }))
  f.reject(/L1\.combined/, 'closeout', 'stage')
  assert.equal(f.ok('status').currentLayer.number, 1)
  f.reject(/scope change/, 'goals', f.seed([{ id: 'L1', layer: { ...first.layer, include: [] } }]))
})

test('scoped closeout checks the included condition and reports stale siblings without clearing global findings', t => {
  const f = layerFixture(t)
  const [preview, coedit] = f.ppt.criteria
  const old = f.write('old.json', { objectCoediting: true, savedAndColdOpened: true })
  const oldEvidence = { ...f.evidence('PPT.coedit', coedit.requires), path: old, sha256: hash(fs.readFileSync(f.root + '/' + old)) }
  f.ok('goals', f.seed([{ ...f.ppt, status: 'achieved', criteria: [
    { ...preview, status: 'verified', evidence: [f.evidence('PPT.preview')] },
    { ...coedit, status: 'verified', evidence: [oldEvidence] },
  ] }]))
  f.write(old, { changed: true })
  const [first, ...rest] = f.goals
  f.ok('goals', f.seed([f.verify(first, f.write('combined.json', { sameWork: true, noReposition: true })), ...rest]))
  f.write('preview.json', { passed: false })
  f.reject(/PPT\.preview/, 'closeout', 'stage')
  f.write('preview.json', { passed: true, objectCoediting: false, numPassedTests: 2 })
  const before = f.ok('goal-audit', 'stage')
  assert.equal(before.layer.passed, true)
  assert.equal(before.currentLayer.number, 1)
  assert.equal(before.diagnostics[0].ref, 'PPT.coedit')
  const result = f.ok('closeout', 'stage')
  assert.deepEqual(result.closeout.layer, before.layer)
  assert.equal(result.currentLayer.number, 2)
  f.reject(/L2\.combined/, 'closeout', 'stage')
  f.reject(/PPT\.coedit: evidence identity changed/, 'goal-audit')
  f.reject(/PPT\.coedit: evidence identity changed/, 'closeout', 'product')
})

test('manual redelivery does not satisfy the first automatic delivery predicate', t => {
  const f = layerFixture(t)
  const first = f.goals[0]
  first.criteria.push(f.condition('first', 'First automatic delivery', '/first/qualified', 'effect'))
  f.ok('goals', f.seed(f.goals))
  const path = f.write('delivery.json', { sameWork: true, noReposition: true,
    first: { qualified: false }, manual: { qualified: true } })
  f.reject(/result assertion failed: \/first\/qualified/, 'goals', f.seed([f.verify(first, path)]))
  assert.equal(f.state().goals.L1.criteria[2].status, 'pending')
})

test('historical code is version evidence, while fresh source claims and delivered scripts still need their actual bytes', t => {
  const f = fixture(t)
  fs.mkdirSync(path.join(f.root, 'src'))
  fs.mkdirSync(path.join(f.root, 'output'), { recursive: true })
  const code = { path: f.write('src/editor.ts', 'one'), sha256: hash('one') }
  const artifact = { path: f.write('output/player.ts', 'original'), sha256: hash('original') }
  const [preview, edit] = f.ppt.criteria
  const proof = { ...f.evidence('PPT.preview'), subjects: [code, artifact] }
  const accepted = { ...preview, status: 'verified', evidence: [proof], target: [code, artifact] }
  const submit = item => f.write('accepted.json', { goals: [{ id: 'PPT', criteria: [item, edit] }] })
  f.write(code.path, 'two')
  f.reject(/tested subject changed/, 'goals', submit(accepted))
  f.write(code.path, 'one')
  f.ok('goals', submit(accepted))
  f.write(code.path, 'two')
  f.ok('goal-audit')
  f.ok('goals', submit(accepted))
  fs.unlinkSync(path.join(f.root, code.path))
  f.ok('closeout', 'stage')
  assert.deepEqual(f.ok('expand', 'PPT').criteria[0].evidence, [proof])
  f.write(artifact.path, 'different')
  f.reject(/tested subject changed/, 'goal-audit')
})

test('goal updates archive an old proof once and deduplicate ordered subjects by path and tested version', t => {
  const f = fixture(t)
  const [preview, edit] = f.ppt.criteria
  const artifact = preview.target[0]
  fs.mkdirSync(path.join(f.root, 'src'))
  const source = { path: f.write('src/editor.ts', 'v1'), sha256: hash('v1') }
  const proof = { ...f.evidence('PPT.preview'), subjects: [source, artifact, source] }
  const next = { ...proof, subjects: [artifact, { ...source, sha256: hash('v2') }] }
  function submit(evidence, history = {}) {
    const current = { ...preview, status: 'verified', evidence: [evidence], ...history }
    f.ok('goals', f.write('change.json', { goals: [{ id: 'PPT', criteria: [current, edit] }] }))
  }
  submit(proof)
  f.write(source.path, 'v2')
  submit(next)
  const cold = f.state().cold
  const hot = f.state().goals.PPT.criteria[0]
  assert.equal(hot.historicalEvidence, undefined)
  assert.equal(hot.historyRefs.length, 1)
  assert.equal(Array.isArray(hot.evidence[0].subjects), false)
  submit(next, { historicalEvidence: [proof, proof] })
  submit(hot.evidence[0])
  assert.deepEqual(f.state().cold, cold)
  const current = f.ok('expand', 'PPT').criteria[0]
  assert.deepEqual(current.historicalEvidence, [proof])
  assert.deepEqual(current.evidence, [next])
  const file = path.join(path.dirname(f.file), cold.file)
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(lines.filter(([type]) => type === 'subject').length, 3)
  fs.writeFileSync(file, '[]\n')
  f.reject(/archive missing or changed/, 'goal-audit')
})
