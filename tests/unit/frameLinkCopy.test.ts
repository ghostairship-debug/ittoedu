// @vitest-environment node
import { expect, it } from 'vitest'
import { extractComponentLibraryEntry, prepareComponentLibraryInsertion } from '../../src/core/components/library'
import { exportComponentLibraryArchive, importComponentLibraryArchive } from '../../src/core/components/library/archive'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { prepareCourseObjectPaste } from '../../src/core/course/courseObjectEdits'
import { duplicateSurfaceEdits } from '../../src/core/course/courseSurfaceStructure'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { createCourseDocumentClipboardContext, readCourseDocumentClipboardContext } from '../../src/renderer/document/documentClipboardContext'
import type { ComponentFrame } from '../../src/shared/contracts/component-platform/frame'
import { resolveComponentPresentation, type CourseProjectV11 } from '../../src/shared/contracts/component-platform/project'

const resources = { assets: {}, components: {} }
const frame = (x: number, y: number): ComponentFrame => ({ width: 100, height: 40, transform: [1, 0, 0, 1, x, y] })
const link = { anchorId: 'anchor', relation: 'below', gap: 8, align: 'start' } as const

function fixture(x = 10) {
  const project = createBlankCourseProjectV10()
  project.definitions.item = { id: 'item', role: 'content', implementation: { kind: 'builtin', key: 'fixture.item' } }
  project.instances.anchor = { id: 'anchor', definitionId: 'item', data: {}, frame: frame(x, 20) }
  project.instances.label = { id: 'label', definitionId: 'item', data: { anchorId: 'anchor' }, frame: frame(x, 68), frameLink: { ...link } }
  project.instances[project.rootIds[0]].childIds = ['anchor', 'label']
  return project
}

function expectLinkedCopy(project: CourseProjectV11, ids: ReadonlyMap<string, string>) {
  const label = project.instances[ids.get('label')!], anchorId = ids.get('anchor')!
  expect(anchorId).not.toBe('anchor')
  expect(label.frameLink).toEqual({ ...link, anchorId })
  expect(label.data).toEqual({ anchorId: 'anchor' })
  expect(project.instances.label.frameLink).toEqual(link)
}

it.each(['local', 'clipboard'] as const)('rebinds a %s pair and keeps a lone follower in place despite an existing anchor ID', mode => {
  const source = fixture(), project = mode === 'local' ? source : fixture(400), surfaceId = project.rootIds[0]
  source.instances[source.rootIds[0]].container!.presentation = { states: [
    { id: 'moved', title: '锚点移动', overrides: { anchor: { frame: frame(100, 200) } } },
    { id: 'manual', title: '标签手动定位', overrides: { anchor: { frame: frame(100, 200) }, label: { frame: frame(7, 12) } } },
  ] }
  function paste(roots: string[]) {
    const input = { documentId: source.id, project: source, resources, roots }
    const captured = mode === 'local' ? input : readCourseDocumentClipboardContext(JSON.parse(JSON.stringify(createCourseDocumentClipboardContext(input))))
    const plan = prepareCourseObjectPaste(captured, {
      capturedTarget: { documentId: project.id, project, resources, surfaceId },
      container: { kind: 'surface', surfaceId }, index: 2, offset: { x: 20, y: 20 },
    })
    return { next: applyComponentOperation(project, captureComponentOperation(project, plan.edits)), ids: plan.idMap }
  }
  const pair = paste(['label', 'anchor'])
  expectLinkedCopy(pair.next, pair.ids)
  expect(pair.next.instances[pair.ids.get('label')!].frame).toEqual(frame(30, 88))
  expect(resolveComponentPresentation(pair.next, surfaceId, 'moved').instances[pair.ids.get('label')!].frame).toEqual(frame(120, 268))
  expect(pair.next.instances[surfaceId].container!.presentation!.states[0].overrides[pair.ids.get('label')!]).toBeUndefined()
  const single = paste(['label']), label = single.next.instances[single.ids.get('label')!]
  expect(single.ids.has('anchor')).toBe(false)
  expect(label).not.toHaveProperty('frameLink')
  expect(label.frame).toEqual(frame(30, 88))
  expect(resolveComponentPresentation(single.next, surfaceId, 'moved').instances[label.id].frame).toEqual(frame(120, 268))
  expect(resolveComponentPresentation(single.next, surfaceId, 'manual').instances[label.id].frame).toEqual(frame(27, 32))
  expect(source.instances.label.frameLink).toEqual(link)
})

it('binds a duplicated slide to its own children', () => {
  const project = fixture(), plan = duplicateSurfaceEdits(project, project.rootIds[0])
  expectLinkedCopy(applyComponentOperation(project, captureComponentOperation(project, plan.edits)), plan.ids)
})

it('retains internal links through a library archive and drops external links on partial extraction or insertion', () => {
  const source = fixture(), project = fixture(400)
  const options = { container: { kind: 'surface' as const, surfaceId: project.rootIds[0] }, index: 2 }
  const extract = (rootIds: string[]) => extractComponentLibraryEntry(source, resources, { id: 'asset', title: '图注', rootIds }).entry
  const entry = importComponentLibraryArchive(exportComponentLibraryArchive(extract(['label', 'anchor']))).entry
  const pair = prepareComponentLibraryInsertion(project, entry, options)
  expectLinkedCopy(applyComponentOperation(project, pair.command), pair.identities.instances)
  const single = prepareComponentLibraryInsertion(project, entry, { ...options, rootIds: ['label'] })
  const label = applyComponentOperation(project, single.command).instances[single.rootIds[0]]
  expect(label).not.toHaveProperty('frameLink')
  expect(label.frame).toEqual(frame(10, 68))
  expect(extract(['label']).example.instances.label).not.toHaveProperty('frameLink')
  expect(entry.example.instances.label.frameLink).toEqual(link)
})
