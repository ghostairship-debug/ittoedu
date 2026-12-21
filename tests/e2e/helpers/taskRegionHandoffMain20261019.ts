import { app, BrowserWindow, webContents } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { DocumentSession } from '../../../src/core/documents/DocumentSession'
import { createGlxBytes, createGlxModel, GlxV2Driver, readGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { createGlxKey } from '../../../src/core/glx/container'
import { GlxWorkspace } from '../../../src/core/glx/workspace'
import { artifactGroupInput } from '../../../src/core/tools/artifactGroup'
import { freezeGlxPage, glxWorkflowPage } from '../../../src/core/tools/GlxWorkflowScope'
import { buildToc } from '../../../src/core/v2/guolingProject'
import { modelToProjectData, projectDataToGlxModel } from '../../../src/core/v2/glxDocumentModel'
import { registerPrivilegedSchemes } from '../../../src/main/protocols'
import { applyProjectEditToSession } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { TaskHtmlPreview } from '../../../src/main/workbench/observation/TaskHtmlPreview'
import { HtmlActionService } from '../../../src/main/workbench/observation/HtmlActionService'
import { HtmlActionDesktopPort } from '../../../src/main/workbench/observation/HtmlActionDesktopPort'
import { ObservationImageStore } from '../../../src/main/workbench/observation/ObservationImageStore'
import type { DocumentSnapshot } from '../../../src/shared/workbench/document'
import { taskTargetRegion, type TaskFrame } from '../../../src/shared/workbench/taskTargetContext'

const directory = process.env.TASK_REGION_FIXTURE_DIR!, root = process.env.TASK_REGION_FIXTURE_ROOT!
if (!directory || !root) throw new Error('Missing isolated task region fixture directory')
app.setPath('userData', path.join(directory, 'profile'))
registerPrivilegedSchemes()
const anchorReady = app.whenReady().then(async () => {
  const anchor = new BrowserWindow({ show: false, width: 160, height: 100,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  await anchor.loadURL('about:blank')
})

Reflect.set(globalThis, 'runTaskRegionHandoff', async () => {
  await anchorReady
  const html = await fs.readFile(path.join(root, 'tests/fixtures/contentLocalRegion20261019.html'), 'utf8')
  const candidatePath = path.join(directory, 'candidate.html')
  await fs.writeFile(candidatePath, html)
  const heading = '<!doctype html><h1>Native heading remains</h1>'
  const initial = createGlxModel({ title: 'Frozen region handoff', entry: 'index.html',
    files: { 'index.html': Buffer.from('<h1>Opening</h1>'), 'lesson.html': Buffer.from(heading) } })
  const project = modelToProjectData(initial)
  project.deck.pages.push({ id: 'lesson', path: 'lesson.html', title: 'Lesson', width: 1280, height: 720 })
  project.deck.toc = buildToc(project.deck.pages)
  const model = projectDataToGlxModel(project, initial)
  const driver = new GlxV2Driver(await createGlxKey(), new GlxWorkspace(directory))
  const session = await DocumentSession.create({ documentId: 'formal-doc', epoch: 'formal-epoch',
    binding: { kind: 'untitled', suggestedName: 'formal.glx' }, model }, driver,
  { async append() {}, async save() { throw new Error('Unexpected document save') } })
  const region: TaskFrame = { width: 640, height: 360, transform: [1, 0, 0, 1, 320, 180] }
  const formal = session.read(), target = glxWorkflowPage(formal, 'lesson.html').context
  const frozen = freezeGlxPage(formal, target, [], region).context
  const artifact = artifactGroupInput('candidate.html', [{ name: 'candidate.html', bytes: Buffer.from(html) }], { targetContext: frozen })
  if (!artifact.text) throw new Error('Missing HTML original')
  const candidate: DocumentSnapshot = { documentId: 'candidate-doc', epoch: 'candidate-epoch', revision: 0,
    binding: { kind: 'file', path: candidatePath, version: null, bindingVersion: 0 },
    model: { kind: 'text', source: artifact.text, resources: { assets: {}, components: {} } },
    dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const preview = new TaskHtmlPreview({ readDocument: async () => candidate,
    agentBundlePath: path.join(directory, 'html-preview-agent.iife.js'), taskTargetContext: async () => frozen })
  const frames = new HtmlActionDesktopPort(), originalFrameToken = frames.frameToken.bind(frames)
  let failFrameToken = false
  frames.frameToken = async context => { if (failFrameToken) { failFrameToken = false; throw new Error('Fixture: resized frame identity unavailable once') } return originalFrameToken(context) }
  const actions = new HtmlActionService({ preview, frames, images: new ObservationImageStore() })
  const baselineWindows = BrowserWindow.getAllWindows().length
  try {
    await actions.beginDocumentRun('child', { documentId: candidate.documentId, epoch: candidate.epoch, revision: candidate.revision })
    const observed = await actions.observe('child')
    const context = await preview.automationContextForDocument({ documentId: candidate.documentId, epoch: candidate.epoch, revision: 0, runId: 'child' })
    const frame = webContents.fromId(context.webContentsId)!.mainFrame.framesInSubtree.find(frame => frame.url === context.lease.url)!
    const geometry = await frame.executeJavaScript(`(() => {const a=document.getElementById('stage').getBoundingClientRect(),b=document.getElementById('vw').getBoundingClientRect();return {viewport:{width:innerWidth,height:innerHeight},stage:{width:a.width,height:a.height},vw:{width:b.width,height:b.height}}})()`)
    const clicked = await actions.click('child', { operationId: 'actual-click', handle: observed.elements.find(element => element.label === '运行')!.handle })
    const feedback = await frame.executeJavaScript(`document.getElementById('feedback').textContent`)
    await fs.writeFile(path.join(directory, 'candidate-clicked.png'), (await actions.readResource('child', clicked.image.resourceId)).bytes)
    const documentTarget = { documentId: candidate.documentId, epoch: candidate.epoch, revision: 0 }
    const resized = await actions.executeDocumentAction('child', documentTarget, { name: 'html.observe', input: { viewport: { width: 400, height: 300 } } })
    const again = await actions.executeDocumentAction('child', documentTarget, { name: 'html.observe', input: {} })
    let oldHandleRejected = false, spentRejected = false
    try { await actions.click('child', { operationId: 'after-size-old', handle: clicked.elements[0]!.handle }) } catch { oldHandleRejected = true }
    try { await actions.click('child', { operationId: 'actual-click', handle: 'unused' }) } catch { spentRejected = true }
    const resizedFrame = await frame.executeJavaScript(`({width:innerWidth,height:innerHeight,feedback:document.getElementById('feedback').textContent})`)
    const resizeFacts = { viewport: 'viewport' in resized ? resized.viewport : undefined, repeatedViewport: 'viewport' in again ? again.viewport : undefined,
      actual: resizedFrame, oldHandleRejected, spentRejected, sameContext: (await preview.automationContextForDocument({ ...documentTarget, runId:'child' })).lease.loadId === context.lease.loadId }
    // The footer is now below the previous native window. Check the child
    // actually receives one trusted click, independently of the dispatch ACK.
    await frame.executeJavaScript(`document.getElementById('feedback').textContent = '';
      window.clicks = []; document.getElementById('run').addEventListener('click', event => clicks.push(event.isTrusted))`)
    const tall = await actions.executeDocumentAction('child', documentTarget, { name: 'html.observe', input: { viewport: { width: 640, height: 2200 } } })
    const footer = tall.elements.find(element => element.label === '运行')!
    const request = { operationId: 'tall-footer', handle: footer.handle }
    await actions.click('child', request)
    await actions.click('child', request)
    const tallClick = await frame.executeJavaScript(`({clicks, feedback:document.getElementById('feedback').textContent,
      top:document.getElementById('run').getBoundingClientRect().top})`)
    failFrameToken = true
    let resizeFailureRetired = false
    try { await actions.executeDocumentAction('child', documentTarget, { name: 'html.observe', input: { viewport: { width: 500, height: 320 } } }) }
    catch (error) { resizeFailureRetired = String(error).includes('Fixture: resized frame identity unavailable once') }
    const recovered = await actions.executeDocumentAction('child', documentTarget, { name: 'html.observe', input: {} })
    candidate.revision = 1
    if (candidate.model.kind === 'text') candidate.model.source += '\n<!-- new canonical revision -->'
    const afterRevision = await actions.executeDocumentAction('child', { ...documentTarget, revision: 1 }, { name: 'html.observe', input: {} })
    const viewportRecovery = { resizeFailureRetired, recovered: 'viewport' in recovered ? recovered.viewport : undefined,
      afterRevision: 'viewport' in afterRevision ? afterRevision.viewport : undefined }
    // Only the parent places the candidate. A child region does not grant a whole-page write.
    const before = session.read()
    const destination = glxWorkflowPage(before, target.path, frozen).context
    const placement = taskTargetRegion(artifact.metadata?.targetContext, destination)
    if (!placement) throw new Error('Candidate no longer belongs to this page')
    const { width: w, height: h, transform: [, , , , x, y] } = placement
    const result = await applyProjectEditToSession(session, { operationId: 'adopt', expectedRevision: before.revision,
      operations: [{ op: 'block.place', block: { id: 'candidate', pageId: destination.target.container.pageId,
        path: artifact.filename, shared: false, frame: { x, y, w, h, z: 1 } } }] },
    { actor: 'agent', workflowFiles: { [artifact.filename]: artifact.text } })
    const current = session.read(), data = modelToProjectData(current.model)
    const archive = path.join(directory, 'adopted.glx')
    await fs.writeFile(archive, await createGlxBytes(current.model))
    const reopened = modelToProjectData(await readGlxModel(await fs.readFile(archive)))
    const undo = await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      operationId: 'undo-adoption', actor: 'human', mutation: { type: 'undo' } })
    actions.stopRun('child')
    return { geometry, feedback, source: observed.source, resizeFacts, tallClick, viewportRecovery,
      formalBlock: data.canvas.blocks[0], reopenedBlock: reopened.canvas.blocks[0],
      receipt: { status: result.status, before: result.beforeRevision, revision: result.revision, outOfBounds: result.outOfBounds },
      preservedHeading: data.files[target.path] === heading && reopened.files[target.path] === heading,
      undoDepth: current.undoDepth - before.undoDepth, undo: undo.status,
      undoRestoredPage: isDeepStrictEqual(modelToProjectData(session.read().model), modelToProjectData(before.model)),
      windowsRestored: BrowserWindow.getAllWindows().length === baselineWindows }
  } finally { actions.stopRun('child'); preview.dispose(); await driver.close() }
})
