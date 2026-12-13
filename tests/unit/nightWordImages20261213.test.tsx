import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WordImageSizeControls } from '../../src/renderer/documentFiles/office/WordImageControls'
import { createWordEditor } from '../../src/renderer/documentFiles/office/wordEditorKernel'
import type { WordInspection } from '../../src/renderer/documentFiles/office/wordEditorModel'

const image = { index: 0, name: 'diagram.png', width: 40, height: 20, offset: 0, dataUrl: 'data:image/png;base64,AA==' }
const inspection: WordInspection = { format: 'docx', paragraphs: [{ index: 0, text: '正文', editable: true, structureEditable: false, images: [image] }], tables: [] }
let editor: ReturnType<typeof createWordEditor> | undefined
afterEach(() => { editor?.destroy(); editor = undefined; cleanup(); document.body.replaceChildren() })

function fixture() {
  const host = document.body.appendChild(document.createElement('div'))
  const resizeImage = vi.fn(async () => true)
  const kernel = createWordEditor(host, inspection, {
    changed: vi.fn(), selection: vi.fn(), composition: vi.fn(), error: message => { throw new Error(message) },
    stage: vi.fn(), save: vi.fn(), history: vi.fn(), resizeImage,
  })
  editor = kernel
  kernel.view.setProps({ handleScrollToSelection: () => true })
  const picture = host.querySelector('img')!, handle = host.querySelector('button')!
  vi.spyOn(picture, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 50))
  function pointer(type: string, x: number, button = 0) {
    const event = new MouseEvent(type, { button, clientX: x, clientY: x / 2, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    const target = type === 'pointerdown' ? handle : window
    target.dispatchEvent(event)
  }
  return { kernel, picture, pointer, resizeImage }
}

it.each(['Escape', 'blur', 'read-only'] as const)('discards the Word image preview and late release after %s', action => {
  const { kernel, picture, pointer, resizeImage } = fixture()
  pointer('pointerdown', 100)
  pointer('pointermove', 150)
  expect(picture.style.width).toBe('60mm')
  if (action === 'Escape') fireEvent.keyDown(kernel.view.dom, { key: 'Escape' })
  else if (action === 'blur') window.dispatchEvent(new Event('blur'))
  else kernel.setEditable(false)
  expect(picture.style.width).toBe('40mm')
  pointer('pointermove', 175)
  pointer('pointerup', 175)
  expect(resizeImage).not.toHaveBeenCalled()
})

it('ignores secondary-button drags and uses the final release position for a primary drag', () => {
  const { pointer, resizeImage } = fixture()
  pointer('pointerdown', 100, 2)
  pointer('pointermove', 150)
  pointer('pointerup', 150, 2)
  expect(resizeImage).not.toHaveBeenCalled()
  pointer('pointerdown', 100)
  pointer('pointermove', 125)
  pointer('pointerup', 150)
  expect(resizeImage).toHaveBeenCalledExactlyOnceWith(0, 60, 30)
})

it('locks the edited aspect ratio and lets a dimension be cleared while replacing it', () => {
  const onResize = vi.fn(async () => true)
  render(<WordImageSizeControls selected={image} busy={false} onResize={onResize} />)
  const width = screen.getByLabelText('图片宽（毫米）'), height = screen.getByLabelText('图片高（毫米）')
  const lock = screen.getByLabelText('锁定比例'), apply = screen.getByRole('button', { name: '应用图片尺寸' })
  fireEvent.click(lock)
  fireEvent.change(height, { target: { value: '30' } })
  fireEvent.click(lock)
  fireEvent.change(width, { target: { value: '' } })
  expect(width).toHaveValue(null)
  expect(apply).toBeDisabled()
  fireEvent.change(width, { target: { value: '60' } })
  expect(height).toHaveValue(45)
  fireEvent.click(apply)
  expect(onResize).toHaveBeenCalledExactlyOnceWith(0, 60, 45, undefined)
})
