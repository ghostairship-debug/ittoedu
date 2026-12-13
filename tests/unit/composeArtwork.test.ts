// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { resolveWebResourceBindings } from '../../src/components/web/resources'
import { planComposeArtwork } from '../../src/core/course/composeArtwork'
import { planCourseElementInsertion } from '../../src/core/course/courseElementInsertPlan'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { compileCoursePlayback } from '../../src/core/publish/componentPlatform/compileCoursePlayback'
import { setRootContainers } from '../helpers/glxWorkFixture'

function title(flow = false) {
  const source = createBlankCourseProjectV10(), surfaceId = source.rootIds[0]
  if (flow) setRootContainers(source, [{ id: surfaceId, kind: 'flow', title: '正文', childIds: [],
    flow: { layout: { readingWidth: 720, wideContentWidth: 900 } } }])
  const text = planCourseElementInsertion(source, { surfaceId, kind: 'text',
    options: { x: 100, y: 50, width: 300, height: 80, text: '云的形成' } })
  return { project: applyComponentOperation(source, captureComponentOperation(source, text.edits)),
    target: { surfaceId, instanceId: text.instanceIds[0] } }
}

it('keeps the native title and its programmable Web layers independently editable and publishable', async () => {
  const { project, target } = title()
  const back = planComposeArtwork(project, target, { relation: 'behind', padding: 6, name: '水汽',
    html: '<style>svg{opacity:.6}</style><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>' })
  const base = applyComponentOperation(project, captureComponentOperation(project, back.edits))
  const html = '<div style="pointer-events:auto"></div><script>document.querySelector("div").textContent="☁"</script>'
  const front = planComposeArtwork(base, target, { relation: 'front', html })
  const next = applyComponentOperation(base, captureComponentOperation(base, front.edits))
  const [behind] = back.instanceIds, [above] = front.instanceIds
  expect(next.instances[target.surfaceId].childIds).toEqual([behind, target.instanceId, above])
  expect(next.instances[target.instanceId]).toEqual(project.instances[target.instanceId])
  expect(next.instances[behind]).toMatchObject({ definitionId: 'guoling.web', name: '水汽',
    frameLink: { anchorId: target.instanceId, relation: 'behind', padding: 6 },
    frame: { width: 312, height: 92, transform: [1, 0, 0, 1, 94, 44] } })
  expect(next.instances[above]).toMatchObject({ definitionId: 'guoling.web', data: { html },
    frame: project.instances[target.instanceId].frame, frameLink: { anchorId: target.instanceId, relation: 'front' } })
  const edited = applyComponentOperation(next, captureComponentOperation(next,
    [{ type: 'data.set', instanceId: behind, path: ['html'], value: '<div style="background:skyblue"></div>' }]))
  const { payload, diagnostics } = await buildPublishedCourseV4({ project: edited, assetBytes: {} })
  expect(diagnostics).toEqual([])
  expect(payload.instances[behind].data).toMatchObject({ html: '<div style="background:skyblue"></div>' })
  expect(payload.instances[above].data).toMatchObject({ html })
  const dom = new JSDOM()
  try {
    const artifact = await compileCoursePlayback(payload, { document: dom.window.document, renderBuiltin: async () => '' })
    dom.window.document.body.innerHTML = artifact.html
    const node = dom.window.document.querySelector<HTMLElement>(`[data-compiled-node="${above}"]`)
    expect(node?.style.pointerEvents).toBe('none')
    expect(artifact.webPrograms[above][0].program.css).toContain('pointer-events:none')
  } finally { dom.window.close() }
})

it('binds project assets locally and keeps a source-edited Web definition intact', () => {
  const { project, target } = title()
  project.definitions['guoling.web'] = { id: 'guoling.web', role: 'content',
    implementation: { kind: 'source', language: 'javascript', source: 'export default {}' } }
  project.assets.cloud = { id: 'cloud', path: 'assets/cloud.svg', mimeType: 'image/svg+xml' }
  const plan = planComposeArtwork(project, target, { relation: 'behind', html: '<img src="../assets/cloud.svg">' })
  const next = applyComponentOperation(project, captureComponentOperation(project, plan.edits))
  const layer = next.instances[plan.instanceIds[0]]
  expect(next.definitions['guoling.web']).toEqual(project.definitions['guoling.web'])
  expect(next.definitions[layer.definitionId].implementation).toEqual({ kind: 'builtin', key: 'guoling.web' })
  expect(layer.data).toMatchObject({ resourceBindings: { 'cw-resource:cloud': 'cloud' } })
  expect(resolveWebResourceBindings(layer, id => `blob:${id}`).data).toMatchObject({ html: expect.stringContaining('src="blob:cloud"') })
})

it('leaves Flow reading order untouched', () => {
  const { project, target } = title(true)
  expect(() => planComposeArtwork(project, target, { relation: 'behind', html: '<svg></svg>' })).toThrow('Flow 正文')
})
