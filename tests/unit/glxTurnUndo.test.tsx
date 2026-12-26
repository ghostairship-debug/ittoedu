import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxTurnUndo } from '../../src/renderer/workbench/GlxTurnUndo'
import { ExecutionChangeReview } from '../../src/renderer/workbench/ExecutionChangeReview'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ElementChangeView, ExecutionDesktopAPI } from '../../src/shared/workbench/executionDesktop'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('shows the latest confirmed GLX turn and reports partial undo without applying anything to another turn', async () => {
  const conversation = { messages: [{ role: 'user', messageId: 'request' }, { role: 'assistant', messageId: 'reply' }] } as ConversationRecord
  const change: ElementChangeView = { submissionId: 'request', fields: ['标题 横坐标'], state: 'applied' }
  const revertElement = vi.fn(async () => {
    change.state = 'undone'
    change.fields = ['标题 横坐标', '跳过 标题 纵坐标']
    return { status: 'applied' as const, change: { ...change } }
  })
  const api = { elementChange: async () => ({ ...change }), revertElement } as unknown as ExecutionDesktopAPI
  const { rerender } = render(<GlxTurnUndo api={api} conversation={conversation} busy />)
  expect(screen.queryByRole('button')).toBeNull()
  rerender(<GlxTurnUndo api={api} conversation={conversation} busy={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '撤回这次 AI 修改' }))
  expect(await screen.findByRole('button', { name: '重做这次 AI 修改' })).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('跳过 标题 纵坐标')
  expect(revertElement).toHaveBeenCalledExactlyOnceWith({ submissionId: 'request', direction: 'undo' })
})

it('lets the host recheck a blocked undo after a matching document edit without reading a plan on each edit', async () => {
  const conversation = { messages: [{ role: 'user', messageId: 'request' }] } as ConversationRecord
  const original: ElementChangeView = { submissionId: 'request', epoch: 'opened', revision: 1, state: 'applied', fields: ['标题 横坐标'] }
  let current = original
  const elementChange = vi.fn(async () => structuredClone(current))
  const revertElement = vi.fn(async () => {
    if (current.unavailable) return { status: 'unavailable' as const, message: current.unavailable }
    current = { ...current, state: 'undone', revision: 6 }
    return { status: 'applied' as const, change: current }
  })
  const api = { elementChange, revertElement } as unknown as ExecutionDesktopAPI
  const stop = vi.fn()
  let emit: (event: unknown) => void = () => {}
  vi.stubGlobal('desktopAPI', { documents: { subscribe: (listener: typeof emit) => { emit = listener; return stop } } })
  const { rerender, unmount } = render(<GlxTurnUndo api={api} conversation={conversation} busy={false} />)
  const undo = await screen.findByRole('button', { name: '撤回这次 AI 修改' })
  current = { ...current, revision: 2, fields: ['跳过 标题 横坐标'], unavailable: '保留后续修改，跳过 标题 横坐标' }
  fireEvent.click(undo)
  await waitFor(() => expect(screen.getByText('涉及的字段').parentElement).toHaveTextContent('跳过 标题 横坐标'))
  expect(screen.getByRole('status')).toHaveTextContent('跳过 标题 横坐标')
  expect(undo).toBeDisabled()
  const previous = elementChange.mock.calls.length
  act(() => {
    emit({ type: 'changed', snapshot: { epoch: 'other', revision: 3 } })
    emit({ type: 'state', head: { epoch: 'opened', revision: 2 } })
  })
  expect(undo).toBeDisabled()
  current = { ...original, revision: 5 }
  act(() => {
    for (const revision of [3, 4, 5]) emit({ type: 'updated', head: { epoch: 'opened', revision } })
  })
  expect(elementChange).toHaveBeenCalledTimes(previous)
  expect(undo).toBeEnabled()
  expect(screen.getByRole('status')).not.toHaveTextContent('跳过 标题 横坐标')
  rerender(<GlxTurnUndo api={api} conversation={conversation} busy />)
  rerender(<GlxTurnUndo api={api} conversation={conversation} busy={false} />)
  await screen.findByText('涉及的字段')
  expect(screen.getByRole('status')).not.toHaveTextContent('跳过 标题 横坐标')
  fireEvent.click(undo)
  await screen.findByRole('button', { name: '重做这次 AI 修改' })
  expect(revertElement).toHaveBeenCalledTimes(2)
  expect(revertElement).toHaveBeenLastCalledWith({ submissionId: 'request', direction: 'undo' })
  act(() => emit({ type: 'closed', epoch: 'opened' }))
  expect(screen.queryByRole('button', { name: '重做这次 AI 修改' })).toBeNull()
  unmount()
  expect(stop).toHaveBeenCalled()
})

