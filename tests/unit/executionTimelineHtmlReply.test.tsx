import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionTimeline } from '../../src/renderer/workbench/ExecutionTimeline'
import { HTML_DRAFT_COMMIT_ITEM_ID, type ExecutionItem, type ExecutionProjection } from '../../src/shared/workbench/executionEvents'
import { ExecutionTimelineReadModel } from '../../src/shared/workbench/executionTimelineReadModel'
import type { ExecutionTimelineWindowControl } from '../../src/shared/workbench/executionTimelineWindow'

afterEach(cleanup)
const first = '<!doctype html>\r\n<html><head><title>课堂甲</title></head><body><button>开启实验</button><script>runExample()</script></body></html>'
const second = '<!doctype html><html><head><title>课堂乙</title></head><body>第二页</body></html>'
const open = () => screen.getByRole('button', { name: '作为网页打开' })
function reply(text: string): ExecutionItem {
  return { taskId: 'task', itemId: 'request:text.delta', runId: 'run', type: 'text', source: 'builtin', time: 1, sequence: 1,
    data: { label: '最终回答', status: 'completed' }, content: [{ kind: 'text', text }] }
}
function projection(answer: ExecutionItem, extra: ExecutionItem[] = []): ExecutionProjection {
  return { conversationId: 'reply', cursor: 3, items: [answer, ...extra,
    { ...reply(''), sequence: 3, time: 3, type: 'run.end', itemId: 'end', data: { status: 'completed' }, content: [] }] }
}
function timeline(text: string): ExecutionTimelineWindowControl {
  const reader = new ExecutionTimelineReadModel(projection(reply(text)))
  return { page: reader.entryPage(), readBody: vi.fn(async input => reader.readBody(input)),
    readPage: async input => reader.entryPage(input), readGroup: async input => reader.groupPage(input) }
}

it.each([['builtin', 'document.commit'], ['external-mcp', 'edit']] as const)(
  'shows %s candidate paths outside the collapsed log without opening a draft', (source, type) => {
    const paths = '展览/index.html\n展览/亲子、夜游.html'
    const answer = { ...reply('已完成。'), source }
    const notice: ExecutionItem = { ...reply(paths), source, type, itemId: HTML_DRAFT_COMMIT_ITEM_ID,
      sequence: 2, time: 2, data: { status: 'partial', label: '有多个网页入口，未自动打开' } }
    const reader = new ExecutionTimelineReadModel(projection(answer, [notice]))
    const onLocateDocument = vi.fn()
    render(<ExecutionTimeline window={{ page: reader.entryPage(), readBody: async input => reader.readBody(input),
      readPage: async input => reader.entryPage(input), readGroup: async input => reader.groupPage(input) }}
      onLocateDocument={onLocateDocument} />)
    const candidates = screen.getByLabelText('网页接收提示').querySelector('pre')
    expect(candidates).toBeVisible()
    expect(candidates?.textContent).toBe(paths)
    expect(screen.getByText('有多个网页入口，未自动打开')).toBeVisible()
    expect(screen.getByLabelText('工具组').querySelector('details')).not.toHaveAttribute('open')
    expect(screen.queryByRole('button', { name: /打开草稿/ })).toBeNull()
    expect(onLocateDocument).not.toHaveBeenCalled()
  })

it('keeps the HTML in a completed response inert until the user opens it next to Copy', async () => {
  const onOpenHtmlReply = vi.fn(async () => {})
  const window = timeline('这是原件。\r\n```html\r\n' + first + '\r\n```\r\n说明。')
  render(<ExecutionTimeline window={window} onOpenHtmlReply={onOpenHtmlReply} />)
  expect(onOpenHtmlReply).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '开启实验' })).toBeNull()
  expect(screen.getByRole('button', { name: '复制内容' }).parentElement).toContainElement(open())
  fireEvent.click(open())
  await waitFor(() => expect(onOpenHtmlReply).toHaveBeenCalledWith('run', first))
  expect(window.readBody).not.toHaveBeenCalled()
})

it('lets the author choose one complete document by title without opening its neighbour', async () => {
  const onOpenHtmlReply = vi.fn(async () => {})
  render(<ExecutionTimeline projection={projection(reply(first + '\n第二份\n' + second))} onOpenHtmlReply={onOpenHtmlReply} />)
  expect(screen.getByRole('button', { name: /作为网页打开.*课堂甲/ })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: /作为网页打开.*课堂乙/ }))
  await waitFor(() => expect(onOpenHtmlReply).toHaveBeenCalledWith('run', second, '课堂乙'))
  expect(onOpenHtmlReply).toHaveBeenCalledTimes(1)
})

