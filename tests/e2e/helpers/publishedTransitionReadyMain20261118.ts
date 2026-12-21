import { app, webContents } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { registerPrivilegedSchemes } from '../../../src/main/protocols'
import { createGlxBytes, createGlxModel, isGlxV2Model, readGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../../src/core/v2/glxDocumentModel'
import { buildToc, parseProject } from '../../../src/core/v2/guolingProject'
import type { ActionReceiptFacts } from '../../../src/shared/workbench/toolPorts'
import { glxObservationTarget, type ViewObservationSnapshot } from '../../../src/shared/workbench/viewObservation'
import { executeViewCheck, viewCheckInputSchema } from '../../../src/core/tools/ViewActionTools'
import { HtmlActionService } from '../../../src/main/workbench/observation/HtmlActionService'
import { HtmlActionDesktopPort } from '../../../src/main/workbench/observation/HtmlActionDesktopPort'
import { htmlActionScript, type HtmlPageActionResult } from '../../../src/main/workbench/observation/HtmlActionPageScript'
import { ObservationImageStore } from '../../../src/main/workbench/observation/ObservationImageStore'
import { ViewObservationDesktopService } from '../../../src/main/workbench/observation/ViewObservationDesktopService'

const directory = process.env.VIEW_ACTIONS_FIXTURE_DIR!
if (!directory) throw new Error('Missing isolated native transition fixture directory')
app.setPath('userData', path.join(directory, 'profile'))
app.on('window-all-closed', () => {})
registerPrivilegedSchemes()

const viewport = { width: 1280, height: 720 }
const readyDurationMs = 900

function fixture(blocked: boolean) {
  const model = createGlxModel({ title: '连续点击转场验收', canvas: viewport })
  const project = modelToProjectData(model)
  project.deck.pages = [
    { id: 'opening', title: '开场', path: 'index.html', ...viewport },
    { id: 'ending', title: '结果', path: 'ending.html', ...viewport },
  ]
  project.deck.toc = buildToc(project.deck.pages)
  project.canvas.states = [
    { id: 'initial', name: '开场', pageId: 'opening', initial: true, visibleBlockIds: [] },
    { id: 'detail', name: '提示已打开', pageId: 'opening', visibleBlockIds: ['hint'] },
  ]
  project.canvas.blocks = [{ id: 'hint', pageId: 'opening', path: 'hint.html', shared: true,
    frame: { x: 470, y: 400, w: 244, h: 80, z: 1 } }]
  project.files['hint.html'] = '<!doctype html><p>提示已打开</p>'
  project.files['ending.html'] = '<!doctype html><h1>已经到达</h1>'
  project.files['index.html'] = `<!doctype html><meta charset="utf-8">
    <style>
      body { margin:0; pointer-events:none }
      button, #cover { position:absolute; left:470px; top:520px; width:244px; height:64px;
        font:bold 20px sans-serif; background:#e0a766; pointer-events:auto }
      #continue, #cover, .detail #reveal { display:none }
      .detail #continue { display:block; animation:enter ${readyDurationMs}ms linear }
      @keyframes enter {
        from { opacity:.4; pointer-events:none }
        to { opacity:1; pointer-events:none }
      }
      .detail #cover { display:block; background:#e23a2b }
    </style>
    <button id="reveal" data-state="detail">查看提示</button>
    <button id="continue" data-jump="ending">进入下一页</button>
    ${blocked ? '<div id="cover" aria-label="实际覆盖图层"></div>' : ''}
    <script>
      document.getElementById('reveal').addEventListener('click', () => document.body.classList.add('detail'));
    </script>`
  return projectDataToGlxModel(parseProject(project), model)
}

/** Sample the real child frame immediately before dispatching the second action. */
class TracedFramePort extends HtmlActionDesktopPort {
  fastPreflight?: HtmlPageActionResult
  private calls = 0

  override async act(...input: Parameters<HtmlActionDesktopPort['act']>) {
    if (++this.calls === 2) {
      const command = input[2]
      const frame = webContents.fromId(input[0].webContentsId)!.mainFrame.framesInSubtree
        .find(child => child.frameToken === command.frameToken && child.processId === command.frameProcessId)
      if (!frame) throw new Error('Missing GLX source frame for the second action')
      this.fastPreflight = await frame.executeJavaScript(htmlActionScript(command)) as HtmlPageActionResult
    }
    return super.act(...input)
  }
}

async function check(blocked: boolean) {
  const name = blocked ? '真实遮挡' : '转场后连续点击'
  const filename = path.join(directory, name + '.glx')
  await writeFile(filename, await createGlxBytes(fixture(blocked)), { flag: 'wx' })
  const model = await readGlxModel(filename)
  if (!isGlxV2Model(model)) throw new Error('Failed to reopen GLX v2 fixture')
  const snapshot: ViewObservationSnapshot = { documentId: name, epoch: name, revision: 0, model,
    binding: { kind: 'untitled', suggestedName: name + '.glx' }, dirty: false, saving: false, recoverable: false, undoDepth: 0, redoDepth: 0 }
  const runId = 'transition-' + name, identity = glxObservationTarget(snapshot, { pageId: 'opening' })!
  const published = new ViewObservationDesktopService({ rendererEntryUrl: 'courseware-editor://app/index.html', snapshot: async () => snapshot })
  const frames = new TracedFramePort()
  const images = new ObservationImageStore(directory)
  const actions = new HtmlActionService({ preview: { async automationContext() { throw new Error('Native project only') },
    async automationContextForDocument() { throw new Error('Native project only') } }, published, frames, images })
  try {
    const startedAt = performance.now()
    const result = await executeViewCheck(viewCheckInputSchema.parse({ target: 'opening', purpose: 'required', viewport, steps: [
      { action: 'click', target: { label: '查看提示' }, expect: { locationId: 'opening', stateId: 'detail' } },
      { action: 'click', target: { label: '进入下一页' }, expect: { locationId: 'ending', stateId: null } },
    ] }), async () => ({ kind: 'read', data: await actions.observePublished(runId, { identity, viewport, snapshot }) }),
    async (index, _tool, input) => {
      try { return { kind: 'read', data: await actions.clickPublished(runId, { operationId: `check-${index}`, handle: input.handle }) } }
      catch (error) {
        const failure = error as Error & { actionReceipt?: ActionReceiptFacts }
        return { kind: 'error', code: 'invalid-operation', message: failure.message, data: { actionReceipt: failure.actionReceipt } }
      }
    }, () => actions.publishedIdentity(runId))
    if (result.kind !== 'read') throw new Error('Expected the Published check receipt')
    const data = result.data as { check: { status: string; steps: { expectation?: unknown; result: { data?: {
      identity?: unknown; actionReceipt?: ActionReceiptFacts } } }[] }; image?: { resourceId: string } }
    if (data.image) await writeFile(path.join(directory, name + '.png'), (await images.read(runId, data.image.resourceId)).bytes)
    return { file: filename, revision: snapshot.revision, elapsedMs: Math.round(performance.now() - startedAt), viewport,
      durationMs: readyDurationMs, fastPreflight: frames.fastPreflight, status: data.check.status,
      steps: data.check.steps.map(step => ({ expectation: step.expectation, identity: step.result.data?.identity, receipt: step.result.data?.actionReceipt })) }
  } finally { actions.stopRun(runId); published.dispose() }
}

Reflect.set(globalThis, 'checkPublishedNativeTransition', async () => {
  await app.whenReady()
  await mkdir(directory, { recursive: true })
  return { rapid: await check(false), blocked: await check(true) }
})
