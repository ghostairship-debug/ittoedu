// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { authorSpotEdit } from '../../src/core/components/authoring/componentAuthorEdits'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { applyComponentOperation, captureComponentOperation, presentationComponentEdits } from '../../src/core/drivers/courseV10Operations'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { resolveWorkflowDefinition } from '../../src/core/tools/WorkflowTools'
import { coursePresentationEdits } from '../../src/core/tools/coursePresentationEdits'
import { pageDraftRevealEdits } from '../../src/main/workbench/contentApply/application/pageDraftReveals'
import type { mountPublishedCourseV4 } from '../../src/player/componentPlatform/publishedPlayer'
import { componentSurface, resolveComponentPresentation } from '../../src/shared/contracts/component-platform/project'
import { pageFromHtml } from '../../src/shared/html/presentationScriptPages'

const steps = '<!doctype html><body><h1>拼图</h1><section style="display:flex">' +
  '<article><b>STEP 1 · 找到边角</b><p>线索甲</p></article>' +
  '<article aria-label="中间"><b>STEP 2 · 完成图案</b><p>线索乙</p></article></section></body>'

function slides(html: string[], instruction: string) {
  const workflow = resolveWorkflowDefinition({ action: 'start', program: { create: '拼图.glx', html } }, undefined, true, instruction)!
  const assembly = workflow.nodes[1]!
  if (assembly.kind !== 'tool') throw Error('Missing slide batch')
  return (assembly.call.input as { pages: { content: string }[] }).pages.map(page => page.content)
}

it('matches a numbered page and leaves unrequested, ambiguous or independently scripted sequences alone', () => {
  const deck = [steps, steps]
  const [first, second] = slides(deck, '1. 案例；2. 分两步揭示解法。')
  expect(first).toBe(steps)
  expect(pageFromHtml(second!, '', 1, 2, [], 'inline').reveals).toEqual([
    { title: 'STEP 1 · 找到边角', show: ['STEP 1 · 找到边角'] }, { title: 'STEP 2 · 完成图案', show: ['中间'] },
  ])
  expect(slides(deck, '分两步揭示')).toEqual(deck)
  for (const request of ['介绍两个步骤', '不要逐步揭示', '分三步揭示']) expect(slides([steps], request)).toEqual([steps])
  const scripted = steps + '<script>document.body.onclick=advance</script>'
  expect(slides([scripted], '逐步显示')).toEqual([scripted])
})

function revealPage(definitionId: string) {
  const [html] = slides([steps], '分两步揭示线索')
  const project = createBlankCourseProjectV10(), surfaceId = project.rootIds[0]!
  project.definitions[definitionId] = { id: definitionId, role: 'content', implementation: { kind: 'builtin', key: definitionId } }
  project.instances[surfaceId]!.childIds = ['web']
  const web = project.instances.web = { id: 'web', definitionId, data: { html: html!, css: 'article{width:45vw}' } }
  const bindings = pageFromHtml(html!, '', 0, 1, [], 'inline').reveals!
  let n = 0
  const edits = pageDraftRevealEdits(componentSurface(project, surfaceId), [web], bindings, () => 'step-' + ++n, [])
  return { project: applyComponentOperation(project, captureComponentOperation(project, edits)), surfaceId }
}

it('keeps one shared source until the author deliberately edits a specific state', () => {
  const { project, surfaceId } = revealPage('guoling.html-program')
  const states = componentSurface(project, surfaceId)!.presentation!.states
  expect(states).toHaveLength(2)
  expect(states.every(state => !state.overrides.web?.data)).toBe(true)
  const change = (source: typeof project, initialValue: string, value: string) => {
    const html = (source.instances.web!.data as { html: string }).html, start = html.indexOf(initialValue)
    return authorSpotEdit(source, { kind: 'text', instanceId: 'web', initialValue,
      sourceRegion: { kind: 'data', path: ['html'], encoding: 'html-text', start, end: start + initialValue.length } }, value)
  }
  const master = applyComponentOperation(project, captureComponentOperation(project, [change(project, '线索乙', '母版改字')]))
  const edit = presentationComponentEdits(master, surfaceId, 'step-1', [change(master, '线索甲', '局部改字')])
  const changed = applyComponentOperation(master, captureComponentOperation(master, edit))
  const view = (id: string) => resolveComponentPresentation(changed, surfaceId, id).instances.web!
  expect(view('step-1').data).toMatchObject({ html: expect.stringMatching(/局部改字.*母版改字/) })
  expect(view('step-2').data).toEqual(master.instances.web!.data)
  expect(view('step-1').style).toEqual(states[0]!.overrides.web!.style)
})

