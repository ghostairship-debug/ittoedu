import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxTurnUndo } from '../../src/renderer/workbench/GlxTurnUndo'
import { ExecutionChangeReview } from '../../src/renderer/workbench/ExecutionChangeReview'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ElementChangeView, ExecutionDesktopAPI } from '../../src/shared/workbench/executionDesktop'

afterEach(cleanup)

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
