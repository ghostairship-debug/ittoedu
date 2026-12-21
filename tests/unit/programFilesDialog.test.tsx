// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxSourceEditor, type GlxSourceEditorHandle } from '../../src/renderer/glx/GlxSourceEditor'

afterEach(cleanup)

const source = '<style>h1 { color: red }</style><h1>花谷</h1><script>const n = 3</script>'
const code = () => screen.getByLabelText<HTMLTextAreaElement>('原件源码')
const button = (name: string) => screen.getByRole('button', { name })

function setup(path = '路线.html', initial = source) {
  const ref = createRef<GlxSourceEditorHandle>()
  const commit = vi.fn(async (_next: string, _expectedRevision: number) => {})
  const dirty = vi.fn(), close = vi.fn()
  const editor = (source: string, revision: number) => <GlxSourceEditor ref={ref} path={path}
    source={source} revision={revision} onClose={close} onDirtyChange={dirty} onCommit={commit} />
  const view = render(editor(initial, 4))
  const change = (value: string) => fireEvent.change(code(), { target: { value } })
  return { commit, close, dirty, change, ref, rerender: (value: string, rev: number) => view.rerender(editor(value, rev)) }
}

it('selects the actual declaration in the source and applies only that property, keeping HTML and script text intact', async () => {
  const { commit, dirty } = setup()
  fireEvent.change(screen.getByLabelText('CSS 规则'), { target: { value: '0' } })
  fireEvent.change(screen.getByLabelText('CSS 属性'), { target: { value: '0' } })
  expect(code().value.slice(code().selectionStart, code().selectionEnd)).toBe('red')
  const field = screen.getByRole('textbox', { name: /^color/ })
  fireEvent.change(field, { target: { value: 'green' } })
  expect(code()).toHaveValue(source.replace('red', 'green'))
  expect(dirty).toHaveBeenLastCalledWith(true)
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, isComposing: true })
  expect(commit).not.toHaveBeenCalled()
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
  await waitFor(() => expect(commit).toHaveBeenCalledWith(source.replace('red', 'green'), 4))
  expect(dirty).toHaveBeenLastCalledWith(false)
})

it('keeps the draft visible after a failed save and closes only after the retry succeeds', async () => {
  const { commit, change, close, dirty } = setup()
  const next = source.replace('花谷', '湖畔')
  change(next)
  commit.mockRejectedValueOnce(new Error('网页构建失败'))
  fireEvent.click(button('返回画布'))
  expect(await screen.findByRole('alert')).toHaveTextContent('网页构建失败')
  expect(code()).toHaveValue(next)
  expect(close).not.toHaveBeenCalled()
  expect(dirty).toHaveBeenLastCalledWith(true)
  fireEvent.click(button('返回画布'))
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(commit).toHaveBeenCalledTimes(2)
  expect(commit).toHaveBeenLastCalledWith(next, 4)
})

it('does not write clean or discarded text and accepts a revision bump limited to another original', async () => {
  const { commit, change, ref, rerender } = setup('vote.js', 'let n = 3')
  expect(button('应用修改')).toBeDisabled()
  expect(await ref.current!.flush()).toBe(true)
  change('let n = 5')
  fireEvent.click(button('还原输入'))
  expect(code()).toHaveValue('let n = 3')
  expect(commit).not.toHaveBeenCalled()
  change('let n = 7')
  rerender('let n = 3', 6)
  await act(async () => { expect(await ref.current!.flush()).toBe(true) })
  expect(commit).toHaveBeenCalledExactlyOnceWith('let n = 7', 6)
})

it('coalesces an explicit save with a pending apply into a single write', async () => {
  const { change, commit, ref } = setup()
  const next = source.replace('花谷', '南山')
  change(next)
  let done!: () => void
  commit.mockImplementationOnce(() => new Promise<void>(resolve => { done = resolve }))
  fireEvent.click(button('应用修改'))
  await waitFor(() => expect(commit).toHaveBeenCalledOnce())
  const pending = ref.current!.flush()
  expect(button('返回画布')).toBeDisabled()
  await act(async () => { done(); expect(await pending).toBe(true) })
  expect(commit).toHaveBeenCalledExactlyOnceWith(next, 4)
})

it('leaves in-progress IME text in the draft when the workbench asks the active editor to save', async () => {
  const { commit, change, ref } = setup()
  fireEvent.compositionStart(code())
  change(source.replace('花谷', 'nan'))
  await act(async () => { expect(await ref.current!.flush()).toBe(false) })
  expect(commit).not.toHaveBeenCalled()
  expect(code()).toHaveValue(source.replace('花谷', 'nan'))
  fireEvent.compositionEnd(code())
  change(source.replace('花谷', '南山'))
  await act(async () => { expect(await ref.current!.flush()).toBe(true) })
  expect(commit).toHaveBeenCalledExactlyOnceWith(source.replace('花谷', '南山'), 4)
})
