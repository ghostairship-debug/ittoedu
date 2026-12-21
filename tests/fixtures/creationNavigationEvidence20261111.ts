import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { app, BrowserWindow } from 'electron'
import { GlxV2Driver } from '../../src/core/drivers/GlxV2Driver'
import { createGlxKey } from '../../src/core/glx/container'
import { GlxWorkspace } from '../../src/core/glx/workspace'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { freezeGlxPage, glxWorkflowPage } from '../../src/core/tools/GlxWorkflowScope'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { registerPrivilegedSchemes } from '../../src/main/protocols'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { currentCreationScopes, captureCreationCandidate, evaluateCreationReview, recoverCreationCandidate, validateCreationDelivery,
  type CreationCandidateCapturePort, type CreationReviewHostEvidence } from '../../src/main/workbench/execution/creationWorkflow'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import { ViewObservationDesktopService } from '../../src/main/workbench/observation/ViewObservationDesktopService'
import { HtmlActionService } from '../../src/main/workbench/observation/HtmlActionService'
import { HtmlActionDesktopPort } from '../../src/main/workbench/observation/HtmlActionDesktopPort'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import type { CreationCandidate, CreationReviewGate, CreationReviewIntent } from '../../src/shared/workbench/creationWorkflow'
import type { ObservationResult } from '../../src/shared/workbench/toolPorts'
import type { ToolResult } from '../../src/shared/workbench/tools'
import type { ViewObservationSnapshot } from '../../src/shared/workbench/viewObservation'

