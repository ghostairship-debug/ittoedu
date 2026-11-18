import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { app, BrowserWindow } from 'electron'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { registerPrivilegedSchemes } from '../../src/main/protocols'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { captureCreationCandidate, evaluateCreationReview, recoverCreationCandidate, validateCreationDelivery,
  type CreationCandidateCapturePort, type CreationReviewHostEvidence } from '../../src/main/workbench/execution/creationWorkflow'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import { ViewObservationDesktopService } from '../../src/main/workbench/observation/ViewObservationDesktopService'
import { HtmlActionService } from '../../src/main/workbench/observation/HtmlActionService'
import { HtmlActionDesktopPort } from '../../src/main/workbench/observation/HtmlActionDesktopPort'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import type { CreationCandidate, CreationCandidateFile, CreationReviewGate, CreationReviewIntent } from '../../src/shared/workbench/creationWorkflow'
import type { ObservationResult, PreparedTaskSource } from '../../src/shared/workbench/toolPorts'
import type { ToolResult } from '../../src/shared/workbench/tools'
import type { ViewObservationSnapshot } from '../../src/shared/workbench/viewObservation'

registerPrivilegedSchemes()
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const data = <T>(result: ToolResult) => (result as { kind: 'read'; data: T }).data
const sourceRoot = path.resolve('output/creation-remediation-20261111/real-creation/small-creation-Dyn7ds/creation-vOaXtz')
const sourceCopy = path.join(sourceRoot, 'profile/workbench-v2/delegation/copies/41ba8be4d4f8d533deba114fe083205a0250f45ecadd9c77a8ebd11b30721578')

