import { useState, useSyncExternalStore } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HtmlLightEditOverlay } from '../../src/renderer/documentFiles/html/HtmlLightEditOverlay'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'
import type { HtmlSelectedTarget } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = '' })

function selected(source: string, text: string, handle = 'text'): HtmlSelectedTarget {
  const start = source.indexOf(text)
  return { report: { handle, kind: 'text', rawText: text, domPath: [], sectionOrder: null,
    attributeName: null, rect: { x: 0, y: 0, width: 40, height: 20 }, scriptCreated: false },
  resolved: { handle, status: 'editable', locator: { documentId: 'doc', epoch: 'epoch', revision: 1,
    bindingVersion: 1, targetKind: 'text', elementSpan: { start: 0, end: source.length },
    valueSpan: { start, end: start + text.length }, attributeName: null, expectedRaw: text } } }
}

const source = '<p>原文字</p>'
const target = selected(source, '原文字')
const committed: DocumentSnapshot = { documentId: 'doc', epoch: 'epoch', revision: 1,
  model: { kind: 'text', source, resources: { assets: {}, components: {} } },
  binding: { kind: 'file', path: '/lesson.html', version: 'v1', bindingVersion: 1 },
  dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }

it('offers whole-picture adjustments on inline SVG and preserves the existing scale when flipping it', async () => {
  const graphic: HtmlSelectedTarget = {
    report: { ...target.report, kind: 'image', rawText: '', domPath: [{ name: 'svg', index: 0 }], scriptCreated: true,
      imageStyle: { rotate: '12deg', scale: '1.5 2', opacity: '0.6' } },
    resolved: { handle: 'image', status: 'editable', locator: { documentId: 'doc', epoch: 'epoch', revision: 1,
      bindingVersion: 1, targetKind: 'image', elementSpan: { start: 0, end: 0 }, valueSpan: null,
      attributeName: null, expectedRaw: '', liveImage: false } },
  }
  const onStyle = vi.fn().mockResolvedValue({ status: 'unchanged', revision: 1 })
  const onImage = vi.fn()
  render(<HtmlLightEditOverlay target={graphic} committed={committed} position={{ left: 8, top: 8 }}
    value="" onValue={vi.fn()} onText={vi.fn()} onImage={onImage} onStyle={onStyle} onClose={vi.fn()} />)
  expect(screen.getByRole('dialog', { name: '图片简易编辑' })).toBeVisible()
  expect(screen.queryByRole('button', { name: '替换图片' })).toBeNull()
  expect(screen.queryByLabelText('图片显示方式')).toBeNull()
  expect(screen.getByLabelText('不透明度（%）')).toHaveValue(60)
  fireEvent.click(screen.getByRole('button', { name: '向右旋转90°' }))
  expect(onStyle).toHaveBeenCalledWith({ rotate: '102deg' })
  const flip = screen.getByRole('button', { name: '水平翻转' })
  await waitFor(() => expect(flip).toBeEnabled())
  fireEvent.click(flip)
  expect(onStyle).toHaveBeenLastCalledWith({ scale: '-1.5 2' })
  await waitFor(() => expect(flip).toBeEnabled())
  expect(onImage).not.toHaveBeenCalled()
})

// Browser hit testing and edit-mode input arbitration run in htmlPaintAndInputBrowser20261025.
it('focuses the text editor, preserves its owner draft on Escape and returns focus without interrupting IME', () => {
  const drafts = new HtmlTextDrafts()
  const previous = document.createElement('button')
  previous.textContent = '返回预览'
  document.body.append(previous)
  previous.focus()
  function Owner() {
    const retained = useSyncExternalStore(drafts.subscribe, drafts.read)
    const [open, setOpen] = useState(true)
    return open ? <HtmlLightEditOverlay target={target} committed={committed} position={{ left: 8, top: 8 }}
      value={retained[0]?.value ?? target.report.rawText} onValue={value => drafts.change(target, source, value)}
      onText={vi.fn()} onImage={vi.fn()} onClose={() => setOpen(false)} /> : null
  }
  render(<Owner />)
  const input = screen.getByRole('textbox', { name: 'HTML 文字' })
  expect(input).toHaveFocus()
  fireEvent.change(input, { target: { value: '尚未应用的修改' } })
  fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(drafts.read()[0]?.value).toBe('尚未应用的修改')
  expect(previous).toHaveFocus()
  expect(drafts.prepare(source)).toEqual({ ready: true, source: '<p>尚未应用的修改</p>' })
})

it('leaves focus on a newly chosen view control when its editing overlay unmounts', () => {
  const props = { target, committed, position: { left: 8, top: 8 }, value: '原文字',
    onValue: vi.fn(), onText: vi.fn(), onImage: vi.fn(), onClose: vi.fn() }
  const previous = document.createElement('button')
  const nextView = document.createElement('button')
  document.body.append(previous, nextView)
  previous.focus()
  const mounted = render(<HtmlLightEditOverlay {...props} />)
  expect(screen.getByRole('textbox', { name: 'HTML 文字' })).toHaveFocus()
  nextView.focus()
  mounted.unmount()
  expect(nextView).toHaveFocus()
})

it('does not make the old retained input a conflict after that exact input has already been applied', () => {
  const drafts = new HtmlTextDrafts()
  drafts.change(target, source, '我的修改')
  const changed = '<p>新原文</p>'
  drafts.reconcile(changed)
  const conflict = drafts.read()[0]!
  expect(conflict.issue).toContain('复制草稿，重新选择文字并粘贴、应用')
  expect(conflict.issue).toContain('“放弃这份草稿”移除旧草稿后保存')
  const replacement = selected(changed, '新原文', 'reselected')
  drafts.change(replacement, changed, conflict.value)
  const applied = '<p>我的修改</p>'
  drafts.reconcile(applied)
  drafts.applied(replacement, changed, conflict.value)
  expect(drafts.prepare(applied)).toEqual({ ready: true, source: applied })
  expect(drafts.read()).toEqual([])
  drafts.discard(conflict.id)
  expect(drafts.prepare(applied)).toEqual({ ready: true, source: applied })
  expect(drafts.read()).toEqual([])
})
