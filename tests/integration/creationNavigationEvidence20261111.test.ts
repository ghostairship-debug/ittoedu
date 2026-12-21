// @vitest-environment node
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { observationElectronBuild, prepareObservationElectron } from '../helpers/observationElectronBuild'
import { beforeAll, expect, it } from 'vitest'
import { build as buildRenderer } from 'vite'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { captureCreationCandidate, currentCreationScopes, evaluateCreationReview, validateCreationDelivery,
  type CreationReviewHostEvidence } from '../../src/main/workbench/execution/creationWorkflow'
import type { CreationCandidate, CreationReviewGate, CreationReviewIntent } from '../../src/shared/workbench/creationWorkflow'
import type { ObservationResult } from '../../src/shared/workbench/toolPorts'
import type { ToolResult } from '../../src/shared/workbench/tools'

const data = <T>(result: unknown): T => (result as { data: T }).data
interface EvidenceBundle {
  status: string; originalRevision: number; originalFilesUnchanged: boolean; candidateUnchanged: boolean; coldCandidateUnchanged: boolean
  forbiddenReads: number; modelRequests: number; actualActions: number; originalScopeVersion: string
  initial: ObservationResult; candidate: CreationCandidate; review: CreationReviewIntent; reply: ToolResult
  proof: CreationReviewHostEvidence; gate: ToolResult; delivery: ToolResult
}
let directory: string, actual: EvidenceBundle
beforeAll(async () => {
  const root = path.join(process.env.AI_SCRATCH ?? path.join(process.cwd(), 'output'), 'navigation-evidence')
  await fs.mkdir(root, { recursive: true })
  directory = await fs.mkdtemp(path.join(root, 'run-'))
  await prepareObservationElectron(directory)
  const renderer = path.join(directory, 'dist-renderer')
  if (process.env.VIEW_TRANSITION_RENDERER_DIR) await fs.symlink(process.env.VIEW_TRANSITION_RENDERER_DIR, renderer, 'junction')
  else await buildRenderer({ configFile: false, logLevel: 'error', base: './', publicDir: false, cacheDir: path.join(directory, 'vite-cache'),
    build: { outDir: renderer, rollupOptions: { input: path.resolve('observation.html') } } })
  const entry = path.join(directory, 'main.cjs')
  await build({ entryPoints: ['tests/fixtures/creationNavigationEvidence20261111.ts'], outfile: entry,
    ...observationElectronBuild })
  const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_PATH: path.resolve('node_modules') }; delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(path.resolve('node_modules/electron/dist/electron.exe'), [entry, directory,
      '--user-data-dir=' + path.join(directory, 'profile')], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const timer = setTimeout(() => { output += '\nFixture deadline exceeded'; child.kill() }, 75000)
    child.stdout.on('data', value => { output += value }); child.stderr.on('data', value => { output += value })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => { clearTimeout(timer); resolve({ code, output }) })
  })
  await fs.writeFile(path.join(directory, 'process.log'), result.output)
  await fs.writeFile(path.join(root, 'latest.json'), JSON.stringify({ directory, ...result }, null, 2))
  expect(result.code, directory + '\n' + result.output).toBe(0)
  actual = JSON.parse(await fs.readFile(path.join(directory, 'result.json'), 'utf8'))
}, 90000)

const evaluate = (proof = actual.proof, reply = actual.reply, attempt = 0) =>
  data<CreationReviewGate>(evaluateCreationReview({ candidate: actual.candidate, review: actual.review, reply, attempt }, proof))
