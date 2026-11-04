import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWordEditor } from '../../src/renderer/documentFiles/office/wordEditorKernel'
import type { WordInspection } from '../../src/renderer/documentFiles/office/wordEditorModel'

const editors: Array<ReturnType<typeof createWordEditor>> = []
afterEach(() => { editors.splice(0).forEach(editor => editor.destroy()); document.body.replaceChildren() })
function fixture() {
  const host = document.createElement('div'); document.body.appendChild(host)
  const inspection: WordInspection = { format: 'docx', paragraphs: [{ index: 0, text: 'Caption', editable: true, structureEditable: false,
    images: [{ index: 0, name: 'diagram.png', alt: 'Diagram', width: 40, height: 20, offset: 0, dataUrl: 'data:image/png;base64,AA==' }] }], tables: [] }
  const resized = vi.fn(async () => true), selected = vi.fn(), changed = vi.fn()
  const editor = createWordEditor(host, inspection, { changed, selection: vi.fn(), composition: vi.fn(), error: message => { throw new Error(message) }, stage: vi.fn(), save: vi.fn(), history: vi.fn(), selectImage: selected, resizeImage: resized })
  editor.view.setProps({ handleScrollToSelection: () => true }); editors.push(editor)
  const image = host.querySelector('img')!, handle = host.querySelector('button')!
  vi.spyOn(image, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 50, width: 100, height: 50, toJSON() { return this } })
  return { host, editor, image, handle, resized, selected, changed, inspection }
}
function pointer(target: EventTarget, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }); Object.defineProperty(event, 'pointerId', { value: 4 }); target.dispatchEvent(event)
}
describe('Word image direct manipulation', () => {
  it('selects the image and sends exactly one proportional resize after a handle drag ends', async () => {
    const f = fixture()
    f.image.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    expect(f.selected).toHaveBeenCalledWith(0); expect(f.image.parentElement!.dataset.selected).toBe('true')
    pointer(f.handle, 'pointerdown', 100, 50); pointer(window, 'pointermove', 125, 60); pointer(window, 'pointermove', 150, 75)
    expect(f.resized).not.toHaveBeenCalled(); expect(f.image.style.width).toBe('60mm')
    pointer(window, 'pointerup', 150, 75); await Promise.resolve()
    expect(f.resized).toHaveBeenCalledExactlyOnceWith(0, 60, 30); expect(f.changed).not.toHaveBeenCalled()
  })
  it('cancels a drag on pointer cancellation or editor teardown without staging a stale change', async () => {
    const f = fixture()
    pointer(f.handle, 'pointerdown', 100, 50); pointer(window, 'pointermove', 150, 75); pointer(window, 'pointercancel', 150, 75)
    expect(f.image.style.width).toBe('40mm'); expect(f.resized).not.toHaveBeenCalled()
    pointer(f.handle, 'pointerdown', 100, 50); pointer(window, 'pointermove', 150, 75)
    f.editor.destroy(); editors.splice(editors.indexOf(f.editor), 1); pointer(window, 'pointerup', 150, 75); await Promise.resolve()
    expect(f.resized).not.toHaveBeenCalled()
  })
  it('refreshes the displayed image when a new snapshot replaces same-length image content', () => {
    const f = fixture(), replacement = 'data:image/png;base64,AQ=='
    expect(replacement.length).toBe(f.inspection.paragraphs[0].images![0].dataUrl.length)
    f.editor.reset({ ...f.inspection, paragraphs: [{ ...f.inspection.paragraphs[0], images: [{ ...f.inspection.paragraphs[0].images![0], dataUrl: replacement }] }] })
    expect(f.host.querySelector('img')!.src).toBe(replacement)
    expect(f.editor.view.state.doc.textContent).toBe('Caption'); expect(f.changed).not.toHaveBeenCalled()
  })
})