registerPrivilegedSchemes()
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const data = <T>(result: ToolResult) => (result as { kind: 'read'; data: T }).data
async function main() {
  await app.whenReady()
  const directory = process.argv[2]!, rendererRoot = path.join(directory, 'dist-renderer')
  const review: CreationReviewIntent = { criteria: '原页的上一页、下一页和目录可以操作。', checks: ['interaction'], maxRepairs: 1 }
  const driver = new GlxV2Driver(await createGlxKey(), new GlxWorkspace(directory))
  const { snapshot } = glxObservationFixture('雨后观察', ['opening', 'rain', 'record'])
  const session = await DocumentSession.create({ ...snapshot, saved: false }, driver,
    { async append() {}, async save() { throw new Error('No live save') } })
  const editor = createGlxProjectSession(session, { actor: 'human', operationId: 'author-navigation' })
  const draft = editor.snapshot()
  draft.files['rain.html'] = `<!doctype html><h1>一场雨之后</h1>
    <button onclick="document.querySelector('nav').hidden=false">展开全局控制台</button>
    <button style="position:absolute;left:20px;top:250px" data-jump="record">原件内遮挡</button>
    <div style="position:absolute;left:20px;top:250px;width:160px;height:50px;background:white"></div>
    <button style="position:absolute;left:250px;top:250px" data-jump="opening">画布块遮挡</button>
    <nav hidden><button data-jump="opening">上一场景</button>
      <button data-jump="record">下一场景</button>
      <details><summary>场景目录</summary>
        <button data-jump="opening">导入</button>
        <button data-jump="record">雨后记录</button>
      </details>
    </nav>`
  draft.files['record.html'] = '<button data-jump="rain">上一场景</button>'
  draft.files['cover.html'] = '<body style="background:white"></body>'
  draft.canvas.blocks.push({ id: 'cover', path: 'cover.html', pageId: 'rain', shared: true,
    frame: { x: 250, y: 250, w: 160, h: 50, z: 1 } })
  await editor.commit(draft, editor.revision)
  const commit = session.lookupOperation('author-navigation')
  const frozen = session.read() as ViewObservationSnapshot
  const { documentId, epoch, revision } = frozen
  const entry = 'rain.html'
  const prepareTarget: CreationCandidateCapturePort['prepareTarget'] = async target => {
    assert.equal(target.path, entry)
    const { context } = glxWorkflowPage(frozen, entry)
    const { sources } = freezeGlxPage(frozen, context, [])
    // Seal an independent runtime artifact so recovery never needs the editor.
    const { storage: _storage, ...detached } = context
    return { context: detached, sources, glx: { snapshot: frozen, driver } }
  }
  const input = { project: documentId, paths: [entry], producer: 'navigation-evidence-regression', review,
    production: { kind: 'read', data: { status: 'ready', candidateComplete: true, documentDelivery: {
      documentId, epoch, revision, status: 'committed', commits: [commit], target: { kind: 'course-surface', surfaceId: 'rain' },
    } } } }
  const [originalScope] = await currentCreationScopes(input, prepareTarget)
  assert.ok(originalScope)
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
    const captured = await captureCreationCandidate({ ...input, requirements: { ...review, conditions: [
      { id: 'slide1-title', kind: 'visible-text', description: '标题可见', text: '一场雨之后' },
      { id: 'slide1-navigation', kind: 'author-navigation', description: '作者导航', actions: ['previous', 'next', 'directory'] },
    ] } }, {
      prepareTarget,
      evidence: async scopes => {
        const scope = scopes[0]!
        initial = await observations.observeFrozen({ runId: parent, requestId: 'initial-capture', snapshot: frozen,
          locationId: 'rain' })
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
    const sourceManifest = (await jobs.readArtifact(parent, snapshotJob, '__creation_candidate.json')).bytes
    const runtimeBytes = (await jobs.readArtifact(parent, snapshotJob, runtime.file)).bytes
    const reopened: ViewObservationSnapshot = { ...frozen, model: await driver.load(runtimeBytes) }
    const frozenCandidate = { candidateId: candidate.id, scope: runtime.scope, scopeVersion: runtime.scopeVersion }
    const record = async (callId: string, tool: 'view.observe' | 'view.click', observation: ObservationResult) => {
      receipts.push({ callId, tool, result: { kind: 'read', data: structuredClone(observation) } })
      await fs.writeFile(path.join(directory, 'checker-journal.json'), JSON.stringify(receipts, null, 2))
      return observation
    }
    const observe = async (callId: string) => record(callId, 'view.observe', await observations.observeFrozen({
      runId: child, requestId: callId, snapshot: reopened, frozenCandidate, locationId: runtime.locationId }))
    let current = await observe('observe-original')
    const click = async (callId: string, label: string) => {
      const matches = current.elements?.filter(element => element.label === label && (element.tag === 'button' || element.tag === 'summary' || element.role === 'button')) ?? []
      assert.equal(matches.length, 1, 'Observed author button: ' + label + '; actual: ' + JSON.stringify(current.elements))
      current = await record(callId, 'view.click', await actions.clickPublished(child, { operationId: callId, handle: matches[0]!.handle }))
      assert.equal(current.actionReceipt?.application, 'applied'); assert.equal(current.actionReceipt?.observation, 'complete')
      return current
    }
    await click('expand-author-console', '展开全局控制台')
    current = await observe('observe-expanded-original')
    assert.deepEqual(current.navigation!.formalBindings.map(binding => binding.type).sort(), ['scene.next', 'scene.open-picker', 'scene.previous'])
    assert.deepEqual(current.navigation!.hostFallback.supplements, [])
    await fs.writeFile(path.join(directory, 'expanded-author-console.png'), (await actions.readResource(child, current.image.resourceId)).bytes)
    const first = current.identity.locationId
    const next = await click('author-next', '下一场景')
    assert.notEqual(next.identity.locationId, first)
    const second = next.identity.locationId
    assert.equal((await click('author-previous', '上一场景')).identity.locationId, first)
    await click('author-directory', '场景目录')
    await fs.writeFile(path.join(directory, 'author-directory.png'), (await actions.readResource(child, current.image.resourceId)).bytes)
    const secondTitle = '雨后记录'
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
    assert.equal(hash(manifest.bytes), hash(sourceManifest))
    assert.equal(hash((await cold.readArtifact(parent, snapshotJob, runtime.file)).bytes), hash(runtimeBytes))
    assert.equal(forbiddenReads, 0)
    await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify({ status: 'FROZEN_NAVIGATION_EVIDENCE_OK',
      originalCandidateId: candidate.id, originalRevision: frozen.revision, originalScopeVersion: originalScope.version,
      originalManifestSha256: hash(sourceManifest), originalRuntimeSha256: hash(runtimeBytes),
      initial, captured, candidate, review, reply, proof, gate, delivery, forbiddenReads, modelRequests: 0,
      actualActions: receipts.filter(receipt => receipt.tool === 'view.click').length, candidateUnchanged: true,
      originalFilesUnchanged: true, coldCandidateUnchanged: true, beforeWindows }, null, 2))
  } finally {
    actions.dispose(); desktop.dispose()
    await session.close({ discardDirty: true })
    await observations.stopRun(parent); await observations.stopRun(child)
    await new Promise<void>(resolve => server.close(() => resolve()))
    await fs.writeFile(path.join(directory, 'cleanup.json'), JSON.stringify({ beforeWindows, afterWindows: BrowserWindow.getAllWindows().length }))
  }
}
main().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