function blockingReply(scope: string) {
  const reply = structuredClone(actual.reply), snapshot = data<{ snapshot: { summary: string } }>(reply).snapshot
  const report = JSON.parse(snapshot.summary)
  const interaction = report.assessments.find((item: any) => item.check === 'interaction')
  interaction.verdict = 'blocking'; interaction.issues = [{ severity: 'blocking', scope, description: '原动作已明确失败。' }]
  snapshot.summary = JSON.stringify(report)
  return reply
}
function failureReceipt(unknown = false): CreationReviewHostEvidence['receipts'][number] {
  const runtime = actual.candidate.runtimes![0]!
  return { callId: unknown ? 'unknown-action' : 'known-failure', tool: 'view.click', result: { kind: 'error',
    code: unknown ? 'view-action-outcome-unknown' : 'view-input-value-mismatch', message: 'deterministic negative receipt',
    data: { frozenCandidate: { candidateId: actual.candidate.id, scope: runtime.scope, scopeVersion: runtime.scopeVersion },
      actionReceipt: { dispatch: 'dispatched', application: unknown ? 'unknown' : 'applied',
        goal: unknown ? 'unverified' : 'mismatch', observation: 'not_requested' } } } }
}

it('uses a sealed GLX v2 author console through actual observation/click services and consumes the original same-version evidence', async () => {
  expect(actual).toMatchObject({ status: 'FROZEN_NAVIGATION_EVIDENCE_OK', originalRevision: 1,
    originalFilesUnchanged: true, candidateUnchanged: true, coldCandidateUnchanged: true, forbiddenReads: 0, modelRequests: 0, actualActions: 6 })
  expect(actual.initial.navigation?.formalBindings).toEqual([])
  expect(actual.candidate.scopes[0]!.version).toBe(actual.originalScopeVersion)
  expect(actual.candidate.necessary?.verdict).toBe('unverified')
  expect(data<CreationReviewGate>(actual.gate)).toMatchObject({ verdict: 'pass', next: 'accept',
    necessary: { observations: [{ conditionId: 'slide1-navigation', scope: actual.candidate.scopes[0]!.path,
      scopeVersion: actual.originalScopeVersion, callId: expect.any(String) }] } })
  expect(data<{ status: string; quality: string }>(actual.delivery)).toMatchObject({ status: 'ready-to-save', quality: 'necessary-conditions-passed' })
  const cleanup = JSON.parse(await fs.readFile(path.join(directory, 'cleanup.json'), 'utf8'))
  expect(cleanup.afterWindows).toBe(cleanup.beforeWindows)
})

it('does not accept self-report, observation without actions, another owner, live revision, scope version or navigation destination', () => {
  const before = JSON.stringify(actual.candidate)
  expect(data<CreationReviewGate>(evaluateCreationReview({ candidate: actual.candidate, review: actual.review, reply: actual.reply, attempt: 0 })))
    .toMatchObject({ verdict: 'unverified', next: 'stop' })
  const variants: Array<(proof: CreationReviewHostEvidence) => void> = [
    proof => { proof.childRunId = 'another-child' },
    proof => { proof.jobId = 'another-job' },
    proof => { proof.receipts = proof.receipts.filter(receipt => receipt.tool === 'view.observe') },
    proof => { data<ObservationResult>(proof.receipts[0]!.result).identity.revision += 3 },
    proof => { data<ObservationResult>(proof.receipts[0]!.result).source = 'live' },
    proof => { data<ObservationResult>(proof.receipts[0]!.result).frozenCandidate!.scopeVersion = 'sha256:' + '0'.repeat(64) },
    proof => { for (const receipt of proof.receipts) {
      if (receipt.tool === 'view.observe') continue
      data<ObservationResult>(receipt.result).identity.locationId = 'another-scope-destination'
    }
    proof.receipts = proof.receipts.filter(receipt => receipt.callId !== 'observe-expanded-original') },
  ]
  for (const mutate of variants) {
    const proof = structuredClone(actual.proof); mutate(proof)
    expect(evaluate(proof)).toMatchObject({ verdict: 'unverified', next: 'stop' })
  }
  expect(JSON.stringify(actual.candidate)).toBe(before)
})

