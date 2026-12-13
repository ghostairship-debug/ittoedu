import { testContainerInstance } from '../helpers/glxWorkFixture'
// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { createCourseDocumentHost, deferred } from '../helpers/courseDocumentHost'
const store = () => useEditorStore.getState()
afterEach(() => store().courseBridge.dispose())
it('retains each newly inserted Slide, Flow and Spatial text identity after its authoritative ACK and reopen', async () => {
  const host = await createCourseDocumentHost(); await store().connectCourseDocuments(host.api)
  for (const kind of ['slide', 'flow', 'spatial'] as const) {
    await store().createCourseDocument(kind)
    const documentId = store().courseView.activeDocumentId!, session = host.registry.get(documentId), before = session.read(), previous = store().courseView.selectedInstanceId
    const entered = deferred(), release = deferred(); host.controls.beforeAppend = async () => { entered.resolve(); await release.promise }
    const write = store().addTextNode(); await entered.promise
    expect(session.read().revision).toBe(before.revision)
    release.resolve(); const inserted = await write; await store().synchronizeCourseDocument(documentId)
    host.controls.beforeAppend = undefined
    const after = session.read(), id = store().courseView.selectedInstanceId!
    if (kind !== 'flow') expect(inserted).toBe(id)
    expect(id).toBeTruthy(); expect(id).not.toBe(previous)
    expect(store().courseView.selectedInstanceIds).toEqual([id])
    expect(after.revision).toBe(before.revision + 1); expect(after.undoDepth).toBe(before.undoDepth + 1)
    if (after.model.kind !== 'course-v10') throw new Error('Expected V10')
    expect(testContainerInstance(after.model.project, 0).childIds).toContain(id)
    const instance = after.model.project.instances[id], definition = after.model.project.definitions[instance.definitionId]
    expect(definition.implementation).toMatchObject({ kind: 'builtin', key: 'guoling.text' })
    // This command inserts a free object on the visible paper. Body text uses the Flow menu.
    if (kind === 'flow') expect(instance.flowPlacement).toEqual({ space: 'paper', plane: 'overlay' })
    else expect(instance.flowPlacement).toBeUndefined()
    expect(host.driver.load(host.driver.serialize(after.model))).toEqual(after.model)
    await store().courseBridge.undo(documentId); expect(store().courseView.project!.instances[id]).toBeUndefined()
  }
})
