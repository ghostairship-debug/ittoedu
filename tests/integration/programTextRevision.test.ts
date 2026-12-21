// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { createDomAuthoring } from '../../src/components/web/authoringDom'
import { prepareWebAuthoringRecordEdits } from '../../src/components/web/authoringRecords'
import { HTML_PROGRAM_DEFINITION, type WebData } from '../../src/components/web/data'
import { authorSpotEditCapabilities, authorSpotEdits } from '../../src/core/components/authoring/componentAuthorEdits'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { prepareHtmlAuthoring } from '../../src/main/workbench/contentApply/applyService'
import { visibleProgramEdits } from '../../src/renderer/course/programLocations'
import type { ComponentAuthorSpot, ComponentInstance } from '../../src/shared/contracts/component-platform'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { reconcileHtmlRewrite } from '../../src/shared/html/htmlRewrite'

vi.mock('../../src/renderer/composition/runtime/runtimeLightEditCommands', () => ({}))
vi.mock('../../src/renderer/store/editorStore', () => ({}))
vi.mock('../../src/renderer/course/programSections', () => ({}))

async function importedProgram() {
  const page = `<!doctype html><body><main></main><script>
    document.querySelector('main').innerHTML = '<p class="event">May 17 / East</p>'
  </script></body>`
  const before = patchHtmlAuthoringRecords(page, {
    event: { kind: 'text', binding: { kind: 'dom', baseline: 'May 17 / East', textIndex: 0, path: [
      { tag: 'body', index: 1 }, { tag: 'main', index: 0 }, { tag: 'p', index: 0, attributes: { class: 'event' } },
    ] }, overrides: { text: 'May 17 / South' } },
  })
  const from = before.indexOf('17')
  const changed = reconcileHtmlRewrite(before, before.replace('17', '18'), { from, to: from + 2 })
  const { prepared, records } = await prepareHtmlAuthoring(changed.source, undefined, randomUUID)
  const project = createBlankCourseProjectV10()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.instances.show = { id: 'show', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: prepared.html }, authoring: { records } }
  project.instances[project.rootIds[0]].childIds = ['show']
  return project
}

function observe(item: ComponentInstance): ComponentAuthorSpot {
  const dom = new JSDOM((item.data as WebData).html, { runScripts: 'dangerously' })
  const doc = dom.window.document
  const author = createDomAuthoring(doc.documentElement, { records: () => item.authoring!.records! })
  try {
    const node = doc.querySelector('p')!.firstChild!
    const { authorKey, record, initialValue, bindingStatus } = author.describe(node)!
    return { id: 'label', instanceId: item.id, mountGeneration: 1, kind: 'text', authorKey, binding: record.binding,
      initialValue, bindingStatus, displayText: node.textContent!, fieldScope: 'authoring', dataPath: ['records', authorKey, 'overrides', 'text'],
      localBounds: { width: 120, height: 20, transform: [1, 0, 0, 1, 0, 0] } }
  } finally { author.dispose(); dom.window.close() }
}

it('finds the displayed revision in the GLX directory and edits it in place across remounts', async () => {
  const project = await importedProgram(), item = project.instances.show, spot = observe(item)
  const resources = { assets: {}, components: {} }
  expect(spot.displayText).toBe('May 18 / South')
  expect(visibleProgramEdits(item, [spot])).toMatchObject([{ title: 'May 18 / South', location: { authorKey: 'event' } }])
  expect(authorSpotEditCapabilities(project, spot, resources).content).toBe(true)
  const edits = authorSpotEdits(project, spot, 'May 18 / North', resources)
  const updated = applyComponentOperation(project, captureComponentOperation(project, edits))
  expect(observe(updated.instances.show).displayText).toBe('May 18 / North')
})

it('merges a directory edit from the saved label while unmounted and rejects competing date changes', async () => {
  const project = await importedProgram(), saved = project.instances.show.authoring!.records!.event
  const edit = (text: string) => prepareWebAuthoringRecordEdits(project, {
    instanceId: 'show', authorKey: 'event', kind: 'text', binding: saved.binding,
    initialValue: saved.overrides.text!, bindingStatus: 'unmounted',
  }, { text })
  expect(() => edit('May 19 / South')).toThrow()
  const updated = applyComponentOperation(project, captureComponentOperation(project, edit('May 17 / North')))
  expect(observe(updated.instances.show).displayText).toBe('May 18 / North')
})