it('preserves known failures even beside successful actions and keeps unknown actions stopped without another repair', () => {
  const known = structuredClone(actual.proof); known.receipts.push(failureReceipt())
  expect(evaluate(known)).toMatchObject({ verdict: 'unverified', next: 'stop', reason: expect.stringContaining('已知失败') })
  const reply = blockingReply(actual.candidate.scopes[0]!.path)
  expect(evaluate(known, reply)).toMatchObject({ verdict: 'blocking', next: 'repair' })
  expect(evaluate(known, reply, 1)).toMatchObject({ verdict: 'blocking', next: 'stop' })
  const unknown = structuredClone(actual.proof); unknown.receipts.push(failureReceipt(true))
  for (const result of [actual.reply, reply]) expect(evaluate(unknown, result)).toMatchObject({ verdict: 'unverified', next: 'stop' })
})

it('retains an actual mechanical blocker when an interactive report claims pass', () => {
  const candidate = structuredClone(actual.candidate), title = candidate.necessary!.assessments.find(item => item.conditionId === 'slide1-title')!
  // A host-observed clipping failure is a deterministic negative carrier here;
  // the separate rendering regressions exercise the real clipped DOM geometry.
  title.verdict = 'blocking'; title.evidence = '真实渲染的必需文字被裁切：一场雨之后'
  candidate.necessary!.verdict = 'blocking'
  candidate.necessary!.issues.unshift({ severity: 'blocking', scope: title.scope, description: title.evidence })
  const result = data<CreationReviewGate>(evaluateCreationReview({ candidate, review: actual.review, reply: actual.reply, attempt: 0 }, actual.proof))
  expect(result).toMatchObject({ verdict: 'blocking', next: 'repair', repairTarget: { paths: [title.scope] } })
  expect(result).not.toHaveProperty('necessary'); expect(result).not.toHaveProperty('hostReview')
})

