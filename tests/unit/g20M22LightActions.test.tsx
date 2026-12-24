import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import PptxGenJS from 'pptxgenjs'
import { openEditor, type SlideEditor } from '@web-ppt/editor'
import { querySlideBackground } from '@web-ppt/edit-core'
import { HtmlSelectionToolbar } from '../../src/renderer/documentFiles/html/HtmlSelectionToolbar'
import type { HtmlSelectedTarget } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import { domTextFormatView } from '../../src/renderer/editing/quickbar/domTextFormatting'
import { PptxDesignTools } from '../../src/renderer/documentFiles/office/PptxDesignTools'
import { applyHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'
import type { HtmlPreviewEditOutcome } from '../../src/shared/workbench/htmlPreview'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

afterEach(cleanup)

function inlineText(rejected = false) {
  let source = '<span style="font-size: 20px; line-height: 24.4px;">Text</span>', revision = 1
  const readStyle = () => {
    const span = new DOMParser().parseFromString(source, 'text/html').querySelector('span')!
    return Object.fromEntries([...span.style].map(key => [key, span.style.getPropertyValue(key)]))
  }
  const onStyle = vi.fn(async (patch: Record<string, string | null>): Promise<HtmlPreviewEditOutcome> => {
    if (rejected) return { status: 'rejected', reason: 'source-changed' }
    const result = applyHtmlSourceEdit(source, { type: 'style', target: { kind: 'element', from: 0, to: source.length }, patch })
    if (!result.ok) throw new Error(result.message)
    source = result.source
    return { status: 'applied', revision: ++revision, dirty: true, savedRevision: null,
      patch: { handle: 'leaf', kind: 'text', value: 'Text' } }
  })
  function draw(geometry = true, composing = false) {
    const identity = { documentId: 'html', epoch: 'one', revision, bindingVersion: 1 }
    const committed: DocumentSnapshot = { ...identity, model: { kind: 'text', source, resources: { assets: {}, components: {} } },
      binding: { kind: 'file', path: '/page.html', version: 'v1', bindingVersion: 1 }, dirty: revision > 1,
      saving: false, recoverable: true, undoDepth: revision - 1, redoDepth: 0 }
    const start = source.indexOf('Text')
    const target: HtmlSelectedTarget = {
      report: { handle: 'leaf', kind: 'text', rawText: 'Text', domPath: [{ name: 'span', index: 0 }], sectionOrder: null,
        attributeName: null, scriptCreated: false, rect: { x: 100, y: 100, width: 100, height: 30 },
        authoring: { authorKey: 'leaf', record: { kind: 'text', overrides: {},
          binding: { kind: 'dom', path: [{ tag: 'span', index: 0 }], baseline: 'Text' } } },
        geometry: geometry ? { frame: { width: 100, height: 30, transform: [1, 0, 0, 1, 0, 0] },
          parentToInstance: [1, 0, 0, 1, 0, 0], author: {}, boxInsets: { width: 0, height: 0 } } : undefined },
      resolved: { handle: 'leaf', status: 'editable', locator: { ...identity, targetKind: 'text', attributeName: null,
        elementSpan: { start: 0, end: source.length }, valueSpan: { start, end: start + 4 }, expectedRaw: 'Text' } },
    }
    return <HtmlSelectionToolbar target={target} committed={committed}
      lease={{ ...identity, loadId: 'load', leaseId: 'lease', url: 'file:///page.html' }}
      anchor={{ left: 100, top: 100, width: 100, height: 30 }} bounds={{ left: 0, top: 0, right: 800, bottom: 600 }}
      editing={false} composing={composing} displayOnly={false} partialSource style={readStyle()}
      onEdit={vi.fn()} onStyle={onStyle} prepareTarget={async () => target} />
  }
  return { draw, readStyle, onStyle }
}

it('M22 keeps the chosen font and local line spacing across reselection and bold on an inline leaf', async () => {
  const { draw, readStyle, onStyle } = inlineText()
  const ui = render(draw())
  expect(screen.queryByRole('button', { name: /点按切换为/ })).toBeNull()
  const font = screen.getByRole('combobox', { name: '字体' })
  expect(within(font).getByRole('option', { name: '微软雅黑' })).toHaveValue('Microsoft YaHei')
  await act(async () => { fireEvent.change(font, { target: { value: 'Microsoft YaHei' } }) })
  expect(onStyle).toHaveBeenLastCalledWith({ 'font-family': 'Microsoft YaHei' })
  ui.rerender(draw())
  fireEvent.click(screen.getByRole('button', { name: '更多文字属性' }))
  fireEvent.change(screen.getByLabelText('HTML 行距'), { target: { value: 'calc(1.22em + 8px)' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '应用属性' })) })
  ui.unmount()
  const next = render(draw())
  expect(domTextFormatView('Text', readStyle(), false).style.lineSpacing).toBe(8)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '加粗' })) })
  next.unmount()
  render(draw())
  expect(screen.getByRole('button', { name: '加粗' })).toHaveAttribute('aria-pressed', 'true')
  expect(domTextFormatView('Text', readStyle(), false).style.lineSpacing).toBe(8)
  fireEvent.click(screen.getByRole('button', { name: '更多文字属性' }))
  expect(screen.getByLabelText('HTML 行距')).toHaveAttribute('placeholder', 'calc(1.22em + 8px)')
  expect(readStyle()['font-family']).toContain('Microsoft YaHei')
})

