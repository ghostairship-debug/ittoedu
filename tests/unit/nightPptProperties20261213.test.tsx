// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { EditorSession, SlideEditor } from '@web-ppt/editor'
import PptxGenJS from 'pptxgenjs'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { PptxFileEditor } from '../../src/renderer/documentFiles/office/PptxFileEditor'
import type { PptxFilePreviewProps } from '../../src/renderer/documentFiles/office/PptxFilePreview'
import type { PptxPreviewSnapshot } from '../../src/shared/workbench/officePreview'

// Use the real PPTX parser and selection. jsdom only supplies the two view callbacks.
let mounted: SlideEditor, session: EditorSession, snapshot: PptxPreviewSnapshot
vi.mock('@web-ppt/editor', async original => {
  const sdk = await original<typeof import('@web-ppt/editor')>()
  return { ...sdk, async openEditor(...args: Parameters<typeof sdk.openEditor>) {
    session = await sdk.openEditor(...args)
    session.mount = (element, options = {}) => {
      let slideId = options.slideId ?? session.editor.doc.slideOrder[0]
      mounted = {
        element, get slideId() { return slideId },
        setSlide(id: string) { slideId = id; session.editor.select({ kind: 'none' }); options.onSlideChange?.(id) },
        registerTextUi: () => () => {}, queryRunProps: () => null, setZoom() {}, destroy() {},
      } as unknown as SlideEditor
      return mounted
    }
    return session
  } }
})
vi.mock('../../src/renderer/documentFiles/office/PptxFilePreview', () => ({
  PptxFilePreview: ({ onPageChange }: PptxFilePreviewProps) => <button onClick={() => onPageChange?.(1)}>下一步</button>,
}))

beforeAll(async () => {
  const deck = new PptxGenJS()
  for (const title of ['第一页', '第二页']) deck.addSlide().addText(title, { x: 1, y: 1, w: 5, h: 1 })
  const bytes = await deck.write({ outputType: 'uint8array' })
  if (!(bytes instanceof Uint8Array)) throw new Error('PPTX bytes expected')
  const inspection = inspectOfficeContent(bytes, 'pptx')
  if (inspection.format !== 'pptx') throw new Error('PPTX inspection expected')
  snapshot = { binding: { path: 'deck.pptx', bindingVersion: 1, fileVersion: 'v1' }, bytes, inspection }
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function showPanel(onEdit = vi.fn(async () => {})) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  render(<PptxFileEditor name="deck.pptx" snapshot={snapshot} onEdit={onEdit} onCommit={vi.fn()}
    onDirtyChange={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()} onReload={vi.fn()} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '保存' })).toBeEnabled())
  const editor = session.editor, id = editor.doc.slides[editor.doc.slideOrder[0]].children[0]
  act(() => editor.select({ kind: 'elements', ids: [id], enteredGroup: null }))
  fireEvent.click(screen.getByRole('button', { name: '精细属性' }))
  expect(await screen.findByLabelText('对象文字')).toHaveValue('第一页')
}

it.each(['playback', 'canvas'])('drops the previous slide properties after %s navigation', async mode => {
  await showPanel()
  if (mode === 'playback') {
    fireEvent.click(screen.getByRole('button', { name: '播放' }))
    fireEvent.click(await screen.findByRole('button', { name: '下一步' }))
    fireEvent.click(screen.getByRole('button', { name: '返回编辑' }))
  } else act(() => mounted.setSlide(session.editor.doc.slideOrder[1]))
  expect(screen.getByRole('button', { name: '幻灯片 2' })).toHaveAttribute('aria-current', 'page')
  expect(screen.queryByLabelText('对象文字')).toBeNull()
})

it('prevents new property input being erased by an outstanding apply and keeps the draft on failure', async () => {
  let reject!: (error: Error) => void
  const edit = vi.fn(() => new Promise<void>((_, fail) => { reject = fail }))
  await showPanel(edit)
  const width = screen.getByLabelText('宽度')
  fireEvent.change(width, { target: { value: '8.5' } })
  const apply = screen.getByRole('button', { name: '应用修改' })
  await waitFor(() => expect(apply).toBeEnabled())
  fireEvent.click(apply)
  expect(edit).toHaveBeenCalledOnce()
  expect(width).toBeDisabled()
  expect(screen.getByLabelText('对象文字')).toBeDisabled()
  await act(async () => reject(new Error('更新失败')))
  expect(screen.getByRole('alert')).toHaveTextContent('更新失败')
  expect(width).toBeEnabled()
  expect(width).toHaveValue(8.5)
})