it('keeps all content after removing either or both steps, without overwriting a manual state or breaking undo', async () => {
  const { project, surfaceId } = revealPage('guoling.html-program')
  const presentation = project.instances[surfaceId]!.container!.presentation!
  presentation.states.push({ id: 'manual', title: '自定样式', overrides: { web: { style: { color: 'red' } } } })
  const driver = new CourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: () => crypto.randomUUID(), bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw Error('Unexpected save') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'steps.glx')
  const read = () => {
    const { model } = session.read()
    if (model.kind !== 'course-v10') throw Error('Expected a course')
    return model.project
  }
  const change = async (state?: string) => {
    const { documentId, epoch, revision } = session.read()
    expect(await session.execute({ documentId, epoch, actor: 'human', baseRevision: revision, operationId: crypto.randomUUID(),
      mutation: state ? { type: 'command', command: captureComponentOperation(read(), coursePresentationEdits(read(),
        { kind: 'course-surface', surfaceId }, { action: 'delete', state })) } : { type: 'undo' } })).toMatchObject({ status: 'applied' })
  }
  const style = (state: string | null) => resolveComponentPresentation(read(), surfaceId, state).instances.web!.style
  const visible = style('step-2')
  await change('step-1')
  expect(style('step-2')).toEqual(visible)
  await change()
  expect(componentSurface(read(), surfaceId)!.presentation).toEqual(presentation)
  await change('step-2')
  expect(style('step-1')).toEqual(visible)
  await change('step-1')
  expect(style(null)).toEqual(visible)
  expect(style('manual')).toEqual({ ...visible, color: 'red' })
  expect(read().instances.web!.data).toEqual(project.instances.web!.data)
  await change()
  await change()
  expect(read().instances).toEqual(project.instances)
})

it('shows both cards for capture, then reveals them in place during playback and hides them on return', async () => {
  const { project } = revealPage('guoling.web')
  const { payload } = await buildPublishedCourseV4({ project, assetBytes: {} })
  const bundle = await build({ entryPoints: ['src/player/componentPlatform/publishedPlayer.ts'], platform: 'browser',
    format: 'iife', bundle: true, write: false, target: 'es2022', globalName: 'testPlayer' })
  type Fixture = Window & { testPlayer: { mountPublishedCourseV4: typeof mountPublishedCourseV4 }; player: Awaited<ReturnType<typeof mountPublishedCourseV4>> }
  const browser = await chromium.launch({ executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE })
  try {
    for (const capture of [true, false]) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
      await page.setContent('<!doctype html><main style="width:1280px;height:720px"></main>')
      await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
      await page.evaluate<void, { payload: unknown; capture: boolean }>(async ({ payload, capture }) => {
        const fixture = window as unknown as Fixture, root = document.querySelector('main')!
        fixture.player = await fixture.testPlayer.mountPublishedCourseV4(payload, root, { capture })
        await fixture.player.ready
        if (capture) await fixture.player.waitForCaptureReady(root)
      }, { payload, capture })
      const cards = page.frameLocator('iframe').locator('article')
      const visible = () => cards.evaluateAll(values => values.map(node => getComputedStyle(node).visibility === 'visible'))
      await expect.poll(visible).toEqual([capture, capture])
      if (capture) continue
      const positions = () => cards.evaluateAll(values => values.map(node => node.getBoundingClientRect().x))
      const before = await positions()
      for (const [direction, expected] of [['next', [true, false]], ['next', [true, true]], ['previous', [true, false]], ['previous', [false, false]]] as const) {
        await page.evaluate(direction => (window as unknown as Fixture).player[direction](), direction)
        await expect.poll(visible).toEqual(expected)
        expect(await positions()).toEqual(before)
      }
    }
  } finally { await browser.close() }
}, 30_000)