async function main() {
  await app.whenReady()
  const directory = process.argv[2]!, rendererRoot = path.resolve('dist-renderer')
  const sourceManifest = await fs.readFile(path.join(sourceCopy, '__creation_candidate.json'))
  const sealed = JSON.parse(sourceManifest.toString('utf8')) as { candidate: Omit<CreationCandidate, 'schemaVersion' | 'files'>; files: CreationCandidateFile[] }
  const original = sealed.candidate, originalScope = original.scopes[0]!, originalRuntime = original.runtimes![0]!
  const runtimeBytes = await fs.readFile(path.join(sourceCopy, originalRuntime.file))
  const rootRecord = JSON.parse(await fs.readFile(path.join(sourceRoot, 'run-60a549a5-c2ee-4686-afd4-8c6a4ca17019.json'), 'utf8'))
  const originalCall = rootRecord.tools.find((tool: any) => tool.call?.name === 'workflow.candidate'
    && tool.result?.kind === 'read' && tool.result.data?.candidate?.id === original.id)
  assert.ok(originalCall, 'Read the original capture receipt, never a reconstructed production claim')
  const review = originalCall.call.input.review as CreationReviewIntent
  const model = new CourseV10Driver().load(runtimeBytes)
  assert.equal(model.kind, 'course-v10')
  if (model.kind !== 'course-v10') throw new Error('Expected original GLX')
  const frozen: ViewObservationSnapshot = { documentId: originalScope.documentId, epoch: originalScope.epoch, revision: originalScope.revision,
    model, binding: { kind: 'untitled', suggestedName: '原封存候选.glx' }, dirty: false, saving: false,
    recoverable: true, humanEditingBlocked: true, undoDepth: 0, redoDepth: 0 }
  const sourcePrefix = originalScope.files[0]!.split('/').slice(0, 2).join('/') + '/'
  const version = 'document:' + frozen.documentId + ':' + frozen.epoch + ':' + frozen.revision
  const source = (name: string) => 'project:' + frozen.documentId + '#project:' + name.slice(sourcePrefix.length)
  const prepared: PreparedTaskSource[] = []
  for (const name of originalScope.files) {
    const metadata = sealed.files.find(file => file.name === name)!
    const bytes = await fs.readFile(path.join(sourceCopy, name))
    assert.equal(hash(bytes), metadata.digest); assert.equal(bytes.byteLength, metadata.byteLength)
    prepared.push({ name: name.slice(sourcePrefix.length), source: source(name), version, bytes, mimeType: metadata.mimeType,
      modelRole: metadata.modelRole, ...(metadata.moduleBindings ? { moduleBindings: Object.fromEntries(
        Object.entries(metadata.moduleBindings).map(([specifier, binding]) => [specifier, { source: source(binding.name), version }])) } : {}) })
  }
  const server = createServer(async (request, response) => {
    try {
      const filename = path.resolve(rendererRoot, '.' + decodeURIComponent(new URL(request.url ?? '/', 'http://fixture').pathname))
      if (!filename.startsWith(rendererRoot + path.sep)) { response.writeHead(403).end(); return }
      const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' }
      response.setHeader('Content-Type', mime[path.extname(filename)] ?? 'application/octet-stream')
      response.end(await fs.readFile(filename))
    } catch { response.writeHead(404).end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  let forbiddenReads = 0
  const forbidden = async (): Promise<never> => { forbiddenReads++; throw new Error('Frozen review must not read the current editor') }
  const desktop = new ViewObservationDesktopService({ rendererEntryUrl: 'http://127.0.0.1:' + port + '/index.html', snapshot: forbidden })
  await fs.mkdir(path.join(directory, 'images'), { recursive: true })
  const images = new ObservationImageStore(path.join(directory, 'images'))
  const actions = new HtmlActionService({ preview: { automationContext: forbidden, automationContextForDocument: forbidden },
    frames: new HtmlActionDesktopPort(), images, published: desktop })
  const observations = new ViewObservationService({ snapshot: forbidden, currentIdentity: forbidden, captureLive: forbidden,
    captureIsolated: input => desktop.captureIsolated(input), images,
    observeInteractive: input => actions.observePublished(input.runId, { ...input,
      identity: { ...input.identity, projectId: input.projectId } }) })
  const jobsOptions = { directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies') }
  const jobs = new DelegationJobService(jobsOptions), parent = 'navigation-evidence-parent', child = 'navigation-evidence-checker'
  const snapshotJob = 'delegate-navigation-evidence-snapshot'
  const beforeWindows = BrowserWindow.getAllWindows().length
  const receipts: CreationReviewHostEvidence['receipts'] = []
  try {
    let initial: ObservationResult | undefined
    const prepareTarget: CreationCandidateCapturePort['prepareTarget'] = async target => {
      assert.equal(target.path, originalScope.path)
      return { context: { documentId: frozen.documentId, epoch: frozen.epoch, revision: frozen.revision,
        path: originalScope.path, target: originalScope.target }, sources: prepared, snapshot: frozen }
    }
    const captured = await captureCreationCandidate({ ...originalCall.call.input,
      producer: original.producer + ':navigation-evidence-regression' }, {
      prepareTarget,
      evidence: async scopes => {
        const scope = scopes[0]!
        initial = await observations.observeFrozen({ runId: parent, requestId: 'initial-capture', snapshot: frozen,
          locationId: originalRuntime.locationId })
        const image = await observations.readResource({ runId: parent, resourceId: initial.image.resourceId })
        await fs.writeFile(path.join(directory, 'initial-collapsed.png'), image.bytes)
        return { sources: [{ name: 'evidence/initial.png', source: 'navigation-initial-pixels', version: scope.version,
          mimeType: image.mimeType, modelRole: 'asset', bytes: image.bytes }],
        evidence: [{ kind: 'visual', scope: scope.path, scopeVersion: scope.version, file: 'evidence/initial.png' }],
        observations: [{ scope: scope.path, observation: initial }] }
      },
      seal: async sources => {
        await jobs.startSnapshot({ runId: parent, taskId: snapshotJob, jobId: snapshotJob, sources })
        const result = await jobs.wait(parent, snapshotJob, 10000)
        assert.equal(result.status, 'ready')
        return result.artifacts.map(file => ({ ...file, source: delegationArtifactSource(snapshotJob, file.name) }))
      },
    })
    const candidate = data<{ candidate: CreationCandidate; reviewReady: boolean }>(captured).candidate
    assert.equal(candidate.scopes[0]!.version, originalScope.version, 'Original source closure and interpretation remain identical')
    assert.equal(data<{ reviewReady: boolean }>(captured).reviewReady, true)
    assert.equal(candidate.necessary!.verdict, 'unverified')
    assert.equal(candidate.necessary!.assessments.find(item => item.conditionId === 'slide1-title')!.verdict, 'pass')
    assert.equal(candidate.necessary!.assessments.find(item => item.conditionId === 'slide1-navigation')!.verdict, 'unverified')
    assert.deepEqual(initial!.navigation!.formalBindings, [])
    const candidateBefore = JSON.stringify(candidate)
    const runtime = candidate.runtimes![0]!
    const frozenCandidate = { candidateId: candidate.id, scope: runtime.scope, scopeVersion: runtime.scopeVersion }
    const record = async (callId: string, tool: 'view.observe' | 'view.click', observation: ObservationResult) => {
      receipts.push({ callId, tool, result: { kind: 'read', data: structuredClone(observation) } })
      await fs.writeFile(path.join(directory, 'checker-journal.json'), JSON.stringify(receipts, null, 2))
      return observation
    }
    const observe = async (callId: string) => record(callId, 'view.observe', await observations.observeFrozen({
      runId: child, requestId: callId, snapshot: frozen, frozenCandidate, locationId: runtime.locationId }))
    let current = await observe('observe-original')
    const click = async (callId: string, label: string) => {
      const matches = current.elements?.filter(element => element.label === label && (element.tag === 'button' || element.role === 'button')) ?? []
      assert.equal(matches.length, 1, 'Observed author button: ' + label + '; actual: ' + JSON.stringify(current.elements))
      current = await record(callId, 'view.click', await actions.clickPublished(child, { operationId: callId, handle: matches[0]!.handle }))
      assert.equal(current.actionReceipt?.application, 'applied'); assert.equal(current.actionReceipt?.observation, 'complete')
      return current
    }
    await click('expand-author-console', '展开全局控制台')
    current = await observe('observe-expanded-original')
    assert.ok(current.navigation!.formalBindings.length >= 5)
    assert.deepEqual(current.navigation!.hostFallback.supplements, [])
    await fs.writeFile(path.join(directory, 'expanded-author-console.png'), (await actions.readResource(child, current.image.resourceId)).bytes)
    const first = current.identity.locationId
    const next = await click('author-next', '下一场景')
    assert.notEqual(next.identity.locationId, first)
    const second = next.identity.locationId
    assert.equal((await click('author-previous', '上一场景')).identity.locationId, first)
    await click('author-directory', '场景目录')
    await fs.writeFile(path.join(directory, 'author-directory.png'), (await actions.readResource(child, current.image.resourceId)).bytes)
    const secondTitle = model.project.instances[second]!.name
    assert.ok(secondTitle)
    assert.equal((await click('author-directory-choice', secondTitle)).identity.locationId, second)
    assert.equal((await click('author-return', '上一场景')).identity.locationId, first)
    const proof: CreationReviewHostEvidence = { candidateId: candidate.id, jobId: 'delegate-navigation-evidence-checker',
      childRunId: child, childStatus: 'completed', receipts }
    // This fixed judgment exercises the host consumer; it is not a model's
    // semantic assessment or a claim that the original classroom sample passed.
    const report = { candidateId: candidate.id, assessments: review.checks!.map(check => ({ check, verdict: 'pass', issues: [] })) }
    const reply: ToolResult = { kind: 'read', data: { jobId: proof.jobId, snapshot: { jobId: proof.jobId, childRunId: child,
      executionKind: 'native', status: 'ready', terminal: true, candidateComplete: true, summary: JSON.stringify(report) } } }
    const gate = evaluateCreationReview({ candidate, reply, review, attempt: 0 }, proof)
    assert.equal(data<CreationReviewGate>(gate).next, 'accept', JSON.stringify(gate))
    assert.equal(data<CreationReviewGate>(gate).necessary!.observations.length, 1)
    const delivery = await validateCreationDelivery({ project: candidate.project,
      units: [{ name: '原P1导航补证', attempts: [{ candidate: 'candidate', check: 'check' }] }] }, {
      status: () => 'succeeded', output: id => id === 'candidate' ? captured : gate,
      currentScopes: async () => candidate.scopes,
    })
    assert.equal(data<{ status: string }>(delivery).status, 'ready-to-save')
    assert.equal(JSON.stringify(candidate), candidateBefore)
    const cold = new DelegationJobService(jobsOptions)
    const manifest = await cold.readArtifact(parent, snapshotJob, '__creation_candidate.json')
    const coldState = await cold.status(parent, snapshotJob)
    const recovered = recoverCreationCandidate(new Uint8Array(manifest.bytes), coldState.artifacts.map(file => ({
      ...file, source: delegationArtifactSource(snapshotJob, file.name) })), review)
    assert.deepEqual(recovered, captured, 'Cold recovery does not rewrite the original unknown condition')
    assert.equal(hash(await fs.readFile(path.join(sourceCopy, '__creation_candidate.json'))), hash(sourceManifest))
    assert.equal(hash(await fs.readFile(path.join(sourceCopy, originalRuntime.file))), hash(runtimeBytes))
    assert.equal(forbiddenReads, 0)
    await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify({ status: 'FROZEN_NAVIGATION_EVIDENCE_OK',
      originalCandidateId: original.id, originalRevision: frozen.revision, originalScopeVersion: originalScope.version,
      originalManifestSha256: hash(sourceManifest), originalRuntimeSha256: hash(runtimeBytes),
      initial, captured, candidate, review, reply, proof, gate, delivery, forbiddenReads, modelRequests: 0,
      actualActions: receipts.filter(receipt => receipt.tool === 'view.click').length, candidateUnchanged: true,
      originalFilesUnchanged: true, coldCandidateUnchanged: true, beforeWindows }, null, 2))
  } finally {
    actions.dispose(); desktop.dispose()
    await observations.stopRun(parent); await observations.stopRun(child)
    await new Promise<void>(resolve => server.close(() => resolve()))
    await fs.writeFile(path.join(directory, 'cleanup.json'), JSON.stringify({ beforeWindows, afterWindows: BrowserWindow.getAllWindows().length }))
  }
}
main().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