it('keeps a path or long choice title out of the subtitle without changing the document source', async () => {
  const onOpenHtmlReply = vi.fn(async () => {})
  const pageA = first.replace('课堂甲', '../目录/index.html')
  const pageB = second.replace('课堂乙', '水'.repeat(40) + '乙')
  render(<ExecutionTimeline projection={projection(reply(pageA + '\n第二份\n' + pageB))} onOpenHtmlReply={onOpenHtmlReply} />)
  fireEvent.click(screen.getByRole('button', { name: /作为网页打开.*index.html/ }))
  await waitFor(() => expect(onOpenHtmlReply).toHaveBeenCalledWith('run', pageA, '网页 1'))
  fireEvent.click(screen.getByRole('button', { name: /作为网页打开.*乙/ }))
  await waitFor(() => expect(onOpenHtmlReply).toHaveBeenCalledWith('run', pageB, '水'.repeat(20) + '…' + '水'.repeat(9) + '乙'))
})

it('defers long body reads and discovers an offscreen alternative before choosing a page', async () => {
  const onOpenHtmlReply = vi.fn(async () => {})
  const long = second.replace('第二页', '后文'.repeat(9000) + '全文尾部')
  const window = timeline(first + '\n另一种方案\n' + long)
  render(<ExecutionTimeline window={window} onOpenHtmlReply={onOpenHtmlReply} />)
  expect(window.readBody).not.toHaveBeenCalled()
  fireEvent.click(open())
  const choose = await screen.findByRole('button', { name: /作为网页打开.*课堂乙/ })
  expect(window.readBody).toHaveBeenCalledWith({ runId: 'run', itemId: 'request:text.delta', part: 0, complete: true })
  expect(onOpenHtmlReply).not.toHaveBeenCalled()
  fireEvent.click(choose)
  await waitFor(() => expect(onOpenHtmlReply).toHaveBeenCalledWith('run', long, '课堂乙'))
  expect(window.readBody).toHaveBeenCalledTimes(1)
})

it('reads an offloaded reply only after explicit expansion, and reports open failures', async () => {
  const blob = { ...reply(''), content: [{ kind: 'blob' as const, ref: { id: 'b'.repeat(64), bytes: 420, mime: 'text/plain;charset=utf-8' as const } }] }
  const readBlob = vi.fn(async () => second)
  render(<ExecutionTimeline projection={projection(blob)} readBlob={readBlob}
    onOpenHtmlReply={async () => { throw new Error('此会话已关闭。') }} />)
  expect(readBlob).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /读取完整内容/ }))
  fireEvent.click(await screen.findByRole('button', { name: '作为网页打开' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('此会话已关闭。')
  expect(readBlob).toHaveBeenCalledTimes(1)
})

it('does not offer ordinary text, user input, tool output, reasoning, incomplete replies or existing draft receipts', () => {
  const onOpenHtmlReply = vi.fn(async () => {})
  const { rerender } = render(<ExecutionTimeline projection={projection(reply('只是一条文字回复。'))} onOpenHtmlReply={onOpenHtmlReply}
    userMessages={[{ messageId: 'one', role: 'user', text: first, createdAt: 0, attachmentIds: [] }]} />)
  const missing = () => expect(screen.queryByRole('button', { name: /作为网页打开/ })).toBeNull()
  missing()
  const answer = reply(second)
  const draft: ExecutionItem = { ...answer, itemId: HTML_DRAFT_COMMIT_ITEM_ID, type: 'document.commit', sequence: 2, time: 2,
    data: { applicationStatus: 'applied', documentId: 'draft' }, content: [] }
  const cases: ExecutionProjection[] = [
    { conversationId: 'reply', cursor: 1, items: [answer] },
    projection({ ...answer, type: 'tool' }), projection({ ...answer, type: 'reasoning' }),
    projection({ ...answer, source: 'external-mcp' }), projection({ ...answer, data: { status: 'interrupted' } }),
    projection({ ...answer, data: { label: '任务过程', status: 'completed' } }), projection(answer, [draft]),
  ]
  for (const state of cases) {
    rerender(<ExecutionTimeline projection={state} onOpenHtmlReply={onOpenHtmlReply} />)
    missing()
  }
  expect(onOpenHtmlReply).not.toHaveBeenCalled()
})