it('M22 offers formatting on static text without geometry, blocks it during composition and preserves rejected input', async () => {
  const { draw, readStyle, onStyle } = inlineText(true)
  const before = readStyle(), ui = render(draw(false))
  expect(screen.getByRole('combobox', { name: '字体' })).toBeEnabled()
  expect(screen.getByRole('button', { name: '加粗' })).toBeEnabled()
  ui.rerender(draw(true, true))
  expect(screen.getByRole('button', { name: '加粗' })).toBeDisabled()
  expect(onStyle).not.toHaveBeenCalled()
  ui.rerender(draw())
  fireEvent.click(screen.getByRole('button', { name: '更多文字属性' }))
  fireEvent.change(screen.getByLabelText('HTML 行距'), { target: { value: '32px' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '应用属性' })) })
  expect(screen.getByRole('alert')).toHaveTextContent('源码已变化')
  expect(screen.getByLabelText('HTML 行距')).toHaveValue('32px')
  expect(onStyle).toHaveBeenCalledExactlyOnceWith({ 'line-height': '32px' })
  expect(readStyle()).toEqual(before)
})

async function pageTools() {
  const ppt = new PptxGenJS()
  ppt.addSlide(); ppt.addSlide()
  const bytes = await ppt.write({ outputType: 'uint8array' })
  if (!(bytes instanceof Uint8Array)) throw new Error('Expected PPT fixture bytes')
  const session = await openEditor(bytes)
  const { editor } = session, [page, other] = editor.doc.slideOrder
  const onError = vi.fn(), chooseBackgroundImage = vi.fn<SlideEditor['chooseBackgroundImage']>(async () => null)
  const view: Pick<SlideEditor, 'chooseBackgroundImage'> = { chooseBackgroundImage }
  let current = page
  function draw(disabled = false) {
    return <PptxDesignTools editor={editor} page={page} disabled={disabled} currentView={() => view as SlideEditor}
      canvas={apply => {
        try { apply(editor, current) } catch (error) { onError(error) }
      }} onError={onError} />
  }
  const ui = render(draw())
  return { session, chooseBackgroundImage, onError, refresh: (disabled = false) => ui.rerender(draw(disabled)),
    switchPage: () => { current = other }, background: (index: number) => querySlideBackground(editor.doc, [editor.doc.slideOrder[index]]) }
}

it('M22 applies and restores the current slide background without a selected object', async () => {
  const { session, chooseBackgroundImage, refresh, background, onError } = await pageTools()
  try {
    const color = screen.getByLabelText('当前页背景色')
    expect(screen.getByLabelText('点击对象跳转到幻灯片')).toBeDisabled()
    expect(screen.getByRole('button', { name: '恢复背景' })).toBeDisabled()
    fireEvent.change(color, { target: { value: '#f6ead3' } })
    refresh()
    expect(color).toHaveValue('#f6ead3')
    expect(background(0).direct).toBe(true)
    expect(background(1).direct).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '恢复背景' }))
    refresh()
    expect(background(0).direct).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '背景图片' }))
    expect(chooseBackgroundImage).toHaveBeenCalledTimes(1)
    refresh(true)
    expect(color).toBeDisabled()
    expect(screen.getByRole('button', { name: '背景图片' })).toBeDisabled()
    expect(onError).not.toHaveBeenCalled()
  } finally { session.dispose() }
})

it('M22 refuses a captured page action when the slide changed and reports the reason', async () => {
  const { session, chooseBackgroundImage, onError, switchPage, background } = await pageTools()
  try {
    switchPage()
    fireEvent.click(screen.getByRole('button', { name: '背景图片' }))
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: '当前页已变化，请重新打开工具。' }))
    expect(chooseBackgroundImage).not.toHaveBeenCalled()
    expect(background(0).direct).toBe(false)
    expect(background(1).direct).toBe(false)
  } finally { session.dispose() }
})
