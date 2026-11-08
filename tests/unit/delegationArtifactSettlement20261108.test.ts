// @vitest-environment node
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ToolResult } from '../../src/shared/workbench/tools'

// These tests settle only the named job's unread-artifact condition. They never
// turn adoption into a quality/save guarantee or assert that the run is done.
const job = 'delegate-content-one', foreignJob = 'delegate-content-other', artifactName = 'cards/first panel.html'
const source = delegationArtifactSource(job, artifactName), foreignSource = delegationArtifactSource(foreignJob, artifactName)
const read = (data: unknown): ToolResult => ({ kind: 'read', data })
const tool = (name: string, input: unknown, result: ToolResult, index: number): ExecutionToolRecord => ({
  callId: 'call-' + index, providerCallId: 'provider-' + index, requestId: 'request-' + index,
  call: { name, input }, state: 'returned', result, receiptTime: index + 1,
})
const run = (...tools: ExecutionToolRecord[]): ExecutionRunRecord => ({
  schemaVersion: 1, runId: 'parent-run', version: 1, status: 'running', createdAt: 1, updatedAt: 9,
  input: { conversationId: 'conversation', taskId: 'task', instruction: '采用子任务局部内容并继续编辑',
    selection: {} as ExecutionRunRecord['input']['selection'], documents: [] },
  messages: [], initialMessageCount: 0, requests: [], tools,
})
const pending = () => [
  tool('delegate.agent', { goal: '制作一个局部内容', outputs: [artifactName] }, read({ job, status: 'running' }), 0),
  tool('job.wait', { job }, read({ kind: 'delegation', jobId: job, status: 'ready', terminal: true,
    artifacts: [{ name: artifactName, source }] }), 1),
]
type Commit = 'committed' | 'unchanged' | 'not_committed' | 'unknown'
const receiptData = (commit: Commit, extra: Record<string, unknown> = {}) => ({ commit, usability: 'unverified', delivery: 'not_requested',
  diagnostics: [], insertedIds: commit === 'committed' ? ['created-content'] : [],
  ...(['committed', 'unchanged'].includes(commit) ? { receipt: { status: commit === 'committed' ? 'applied' : 'unchanged',
    documentId: 'lesson', operationId: 'actual-content-operation', beforeRevision: 0, revision: commit === 'committed' ? 1 : 0, persistence: 'recoverable' } } : {}),
  ...extra })
const applied = (input: unknown, commit: Commit = 'committed', extra: Record<string, unknown> = {}) =>
  tool('project.apply', input, read(receiptData(commit, extra)), 2)
const evidenceDirectory = (() => {
  const requested = process.env.GUOLING_DELEGATION_SETTLEMENT_EVIDENCE_DIR?.trim()
  if (requested) { mkdirSync(resolve(requested), { recursive: true }); return resolve(requested) }
  const base = resolve('output/creation-followup-20261108'); mkdirSync(base, { recursive: true })
  return mkdtempSync(join(base, 'delegation-settlement-unit-'))
})()
function audit(filename: string) {
  const cases: unknown[] = []
  return (label: string, extra: ExecutionToolRecord[], shouldRemain: boolean) => {
    const record = run(...pending(), ...extra), issues = executionCompletionIssues(record)
    const matching = issues.filter(issue => issue.kind === 'delegation' && issue.job === job)
    cases.push({ label, expectedJobConditionRemains: shouldRemain, input: record, jobIssues: matching, allIssues: issues })
    writeFileSync(join(evidenceDirectory, filename + '.json'), JSON.stringify({ phase: process.env.GUOLING_DELEGATION_SETTLEMENT_PHASE ?? 'unspecified',
      job, source, scope: 'Only this job condition is asserted; all other completion/quality issues remain independent.', cases }, null, 2) + '\n', 'utf8')
    expect.soft(matching, label).toHaveLength(shouldRemain ? 1 : 0)
  }
}

it('settles same-job direct committed or unchanged from adoption without delegate.read even when usability is unverified', () => {
  const check = audit('direct-adoption')
  check('ready alone still needs artifact consumption', [], true)
  for (const commit of ['committed', 'unchanged'] as const) {
    check(commit, [applied({ path: 'pages/01-新页.json', intent: 'insert', from: source }, commit)], false)
  }
})