it('supplements only the evidenced scope, retains the other unknown, and rejects a forged passing resolution', async () => {
  const root = path.join(directory, 'scope-boundary'), host = new DocumentHostService(path.join(root, 'documents'))
  const ids = ['first', 'second']
  const opened = await host.createGlx(glxObservationFixture('scope evidence', ids).snapshot.model)
  const runId = 'scope-boundary-parent'
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }] })
  try {
    const session = host.registry.get(opened.documentId)
    const editor = createGlxProjectSession(session, { actor: 'human', operationId: 'author-scopes' })
    const draft = editor.snapshot()
    const paths = draft.deck.pages.map(page => page.path)
    for (const path of paths) draft.files[path] = '<p>本范围</p>'
    await editor.commit(draft, editor.revision)
    const commits = [session.lookupOperation('author-scopes')]
    const snapshot = host.registry.get(opened.documentId).read()
    const projectHandle = await host.tools.issueTarget(runId, opened.documentId, { kind: 'document' })
    const review: CreationReviewIntent = { criteria: '两页作者导航都应有同版证据。', checks: ['interaction'], maxRepairs: 0 }
    const contexts = new Map(await Promise.all(paths.map(async path =>
      [path, await host.tools.taskTargetContext(runId, { project: projectHandle, path })] as const)))
    const readTargets = async () => {
      const pages = await host.tools.readCreationTargets(runId, contexts)
      return async (target: { path: string }) => pages.find(page => page.context.path === target.path)!
    }
    const captured = await captureCreationCandidate({ storage: 'document', project: projectHandle, paths, producer: 'scope-producer', review,
      requirements: { ...review, conditions: [{ id: 'nav', description: '本页作者导航', kind: 'author-navigation', actions: ['previous', 'next', 'directory'] }] },
      production: { kind: 'read', data: { jobId: 'delegate-scope-snapshot', status: 'ready', terminal: true, candidateComplete: true,
        documentDelivery: { documentId: opened.documentId, epoch: snapshot.epoch, revision: snapshot.revision, status: 'committed',
          targets: ids.map(surfaceId => ({ kind: 'course-surface', surfaceId })), commits } } },
    }, { prepareTarget: await readTargets(), seal: async () => { throw new Error('Formal review uses the authorized document pages') } })
    const candidate = data<{ candidate: CreationCandidate }>(captured).candidate
    expect(candidate).toMatchObject({ storage: 'document', scopes: paths.map(path => ({ storage: 'document', path, files: [] })) })
    expect(data<{ reviewReady: boolean }>(captured).reviewReady).toBe(true)
    // Deterministic trusted-port facts exercise scope consumption; the first
    // test above supplies the actual Chromium navigation evidence independently.
    const observed = (index: number, action = false): CreationReviewHostEvidence['receipts'][number] => {
      const runtime = candidate.runtimes![index]!
      return { callId: 'scope-' + index + (action ? '-action' : '-observe'), tool: action ? 'view.click' : 'view.observe', result: { kind: 'read', data: {
        source: 'isolated-published', frozenCandidate: { candidateId: candidate.id, scope: runtime.scope, scopeVersion: runtime.scopeVersion },
        identity: { documentId: runtime.documentId, epoch: runtime.epoch, revision: runtime.revision, locationId: runtime.locationId },
        image: { resourceId: 'scope-image-' + index, mimeType: 'image/png' },
        navigation: { source: 'live-formal-bindings', locationId: runtime.locationId, formalBindings: action
          ? [{ type: 'scene.previous' }, { type: 'scene.next' }, { type: 'scene.open-picker' }] : [],
        hostFallback: { policy: 'auto', supplements: [] }, journeyEvidence: 'unverified' },
        ...(action ? { actionReceipt: { dispatch: 'dispatched', application: 'applied', goal: 'unverified', observation: 'complete' } } : {}),
      } } }
    }
    const proof: CreationReviewHostEvidence = { candidateId: candidate.id, jobId: 'scope-checker', childRunId: 'scope-child',
      childStatus: 'completed', receipts: [observed(0), observed(1), observed(0, true)] }
    const reply: ToolResult = { kind: 'read', data: { jobId: proof.jobId, snapshot: { jobId: proof.jobId, childRunId: proof.childRunId,
      executionKind: 'native', status: 'ready', terminal: true, candidateComplete: true,
      summary: JSON.stringify({ candidateId: candidate.id, assessments: [{ check: 'interaction', verdict: 'pass', issues: [] }] }) } } }
    const gate = evaluateCreationReview({ candidate, review, reply, attempt: 0 }, proof)
    expect(data<CreationReviewGate>(gate)).toMatchObject({ verdict: 'unverified', next: 'stop',
      necessary: { assessments: [{ scope: paths[0], verdict: 'pass' }, { scope: paths[1], verdict: 'unverified' }] } })
    const deliver = (check: ToolResult) => validateCreationDelivery({ project: projectHandle,
      units: [{ name: '两页', attempts: [{ candidate: 'candidate', check: 'check' }] }] }, {
      status: () => 'succeeded', output: id => id === 'candidate' ? captured : check,
      currentScopes: async () => currentCreationScopes({ project: projectHandle, paths }, await readTargets()),
    })
    await expect(deliver(gate)).rejects.toMatchObject({ code: 'creation-review-unverified', message: expect.stringContaining(paths[1]!) })
    const forged = structuredClone(gate)
    Object.assign(data<CreationReviewGate>(forged), { verdict: 'pass', next: 'accept' })
    await expect(deliver(forged)).rejects.toMatchObject({ code: 'creation-review-unverified' })
    proof.receipts.push(observed(1, true))
    const complete = evaluateCreationReview({ candidate, review, reply, attempt: 0 }, proof)
    expect(data<CreationReviewGate>(complete).next).toBe('accept')
    expect(data<{ status: string }>(await deliver(complete)).status).toBe('ready-to-save')
    expect(candidate.necessary?.assessments.every(item => item.verdict === 'unverified')).toBe(true)
    await fs.writeFile(path.join(root, 'result.json'), JSON.stringify({ partial: gate, complete, originalCandidate: candidate }, null, 2))
  } finally {
    await host.tools.stop(runId); await host.settleSaveObservations()
    await host.operate({ type: 'close', documentId: opened.documentId, discardDirty: true })
  }
}, 20000)
