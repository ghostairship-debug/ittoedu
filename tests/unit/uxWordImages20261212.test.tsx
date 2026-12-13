import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createDocx, editDocx, inspectDocx } from '../../src/main/workbench/office/docxContent'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { WordImageSizeControls } from '../../src/renderer/documentFiles/office/WordImageControls'

afterEach(cleanup)

it('keeps cleared Word alternative text empty when resizing a reopened image', async () => {
  let pkg = new OfficePackage(await createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '正文' }] }))
  editDocx(pkg, { format: 'docx', operation: 'edit', edits: [{
    type: 'insertImage', after: 0, name: 'diagram.png', mime: 'image/png', width: 40, height: 20, alt: '示意图',
    base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cLZsAAAAASUVORK5CYII=',
  }] })
  const images = () => inspectDocx(pkg).paragraphs[1].images!
  const onResize = vi.fn(async (image: number, width: number, height: number, alt?: string) => {
    editDocx(pkg, { format: 'docx', operation: 'edit', edits: [{ type: 'imageSize', image, width, height, alt }] })
    pkg = new OfficePackage(pkg.save())
    return true
  })
  const controls = () => <WordImageSizeControls selected={images()[0]} busy={false} onResize={onResize} />
  const view = render(controls())
  fireEvent.change(screen.getByLabelText('图片替代文字'), { target: { value: '' } })
  fireEvent.click(screen.getByText('应用图片尺寸'))
  expect(images()[0].alt).toBeUndefined()

  view.rerender(controls())
  fireEvent.change(screen.getByLabelText('图片宽（毫米）'), { target: { value: '60' } })
  fireEvent.click(screen.getByText('应用图片尺寸'))
  expect(images()[0]).toMatchObject({ width: 60, height: 30 })
  expect(images()[0].alt).toBeUndefined()
  expect(onResize).toHaveBeenLastCalledWith(0, 60, 30, undefined)
  expect(screen.getByLabelText('图片替代文字')).toHaveValue('')
})
