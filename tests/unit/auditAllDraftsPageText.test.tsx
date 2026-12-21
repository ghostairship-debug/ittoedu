// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxSourceEditor, type GlxSourceEditorHandle } from '../../src/renderer/glx/GlxSourceEditor'

afterEach(cleanup)

it('CA286 retains picked copy across blur and a failed return, then applies the page-wide replacement exactly once', async () => {
  const source = '<main><p>original</p><p id="selected">original</p><aside>保持</aside></main>'
  const ref = createRef<GlxSourceEditorHandle>(), onClose = vi.fn()
  const onCommit = vi.fn(async (_source: string, _revision: number) => {}).mockRejectedValueOnce(new Error('未写入'))
  render(<GlxSourceEditor ref={ref} path="index.html" source={source} revision={4}
    previewUrl="about:blank" point={{ x: .5, y: .5 }} onDirtyChange={() => {}} onClose={onClose} onCommit={onCommit} />)
  const frame = screen.getByTitle<HTMLIFrameElement>('原件画面')
  const post = vi.spyOn(frame.contentWindow!, 'postMessage')
  fireEvent.load(frame)
  const { request } = post.mock.calls[0][0]
  const path = [
    { name: 'html', index: 0, id: '', className: '' }, { name: 'body', index: 1, id: '', className: '' },
    { name: 'main', index: 0, id: '', className: '' }, { name: 'p', index: 1, id: 'selected', className: '' },
  ]
  const data = { type: 'glx.edit.hit', request, path, box: path, text: 'original', display: 'block', translate: 'none',
    inverse: [1, 0, 0, 1], rect: { x: 0, y: 32, width: 144, height: 32 } }
  act(() => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data })) })
  post.mockRestore()
  const field = screen.getByRole('textbox', { name: '选中文字' })
  fireEvent.change(field, { target: { value: 'teacher draft' } })
  fireEvent.blur(field)
  expect(onCommit).not.toHaveBeenCalled()
  expect(screen.getByLabelText('原件源码')).toHaveValue(source.replace('>original</p><aside>', '>teacher draft</p><aside>'))
  fireEvent.click(screen.getByRole('button', { name: /在整个网页原件中替换/ }))
  const expected = source.replaceAll('original', 'teacher draft')
  expect(screen.getByLabelText('原件源码')).toHaveValue(expected)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /返回画布/ })) })
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent('未写入')
  expect(screen.getByLabelText('原件源码')).toHaveValue(expected)
  await act(async () => { expect(await ref.current!.flush()).toBe(true) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /返回画布/ })) })
  expect(onCommit.mock.calls).toEqual([[expected, 4], [expected, 4]])
  expect(onClose).toHaveBeenCalledOnce()
})
