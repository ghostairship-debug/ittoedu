// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxSourceEditor, type GlxSourceEditorHandle } from '../../src/renderer/glx/GlxSourceEditor'

afterEach(cleanup)

it('keeps unfinished source on close, including IME input and a concurrent edit, until explicit discard', async () => {
  const ref = createRef<GlxSourceEditorHandle>()
  const onCommit = vi.fn(async () => {}), onDirtyChange = vi.fn(), onClose = vi.fn()
  const editor = (source: string, revision: number) => <GlxSourceEditor
    ref={ref} path="app.js" source={source} revision={revision} onClose={onClose} onDirtyChange={onDirtyChange} onCommit={onCommit} />
  const view = render(editor('const name = "原稿"', 4))
  const input = screen.getByLabelText('原件源码')
  const back = screen.getByRole('button', { name: /返回画布/ })
  fireEvent.compositionStart(input)
  fireEvent.change(input, { target: { value: 'const name = "正在输入"' } })
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await act(async () => { expect(await ref.current!.flush()).toBe(false) })
  expect(screen.getByRole('alert')).toHaveTextContent('输入法')
  expect(input).toHaveValue('const name = "正在输入"')
  fireEvent.compositionEnd(input)
  view.rerender(editor('const name = "协作者"', 5))
  await act(async () => { fireEvent.click(back) })
  expect(screen.getByRole('alert')).toHaveTextContent('源文件已在其他地方改变')
  expect(input).toHaveValue('const name = "正在输入"')
  expect(onClose).not.toHaveBeenCalled()
  expect(onCommit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /还原输入/ }))
  expect(input).toHaveValue('const name = "协作者"')
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  await act(async () => { fireEvent.click(back) })
  expect(onClose).toHaveBeenCalledOnce()
  expect(onCommit).not.toHaveBeenCalled()
})

it('does not dispatch the same source again when Main asks to preserve immediately after close has drained it', async () => {
  const ref = createRef<GlxSourceEditorHandle>()
  const onCommit = vi.fn(async (_next: string, _revision: number) => {})
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('工程已更新'))
  render(<GlxSourceEditor ref={ref} path="page.html" source="<h1>原稿</h1>" revision={1}
    onClose={vi.fn()} onDirtyChange={vi.fn()} onCommit={onCommit} />)
  fireEvent.change(screen.getByLabelText('原件源码'), { target: { value: '<h1>草稿</h1>' } })
  await act(async () => {
    expect(await ref.current!.flush()).toBe(true)
    expect(await ref.current!.flush()).toBe(true)
  })
  expect(onCommit).toHaveBeenCalledExactlyOnceWith('<h1>草稿</h1>', 1)
})
