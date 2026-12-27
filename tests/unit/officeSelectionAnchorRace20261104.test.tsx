// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { OfficeSelectionHost, OfficeSelectionTools } from '../../src/renderer/documentFiles/office/OfficeSelectionTools'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

test('a Word card shows the exact text it opened on even after the selection moves', async () => {
  const viewport = document.createElement('div')
  viewport.getBoundingClientRect = () => new DOMRect(100, 150, 600, 400)
  const tools = (paragraph: number, text: string) => <OfficeSelectionHost.Provider value={{ path: 'birds.docx', prepare: async () => true }}>
    <OfficeSelectionTools active viewport={() => viewport} selectionKey={String(paragraph)}
      measure={() => ({ left: 200, top: 280, width: 32, height: 18 })}
      selection={{ scope: 'paragraph', label: `第 ${paragraph + 1} 段 · 所选文字`, text, focus: { paragraph },
        editScope: { format: 'docx', start: { paragraph, offset: 5 }, end: { paragraph, offset: 5 + text.length } } }} />
  </OfficeSelectionHost.Provider>
  const view = render(tools(3, '灰雁'))
  fireEvent.click(await screen.findByRole('button', { name: 'AI 修改' }))
  const card = screen.getByRole('dialog', { name: 'AI 修改：第 4 段 · 所选文字' })
  expect(within(card).getByLabelText('AI 修改要求')).toHaveFocus()
  view.rerender(tools(1, '白鹭'))
  expect(within(card).getByTitle('灰雁')).toHaveTextContent('选中的文字「灰雁」')
  expect(within(card).getByRole('checkbox', { name: '仅修改此选区' })).not.toBeChecked()
})

test('a PowerPoint card shows the selected substring and returns focus to the replacement canvas unless the user moved on', async () => {
  const viewport = document.createElement('div')
  viewport.getBoundingClientRect = () => new DOMRect(100, 150, 600, 400)
  const { getByLabelText } = render(<OfficeSelectionHost.Provider value={{ path: 'deck.pptx', prepare: async () => true }}>
    <input aria-label="其他输入" />
    <OfficeSelectionTools active viewport={() => viewport} selectionKey="title" focusEditor={() => viewport.focus()}
      measure={() => ({ left: 200, top: 280, width: 32, height: 18 })}
      selection={{ scope: 'object', label: '第 3 页 · 所选文字', text: '变化', focus: { page: 2, shapeIds: ['3'] },
        editScope: { format: 'pptx', page: 2, part: 'ppt/slides/slide3.xml', shapeIds: ['3'],
          text: [{ paragraph: 0, run: 0, from: 2, to: 4, prefix: '记录', suffix: '' }] } }} />
  </OfficeSelectionHost.Provider>)
  document.body.append(viewport)
  viewport.tabIndex = -1
  const open = async () => {
    const title = document.createElement('input')
    viewport.append(title); title.focus()
    fireEvent.click(await screen.findByRole('button', { name: 'AI 修改' }))
    const card = screen.getByRole('dialog', { name: 'AI 修改：第 3 页 · 所选文字' })
    expect(within(card).getByTitle('变化')).toHaveTextContent('选中的文字「变化」')
    title.remove()
    fireEvent.click(within(card).getByRole('button', { name: '关闭 AI 卡' }))
  }
  await open()
  await waitFor(() => expect(viewport).toHaveFocus())
  await open()
  const other = getByLabelText('其他输入')
  other.focus()
  await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
  expect(other).toHaveFocus()
  viewport.remove()
})

test('a new Office selection does not expose the old toolbar over the next click', () => {
  const frames = new Map<number, FrameRequestCallback>(); let next = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++next, callback); return next })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(266)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(34)
  const viewport = document.createElement('div'); document.body.append(viewport)
  viewport.getBoundingClientRect = () => ({ left: 400, top: 280, right: 1200, bottom: 800, width: 800, height: 520, x: 400, y: 280, toJSON() {} })
  const selection = { scope: 'object' as const, focus: { page: 0, shapeIds: ['one'] }, label: 'object' }
  const renderTools = (identity: string, top: number) => <OfficeSelectionHost.Provider value={{ path: 'deck.pptx', prepare: async () => true }}>
    <OfficeSelectionTools active selection={selection} selectionKey={identity} viewport={() => viewport}
      measure={() => ({ left: 427, top, width: 289, height: 58 })} aboveOffset={32} />
  </OfficeSelectionHost.Provider>
  const runFrame = () => { const pending = [...frames.values()]; frames.clear(); act(() => pending.forEach(fn => fn(0))) }
  const view = render(renderTools('shape', 398)); runFrame()
  const oldBar = screen.getByRole('toolbar', { name: '选中内容快捷工具' }).parentElement!
  expect(Number.parseFloat(oldBar.style.top)).toBe(332)
  // The old bar spans y=332..366, including the next text click at (478, 340).
  view.rerender(renderTools('text', 312))
  expect(screen.queryByRole('toolbar', { name: '选中内容快捷工具' })).toBeNull()
  runFrame()
  const newBar = screen.getByRole('toolbar', { name: '选中内容快捷工具' }).parentElement!
  const top = Number.parseFloat(newBar.style.top), left = Number.parseFloat(newBar.style.left)
  expect(left > 478 || left + 266 < 478 || top > 340 || top + 34 < 340).toBe(true)
  expect(screen.getByRole('button', { name: 'AI 修改' })).toBeEnabled()
  viewport.remove()
})