it('keeps a refused undo visible if the original tracker disappears and never attributes it to the next turn', async () => {
  const conversation = { messages: [{ role: 'user', messageId: 'request' }] } as ConversationRecord
  const elementChange = vi.fn(async (submissionId: string): Promise<ElementChangeView> => ({
    submissionId, state: 'applied', fields: ['标题 横坐标'],
  }))
  const message = '没有可定位的卡片修改，请查看文档历史。'
  const api = { elementChange, revertElement: async () => ({ status: 'unavailable', message }) } as unknown as ExecutionDesktopAPI
  const { rerender } = render(<GlxTurnUndo api={api} conversation={conversation} busy={false} />)
  const undo = await screen.findByRole('button', { name: '撤回这次 AI 修改' })
  elementChange.mockResolvedValueOnce({ submissionId: 'request', state: 'none', fields: [] })
  fireEvent.click(undo)
  await waitFor(() => expect(screen.queryByRole('button', { name: '撤回这次 AI 修改' })).toBeNull())
  expect(screen.getByText(message, { exact: false })).toBeVisible()
  const next = { messages: [{ role: 'user', messageId: 'next' }] } as ConversationRecord
  rerender(<GlxTurnUndo api={api} conversation={next} busy={false} />)
  await screen.findByRole('button', { name: '撤回这次 AI 修改' })
  expect(screen.queryByText(message, { exact: false })).toBeNull()
})

it('keeps a rejected document lookup dismissible in change review without starting a rollback', async () => {
  const rollback = vi.fn(), locate = vi.fn(async () => { throw new Error('closed') })
  render(<ExecutionChangeReview runId="run" rollback={rollback} onLocateDocument={locate} loadPage={async () => ({
    total: 1, files: [{ path: 'a.html', entryIds: ['1'] }], entries: [{ source: 'host-document', name: 'file.patch',
      runId: 'run', callId: '1', entryId: '1', path: 'a.html', documentId: 'original', status: 'applied', availability: 'ready' }],
  })} />)
  fireEvent.click(await screen.findByRole('button', { name: '定位文档' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('无法定位')
  expect(locate).toHaveBeenCalledWith('original')
  fireEvent.click(screen.getByRole('button', { name: '关闭提示' }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(rollback).not.toHaveBeenCalled()
})

it('renders a conflict as inert human and proposal text without offering rollback', async () => {
  const { container } = render(<ExecutionChangeReview runId="run" rollback={vi.fn()} loadPage={async () => ({
    total: 1, files: [{ path: 'a.html', entryIds: ['1'] }], entries: [{ source: 'host-document', name: 'file.write',
      runId: 'run', callId: '1', entryId: '1', path: 'a.html', status: 'failed', availability: 'conflict',
      preview: { before: '<p>保留本稿</p>', after: '<script>提议</script>', truncated: false } }],
  })} />)
  expect(await screen.findByText('保留的手改')).toBeTruthy()
  expect(screen.getByText('<script>提议</script>')).toBeTruthy()
  expect(container.querySelector('script')).toBeNull()
  expect(screen.queryByRole('button', { name: '回退此项' })).toBeNull()
})
