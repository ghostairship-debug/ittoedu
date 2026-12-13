// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest'
import PptxGenJS from 'pptxgenjs'
import { openEditor, type EditorSession } from '@web-ppt/editor'
import { serializeEditDoc } from '@web-ppt/edit-core/save'
import { copyPptxObjects, pastePptxObjects, pptxFocus, restorePptxSelection, selectPptxContextTarget } from '../../src/renderer/documentFiles/office/pptxCanvasCommands'

let session: EditorSession
beforeEach(async () => {
  const ppt = new PptxGenJS(), slide = ppt.addSlide()
  for (let i = 0; i < 4; i++) slide.addText(String(i), { x: 1 + i * 2, y: 1, w: 1, h: 1 })
  const bytes = await ppt.write({ outputType: 'uint8array' })
  if (!(bytes instanceof Uint8Array)) throw new Error('PPT fixture expected')
  session = await openEditor(bytes, { historyLimit: 0 })
})
afterEach(() => session.dispose())

it('keeps right clicks within the entered group local and exits it for an outside object', () => {
  const { editor } = session, slideId = editor.doc.slideOrder[0]
  const [a, b, c, outside] = editor.doc.slides[slideId].children
  editor.exec({ type: 'Group', ids: [a, b, c] })
  const group = editor.doc.elements[a].parent
  editor.select({ kind: 'elements', ids: [a, b], enteredGroup: group })
  selectPptxContextTarget(editor, slideId, b)
  expect(editor.selection).toEqual({ kind: 'elements', ids: [a, b], enteredGroup: group })
  selectPptxContextTarget(editor, slideId, c)
  expect(editor.selection).toEqual({ kind: 'elements', ids: [c], enteredGroup: group })
  selectPptxContextTarget(editor, slideId, outside)
  expect(editor.selection).toEqual({ kind: 'elements', ids: [outside], enteredGroup: null })
})

it('duplicates restored group members inside their group after a document reload', async () => {
  const { editor } = session, slideId = editor.doc.slideOrder[0]
  const [a, b, c] = editor.doc.slides[slideId].children
  editor.exec({ type: 'Group', ids: [a, b, c] })
  editor.select({ kind: 'elements', ids: [a, b], enteredGroup: editor.doc.elements[a].parent })
  const focus = pptxFocus(editor, slideId)
  const saved = await serializeEditDoc(editor.doc)
  const reopened = await openEditor(saved.bytes, { historyLimit: 0 })
  try {
    const next = reopened.editor, page = next.doc.slideOrder[0]
    restorePptxSelection(next, page, focus.shapeIds)
    if (next.selection.kind !== 'elements') throw new Error('element selection expected')
    const group = next.doc.elements[next.selection.ids[0]].parent
    pastePptxObjects(next, page, copyPptxObjects(next, page)!, next.selection.enteredGroup)
    expect(next.selection.ids.map(id => next.doc.elements[id].parent)).toEqual([group, group])
    expect(next.doc.slides[page].children).toHaveLength(2)
  } finally { reopened.dispose() }
})
