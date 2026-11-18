import { app, webContents } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { registerPrivilegedSchemes } from '../../../src/main/protocols'
import { createBlankCourseProjectV10 } from '../../../src/core/course/createCourseProjectV10'
import { applyComponentOperation, captureComponentOperation } from '../../../src/core/drivers/courseV10Operations'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../../src/core/drivers/codecs/courseProjectV10Archive'
import { createTextComponentData } from '../../../src/components/text/data'
import { defaultShapeData } from '../../../src/components/shape/data'
import { componentRuleEdits } from '../../../src/shared/componentInteractionData'
import type { ComponentFrame } from '../../../src/shared/contracts/component-platform/frame'
import type { ComponentSurface } from '../../../src/shared/contracts/component-platform/project'
import type { InteractionActionPayload, InteractionRule } from '../../../src/shared/interactionTypes'
import type { ActionReceiptFacts } from '../../../src/shared/workbench/toolPorts'
import type { ViewObservationSnapshot } from '../../../src/shared/workbench/viewObservation'
import { executeViewCheck, viewCheckInputSchema } from '../../../src/core/tools/ViewActionTools'
import { HtmlActionService } from '../../../src/main/workbench/observation/HtmlActionService'
import { HtmlActionDesktopPort } from '../../../src/main/workbench/observation/HtmlActionDesktopPort'
import { htmlActionScript, type HtmlPageActionResult } from '../../../src/main/workbench/observation/HtmlActionPageScript'
import { ObservationImageStore } from '../../../src/main/workbench/observation/ObservationImageStore'
import { ViewObservationDesktopService } from '../../../src/main/workbench/observation/ViewObservationDesktopService'
import { setRootContainers } from '../../helpers/glxWorkFixture'

const directory = process.env.VIEW_ACTIONS_FIXTURE_DIR!
if (!directory) throw new Error('Missing isolated native transition fixture directory')
app.setPath('userData', path.join(directory, 'profile'))
app.on('window-all-closed', () => {})
registerPrivilegedSchemes()

const frame: ComponentFrame = { width: 244, height: 64, transform: [1, 0, 0, 1, 470, 520] }
const viewport = { width: 1280, height: 720 }
const readyDurationMs = 900

function fixture(blocked: boolean) {
  let project = createBlankCourseProjectV10('连续点击转场验收')
  project.playback = { ...project.playback!, controls: 'none', hostNavigation: 'intentionally-hidden' }
  project.definitions.text = { id: 'text', role: 'content', implementation: { kind: 'builtin', key: 'guoling.text' } }
  project.definitions.shape = { id: 'shape', role: 'content', implementation: { kind: 'builtin', key: 'guoling.shape' } }
  const text = (id: string, name: string, visible = true) => {
    const data = createTextComponentData(name)
    Object.assign(data.appearance, { bold: true, verticalAlign: 'middle', align: 'center', backgroundColor: '#e0a766', backgroundOpacity: 1 })
    project.instances[id] = { id, definitionId: 'text', name, data: JSON.parse(JSON.stringify(data)), frame, visible }
  }
  text('reveal', '查看提示')
  text('continue', '进入下一页', false)
  text('arrived', '已经到达')
  if (blocked) {
    const data = defaultShapeData('rectangle')
    data.style.fillColor = '#e23a2b'
    project.instances.cover = { id: 'cover', name: '实际覆盖图层', definitionId: 'shape', data, frame, visible: false }
  }
  const revealedOverrides = { reveal: { visible: false }, continue: { visible: true },
    ...(blocked ? { cover: { visible: true } } : {}) }
  const surfaces: ComponentSurface[] = [
    { id: 'opening', kind: 'slide', title: '开场', designSize: viewport, childIds: ['reveal', 'continue', ...(blocked ? ['cover'] : [])],
      presentation: { states: [{ id: 'detail', title: '提示已打开', overrides: revealedOverrides }] } },
    { id: 'ending', kind: 'slide', title: '结果', designSize: viewport, childIds: ['arrived'] },
  ]
  setRootContainers(project, surfaces)
  const rule = (nodeId: string, action: InteractionActionPayload): InteractionRule => ({ id: `rule-${nodeId}`, name: nodeId, enabled: true,
    trigger: { type: 'node.click', nodeId }, conditions: [], actions: [{ id: `step-${nodeId}`, start: 'after-previous', delayMs: 0, action }] })
  const actions = [
    rule('reveal', { type: 'presentation.set', stateId: 'detail', transition: { duration: readyDurationMs, ease: 'linear' } }),
    rule('continue', { type: 'scene.go', sceneId: 'ending' }),
    ...(blocked ? [rule('cover', { type: 'presentation.set', stateId: 'detail' })] : []),
  ]
  project = applyComponentOperation(project, captureComponentOperation(project,
    componentRuleEdits(project, { kind: 'surface', surfaceId: 'opening' }, actions)))
  return { project, resources: { assets: {}, components: {} } }
}

/** Sample the old immediate preflight just before the fixed port processes the same second action. */
class TracedFramePort extends HtmlActionDesktopPort {
  fastPreflight?: HtmlPageActionResult
  private calls = 0

  override async act(...input: Parameters<HtmlActionDesktopPort['act']>) {
    if (++this.calls === 2) {
      this.fastPreflight = await webContents.fromId(input[0].webContentsId)!.mainFrame.executeJavaScript(htmlActionScript(input[2])) as HtmlPageActionResult
    }
    return super.act(...input)
  }
}

async function check(blocked: boolean) {
  const name = blocked ? '真实遮挡' : '转场后连续点击'
  const filename = path.join(directory, name + '.glx')
  await writeFile(filename, createCourseProjectV10Archive(fixture(blocked)), { flag: 'wx' })
  const model = { kind: 'course-v10' as const, ...openCourseProjectV10Archive(await readFile(filename)) }
  const snapshot: ViewObservationSnapshot = { documentId: name, epoch: name, revision: model.project.revision, model,
    binding: { kind: 'untitled', suggestedName: name }, dirty: false, saving: false, recoverable: false, undoDepth: 0, redoDepth: 0 }
  const runId = 'transition-' + name, identity = { documentId: name, epoch: name, revision: model.project.revision,
    projectId: model.project.id, locationId: 'opening' }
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
    return { file: filename, revision: model.project.revision, elapsedMs: Math.round(performance.now() - startedAt), viewport,
      durationMs: readyDurationMs, fastPreflight: frames.fastPreflight, status: data.check.status,
      steps: data.check.steps.map(step => ({ expectation: step.expectation, identity: step.result.data?.identity, receipt: step.result.data?.actionReceipt })) }
  } finally { actions.stopRun(runId); published.dispose() }
}

Reflect.set(globalThis, 'checkPublishedNativeTransition', async () => {
  await app.whenReady()
  await mkdir(directory, { recursive: true })
  return { rapid: await check(false), blocked: await check(true) }
})
