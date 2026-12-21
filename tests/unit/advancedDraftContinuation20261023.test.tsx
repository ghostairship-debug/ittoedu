// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxSourceEditor, type GlxSourceEditorHandle } from '../../src/renderer/glx/GlxSourceEditor'

afterEach(cleanup)

function editor() {
  const ref = createRef<GlxSourceEditorHandle>()
  const onCommit = vi.fn(async (_source: string, _revision: number) => {})
  const onDirtyChange = vi.fn()
  const view = (source = 'const n = 1', revision = 1, path = 'src/main.js') =>
    <GlxSourceEditor ref={ref} path={path} source={source} revision={revision}
      onCommit={onCommit} onDirtyChange={onDirtyChange} onClose={vi.fn()} />
  const ui = render(view())
  const area = () => ui.getByLabelText('原件源码') as HTMLTextAreaElement
  const type = (value: string) => fireEvent.change(area(), { target: { value } })
  const flush = async () => {
    let applied = false
    await act(async () => { applied = await ref.current!.flush() })
    return applied
  }
  return { ref, onCommit, onDirtyChange, area, type, flush, update: (...args: Parameters<typeof view>) => ui.rerender(view(...args)) }
}

it('retains a draft across an unrelated revision and submits it against the acknowledged current version', async () => {
  const edit = editor()
  edit.type('const n = 2')
  edit.update('const n = 1', 2)
  expect(edit.area().value).toBe('const n = 2')
  expect(edit.onCommit).not.toHaveBeenCalled()
  expect(await edit.flush()).toBe(true)
  expect(edit.onCommit).toHaveBeenCalledWith('const n = 2', 2)
  expect(edit.onDirtyChange).toHaveBeenLastCalledWith(false)
})

it.each(['src/main.js', 'src/other.js'])('keeps the local draft separate when the current source or owner changes to %s', async path => {
  const edit = editor()
  edit.type('const n = ')
  edit.update('const n = 42', 2, path)
  expect(await edit.flush()).toBe(false)
  expect(edit.area().value).toBe('const n = ')
  expect(edit.onCommit).not.toHaveBeenCalled()
  expect(edit.onDirtyChange).toHaveBeenLastCalledWith(true)
})

it('keeps rejected input available to retry and never submits a composition or an acknowledged change twice', async () => {
  const edit = editor()
  edit.type('const n = 3')
  fireEvent.compositionStart(edit.area())
  expect(await edit.flush()).toBe(false)
  fireEvent.compositionEnd(edit.area())
  expect(edit.onCommit).not.toHaveBeenCalled()
  edit.onCommit.mockRejectedValueOnce(new Error('请保留修改'))
  expect(await edit.flush()).toBe(false)
  expect(edit.area().value).toBe('const n = 3')
  await act(async () => {
    const first = edit.ref.current!.flush(), second = edit.ref.current!.flush()
    expect(await Promise.all([first, second])).toEqual([true, true])
  })
  edit.update('const n = 3', 2)
  expect(await edit.flush()).toBe(true)
  expect(edit.onCommit).toHaveBeenCalledTimes(2)
  expect(edit.onDirtyChange).toHaveBeenLastCalledWith(false)
})