it('settles only an actual same-job artifact.save written receipt', () => {
  const check = audit('artifact-save')
  const saved = (owner: string, status: string) => tool('artifact.save', { source: delegationArtifactSource(owner, artifactName), destination: 'candidate.html' },
    read({ status, sourceKind: 'delegation', sourceId: owner + '@' + artifactName, path: 'C:/fixture/candidate.html', version: 'owner-version' }), 2)
  check('same job written', [saved(job, 'written')], false)
  check('foreign job written', [saved(foreignJob, 'written')], true)
  check('same job rejected', [saved(job, 'rejected')], true)
  check('same job unknown', [saved(job, 'unknown')], true)
})

it('keeps the job condition for foreign, rejected, unknown or unused source strings', () => {
  const check = audit('unadopted-sources')
  check('foreign job committed', [applied({ path: 'pages/01-新页.json', intent: 'insert', from: foreignSource })], true)
  for (const commit of ['not_committed', 'unknown'] as const) {
    check(commit, [applied({ path: 'pages/01-新页.json', intent: 'insert', from: source }, commit)], true)
  }
  check('URI merely inside authored content', [applied({ path: 'pages/01-新页.json', intent: 'insert', content: '<p>' + source + '</p>' })], true)
  check('URI merely inside result metadata', [applied({ path: 'pages/01-新页.json', intent: 'insert', content: '<p>Other content</p>' }, 'committed', { note: source })], true)
})

it('matches operations from to its own child commit instead of borrowing a successful sibling in a partial batch', () => {
  const check = audit('operations')
  const input = { operations: [
    { path: 'pages/01-新页.json', intent: 'insert', from: source },
    { path: 'pages/02-其他页.json', intent: 'insert', from: foreignSource },
  ] }
  for (const ownCommit of ['not_committed', 'unknown', 'committed', 'unchanged'] as const) {
    const operations = [read({ ...receiptData(ownCommit), operationIndex: 0 }), read({ ...receiptData('committed'), operationIndex: 1 })]
    check('own child ' + ownCommit, [applied(input, 'committed', { usability: 'partial', operations })], !['committed', 'unchanged'].includes(ownCommit))
  }
})

it('matches page from through targets and contents surface identity across empty and foreign pages', () => {
  const check = audit('pages')
  const input = { path: 'pages', intent: 'surface.add', pages: [
    { kind: 'slide', title: 'Empty' }, { kind: 'slide', title: 'Foreign', from: foreignSource }, { kind: 'slide', title: 'Owned', from: source },
  ] }
  const targets = [{ surfaceId: 'empty-surface' }, { surfaceId: 'foreign-surface' }, { surfaceId: 'own-surface' }]
  const foreign = { surfaceId: 'foreign-surface', ...receiptData('committed') }
  for (const ownCommit of ['not_committed', 'unknown', 'committed', 'unchanged'] as const) {
    // Contents intentionally differs from target/page order: identity, not a
    // filtered index or a committed foreign sibling, must prove adoption.
    const contents = [{ surfaceId: 'own-surface', ...receiptData(ownCommit) }, foreign]
    check('own page ' + ownCommit, [applied(input, 'committed', { usability: 'partial', targets, contents })], !['committed', 'unchanged'].includes(ownCommit))
  }
  check('targets alone do not prove content adoption', [applied(input, 'committed', { targets })], true)
  check('foreign contents alone do not prove own page adoption', [applied(input, 'committed', { targets, contents: [foreign] })], true)
})

it('retains the existing same-job verified delegate.read contract without accepting an unverified or foreign read', () => {
  const check = audit('verified-read')
  const readArtifact = (owner: string, verifiedBytes: boolean) => tool('delegate.read', { job: owner, name: artifactName },
    read({ status: 'read', job: owner, name: artifactName, verifiedBytes }), 2)
  check('foreign verified read', [readArtifact(foreignJob, true)], true)
  check('own unverified read', [readArtifact(job, false)], true)
  check('own verified read', [readArtifact(job, true)], false)
})
