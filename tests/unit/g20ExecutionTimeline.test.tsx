import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionTimeline } from '../../src/renderer/workbench/ExecutionTimeline'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { HTML_DRAFT_COMMIT_ITEM_ID, emptyExecutionProjection, foldExecutionEvents, type ExecutionEvent, type ExecutionItem, type ExecutionProjection } from '../../src/shared/workbench/executionEvents'
import type { ImageResultsDesktopAPI } from '../../src/shared/workbench/imageResultsDesktop'

afterEach(cleanup)
const item = (index: number, type: ExecutionItem['type'] = 'text', data: ExecutionItem['data'] = {}): ExecutionItem => ({ taskId: 'task', runId: 'run', itemId: `item-${index}`, source: 'builtin', type, time: index, sequence: index + 1, data, content: [] })
function expand(card: HTMLElement) { const details = card.querySelector('details')!; act(() => { details.open = true; fireEvent(details, new Event('toggle')) }); return details }

it('reports a failed document lookup inside a saved receipt and retries by the original document identity', async () => {
  const saved = item(0, 'tool', { toolName: 'file.save', status: 'completed', saveStatus: 'saved', documentName: '观察记录.html', documentId: 'original' })
  const openFile = vi.fn(), locate = vi.fn(async (_id: string) => {}).mockRejectedValueOnce(new Error('C:/private/session'))
  render(<ExecutionTimeline projection={{ conversationId: 'saved', cursor: 1, items: [saved] }}
    onOpenSavedFile={openFile} onLocateDocument={locate} />)
  expand(screen.getByRole('article', { name: '工具组' }))
  const card = screen.getByRole('article', { name: '工具执行' })
  expand(card)
  const button = within(card).getByRole('button', { name: '定位文档：观察记录.html' })
  fireEvent.click(button)
  const alert = await within(card).findByRole('alert')
  expect(alert).toHaveTextContent('无法定位')
  expect(alert).not.toHaveTextContent('C:/private')
  fireEvent.click(button)
  expect(within(card).queryByRole('alert')).toBeNull()
  expect(locate.mock.calls).toEqual([['original'], ['original']])
  expect(openFile).not.toHaveBeenCalled()
})

it.each([
  ['部分完成', '部分完成'],
  ['文件未导出', '文件未导出 · 部分完成'],
])('deduplicates identical run status without dropping the time or a different heading (%s)', (label, expected) => {
  const time = new Date(2026, 11, 27, 9, 7).getTime()
  const result = { ...item(0, 'run.end', { status: 'partial', label }), time }
  render(<ExecutionTimeline projection={{ conversationId: 'partial', cursor: 1, items: [result] }} />)
  expand(screen.getByRole('article', { name: '工具组' }))
  const summary = screen.getByRole('article', { name: '任务结果' }).querySelector('summary')!
  const stamp = summary.querySelector('time')
  expect(stamp).toHaveAttribute('datetime', new Date(time).toISOString())
  expect(summary.textContent).toBe(expected + stamp!.textContent)
})

it('labels a failed run once and keeps its reason available in the details', () => {
  const failure = { ...item(0, 'run.end', { label: '执行失败', status: 'failed' }),
    content: [{ kind: 'text' as const, text: '模型连接认证失败（HTTP 401）。' }] }
  render(<ExecutionTimeline projection={{ conversationId: 'failed', cursor: 1, items: [failure] }} />)
  const card = screen.getByRole('article', { name: '任务结果' })
  expect(card.querySelector('summary')).toHaveTextContent('执行失败')
  expect(card.querySelector('summary')).not.toHaveTextContent('· 失败')
  expect(expand(card)).toHaveTextContent('HTTP 401')
})

it('keeps the newly opened tool group in view while new events arrive and offers each file once', () => {
  const projection = { conversationId: 'review', cursor: 2, items: [
    item(0, 'tool', { label: '读取文档', status: 'completed' }),
    item(1, 'tool', { toolName: 'file.save', status: 'completed', saveStatus: 'saved' as const, documentName: '观察记录.html' }),
  ] }
  const open = vi.fn()
  const view = (source: ExecutionProjection) => <div className="execution-assistant__history" data-testid="transcript">
    <ExecutionTimeline projection={source} onOpenSavedFile={open} />
  </div>
  const { rerender } = render(view(projection))
  const host = screen.getByTestId('transcript')
  Object.defineProperties(host, {
    clientHeight: { value: 300 },
    scrollHeight: { get: () => host.querySelector('.execution-timeline__group-details') ? 1000 : 500 },
  })
  host.scrollTop = 200; fireEvent.scroll(host)
  expand(screen.getByRole('article', { name: '工具组' }))
  expect(host.scrollTop).toBe(200)
  rerender(view({ ...projection, cursor: 3, items: [...projection.items, item(2)] }))
  expect(host.scrollTop).toBe(200)
  fireEvent.click(screen.getByRole('button', { name: '打开文件：观察记录.html' }))
  expect(open).toHaveBeenCalledExactlyOnceWith('run', 'item-1')
  fireEvent.click(screen.getByRole('button', { name: '回到最新' }))
  expect(host.scrollTop).toBe(1000)
})

it('pauses on a single line of upward scrolling and follows again at the fractional bottom', () => {
  const view = (cursor: number) => <div className="execution-assistant__history" data-testid="transcript">
    <ExecutionTimeline projection={{ conversationId: 'live', cursor, items: Array.from({ length: cursor }, (_, index) => item(index)) }} />
  </div>
  const { rerender } = render(view(1))
  const host = screen.getByTestId('transcript')
  let height = 1000
  Object.defineProperties(host, { clientHeight: { value: 300 }, scrollHeight: { get: () => height } })
  host.scrollTop = 676
  fireEvent.scroll(host)
  height += 120
  rerender(view(2))
  expect(host.scrollTop).toBe(676)
  const jump = screen.getByRole('button', { name: '回到最新' })
  expect(jump).toBeVisible()
  expect(jump).toHaveAttribute('title', '回到最新')
  host.scrollTop = height - host.clientHeight - .5
  fireEvent.scroll(host)
  expect(screen.queryByRole('button', { name: '回到最新' })).toBeNull()
  height += 120
  rerender(view(3))
  expect(host.scrollTop).toBe(height)
})

it('follows a late continuation notice outside the timeline unless reading history', () => {
  const projection = { conversationId: 'failed', cursor: 1, items: [item(0)] }
  const view = (notice: string | null) => <div className="execution-assistant__history" data-testid="transcript">
    <ExecutionTimeline projection={projection} continuationNotice={notice} />
    {notice && <div role="alert">{notice}<button>继续此任务</button></div>}
  </div>
  const { rerender } = render(view(null))
  const host = screen.getByTestId('transcript')
  Object.defineProperties(host, {
    clientHeight: { value: 215 },
    scrollHeight: { get: () => host.querySelector('[role="alert"]') ? 356 : 265 },
  })
  host.scrollTop = 50
  fireEvent.scroll(host)
  rerender(view('请检查连接配置'))
  expect(host.scrollTop).toBe(host.scrollHeight)
  rerender(view(null))
  host.scrollTop = 10
  fireEvent.scroll(host)
  rerender(view('请检查连接配置'))
  expect(host.scrollTop).toBe(10)
  expect(screen.getByRole('button', { name: '回到最新' })).toBeVisible()
})

it.each([
  { start: 420, end: 401, situation: 'reading earlier rows' },
  { start: 662, end: 643, situation: 'reading just above the latest message' },
  { start: 676, end: 648, situation: 'clamped by the new scroll limit' },
  { start: 700, end: 648, situation: 'following the latest message' },
])('accounts for a disappearing task header when $situation', ({ start, end }) => {
  const reply = { ...item(0), content: [{ kind: 'text' as const, text: '东门悬铃木\n\n小路石楠' }] }
  const view = (done: boolean) => <div className="execution-assistant__main" data-testid="panel">
    <header>{!done && <small>当前任务</small>}</header>
    <div className="execution-assistant__history" data-testid="transcript">
      <ExecutionTimeline projection={{ conversationId: 'header', cursor: done ? 2 : 1,
        items: done ? [reply, item(1, 'run.end', { status: 'completed' })] : [reply] }} />
    </div>
  </div>
  const { rerender } = render(view(false))
  const panel = screen.getByTestId('panel'), host = screen.getByTestId('transcript')
  const card = screen.getByRole('article', { name: '回复' })
  const running = () => !!panel.querySelector('header > small')
  let scroll = start
  // The task label and composer controls collapse at opposite ends of the transcript.
  Object.defineProperties(host, {
    clientHeight: { get: () => running() ? 300 : 352 }, scrollHeight: { value: 1000 },
    scrollTop: { get: () => Math.min(scroll, 1000 - host.clientHeight), set: (n: number) => { scroll = Math.max(0, n) } },
  })
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = running() ? 122 : 103
    if (this === panel) return new DOMRect(0, 52, 334, 800)
    if (this === host) return new DOMRect(0, top, 334, host.clientHeight)
    if (!card.contains(this)) return new DOMRect()
    const second = this.tagName === 'P' && this.textContent === '小路石楠'
    return new DOMRect(0, top - host.scrollTop + (second ? 400 : 0), 334, this.tagName === 'P' ? 400 : 800)
  })
  try {
    fireEvent.scroll(host)
    rerender(view(true))
    expect(host.scrollTop).toBe(end)
  } finally { rect.mockRestore() }
})

it('keeps the same part of a long reply visible when the final answer heading appears', () => {
  const draft = { ...item(0, 'text', { status: 'running' }), content: [{ kind: 'text' as const, text: '分段观察记录' }] }
  const view = (done: boolean) => <div className="execution-assistant__history" data-testid="transcript">
    <ExecutionTimeline projection={{ conversationId: 'live', cursor: done ? 2 : 1, items: [
      done ? { ...draft, data: { status: 'completed', label: '最终回答' } } : draft,
    ] }} />
  </div>
  const { rerender } = render(view(false))
  const host = screen.getByTestId('transcript')
  Object.defineProperties(host, { clientHeight: { value: 300 }, scrollHeight: { value: 1000 } })
  const card = screen.getByRole('article', { name: '回复' })
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (!card.contains(this)) return new DOMRect()
    const heading = this !== card && card.querySelector('header') ? 22.5 : 0
    return new DOMRect(0, heading - host.scrollTop, 300, 1000)
  })
  try {
    host.scrollTop = 420
    fireEvent.scroll(host)
    rerender(view(true))
    expect(screen.getByText('最终回答')).toBeVisible()
    expect(host.scrollTop).toBe(442.5)
  } finally { rect.mockRestore() }
})

it('keeps the visible paragraph when a long reply reflows between a document and the side panel', () => {
  const reply = { ...item(0), content: [{ kind: 'text' as const, text: '上游\n\n浅滩\n\n下游' }] }
  const view = (cursor: number) => <div className="execution-assistant__history" data-testid="transcript">
    <ExecutionTimeline projection={{ conversationId: 'reflow', cursor, items: [reply] }} />
  </div>
  const { rerender } = render(view(1))
  const host = screen.getByTestId('transcript')
  Object.defineProperties(host, { clientHeight: { value: 200 }, scrollHeight: { value: 1400 } })
  const card = screen.getByRole('article', { name: '回复' })
  let firstHeight = 350
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (!card.contains(this)) return new DOMRect()
    const paragraph = this.tagName === 'P'
    const top = paragraph && this.textContent !== '上游' ? firstHeight + (this.textContent === '下游' ? 180 : 0) : 0
    const height = paragraph ? this.textContent === '上游' ? firstHeight : 180 : 1400
    return new DOMRect(0, top - host.scrollTop, 300, height)
  })
  try {
    host.scrollTop = 360
    fireEvent.scroll(host)
    firstHeight = 720
    rerender(view(2))
    expect(host.scrollTop).toBe(730)
    firstHeight = 350
    rerender(view(3))
    expect(host.scrollTop).toBe(360)
    expect(screen.getByRole('button', { name: '回到最新' })).toBeVisible()
  } finally { rect.mockRestore() }
})

it('focuses an explicitly opened history search and returns Escape to its trigger after composition', () => {
  const search = vi.fn(), close = vi.fn()
  const view = (open: boolean) => <><button>搜索历史</button>
    <ExecutionTimeline projection={emptyExecutionProjection('find')} searchEvents={search}
      historySearchOpen={open} onHistorySearchClose={close} /></>
  const { rerender } = render(view(false))
  const trigger = screen.getByRole('button', { name: '搜索历史' })
  trigger.focus()
  rerender(view(true))
  const input = screen.getByLabelText('历史关键词')
  expect(input).toHaveFocus()
  fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
  expect(close).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(close).toHaveBeenCalledOnce()
  rerender(view(false))
  expect(trigger).toHaveFocus()
  expect(search).not.toHaveBeenCalled()
})

it('keeps each history event readable while shortening only identical, adjacent replies on the same page', async () => {
  const text = '晨间路线位于松林观测点。步道东口有一棵山核桃。'
  const hit = (sequence: number, changes: Partial<ExecutionEvent> = {}, excerpt = text) => ({
    event: { eventId: String(sequence), conversationId: 'find', taskId: 'task', runId: 'run', itemId: 'answer',
      source: 'builtin' as const, type: 'text' as const, update: 'snapshot' as const, time: 1, sequence, data: { text }, ...changes },
    excerpt
  })
  const search = vi.fn(async ({ after }: { after?: number }) => after
    ? { hits: [hit(7), hit(8, { runId: 'other' }), hit(9, { runId: 'other',
        data: { status: 'interrupted', label: '未写入的原稿片段 · 观察记录.md', text: text + '后续补充。' } }),
      hit(10, { data: { text: '松林' } }, '松林'), hit(11, { data: { text: '松林' } }, '松林')], cursor: 11, hasMore: false }
    : { hits: [hit(5, { update: 'append' }), hit(6)], cursor: 6, hasMore: true })
  render(<ExecutionTimeline projection={emptyExecutionProjection('find')} historySearchOpen searchEvents={search} />)
  fireEvent.change(screen.getByLabelText('历史关键词'), { target: { value: '松林' } })
  fireEvent.click(screen.getByRole('button', { name: '搜索全部历史' }))
  const first = await screen.findByText(/历史事件 5/)
  const second = screen.getByText(/历史事件 6/)
  expect(first).toHaveTextContent(text)
  expect(second).toHaveTextContent('正文同事件 5')
  for (const summary of [first, second]) {
    fireEvent.click(summary)
    expect(summary.closest('details')).toHaveAttribute('open')
    expect(summary.closest('details')!.querySelector('.execution-reply')).toHaveTextContent(text)
  }
  fireEvent.click(screen.getByRole('button', { name: '继续搜索更后记录' }))
  expect(await screen.findByText(/历史事件 7/)).toHaveTextContent(text)
  expect(screen.getByText(/历史事件 8/)).toHaveTextContent(text)
  expect(screen.getByText(/历史事件 9/)).toHaveTextContent(text)
  expect(screen.getByText(/历史事件 9/)).toHaveTextContent('未写入的原稿片段 · 观察记录.md')
  expect(screen.getByText(/历史事件 11/)).toHaveTextContent('松林')
  expect(screen.queryByText(/正文同事件/)).toBeNull()
})

it('names the actual written export in a closed group, separate from a generated preview and an editable save', () => {
  const items = [
    item(0, 'tool', { toolName: 'document.export', status: 'written', targetLabel: '家长/记录.html' }),
    item(1, 'tool', { toolName: 'document.export', status: 'generated', targetLabel: '教师/记录.html' }),
  ]
  const projection = { conversationId: 'export', cursor: 2, items }
  const { rerender } = render(<ExecutionTimeline projection={projection} onOpenSavedFile={vi.fn()} />)
  const group = () => screen.getByRole('article', { name: '工具组' })
  expect(group()).toHaveTextContent('已导出 家长/记录.html')
  expect(group()).not.toHaveTextContent(/教师|打开文件|已保存/)
  rerender(<ExecutionTimeline projection={{ ...projection, cursor: 3, items: [items[0],
    item(1, 'tool', { toolName: 'document.export', status: 'written', targetLabel: '教师/记录.html' })] }} />)
  expect(group()).toHaveTextContent('已导出 2 次')
})

it('opens the current offline copy by receipt, keeping the refused target separate from the saved source', () => {
  const open = vi.fn()
  const items = [
    item(0, 'tool', { toolName: 'file.save', status: 'saved', saveStatus: 'saved', documentName: 'index.html' }),
    item(1, 'tool', { toolName: 'document.export', status: 'failed', offlinePage: 'conflict', targetLabel: 'show.html',
      error: '请用新文件名导出。' }),
    item(2, 'tool', { toolName: 'document.export', status: 'written', offlinePage: 'written', targetLabel: '交付副本/show.html' }),
    item(3, 'run.end', { status: 'partial' }),
  ]
  render(<ExecutionTimeline projection={{ conversationId: 'copy', cursor: 4, items }} onOpenSavedFile={open} />)
  expect(screen.getByRole('button', { name: '打开文件：index.html' })).toBeVisible()
  expect(screen.getByText('原文件已保留，show.html 未更新。')).toBeVisible()
  expect(screen.queryByText('请用新文件名导出。')).toBeNull()
  const copy = screen.getByRole('button', { name: /^打开离线页/ })
  expect(copy).toHaveTextContent('打开离线页：交付副本/show.html')
  fireEvent.click(copy)
  expect(open).toHaveBeenCalledExactlyOnceWith('run', 'item-2')
})

it('shows the next step for a refused export without opening a tool and keeps previous successful receipts out of error details', () => {
  const message = '已保留原文件。请用新文件名导出。'
  const items = [
    item(0, 'tool', { toolName: 'document.export', status: 'written', error: '导出文件已写入' }),
    item(1, 'tool', { toolName: 'document.export', status: 'failed', label: '导出 家长版.html', error: message }),
    item(2, 'run.end', { status: 'partial' }),
  ]
  render(<ExecutionTimeline projection={{ conversationId: 'export', cursor: 3, items }} />)
  expect(screen.getByText(message)).toBeVisible()
  const group = expand(screen.getByText('1 次工具调用').closest('article')!)
  const success = expand(within(group).getByRole('article', { name: '工具执行' }))
  expect(success).toHaveTextContent('导出文件已写入')
  expect(success).not.toHaveTextContent('错误详情')
})

it('surfaces the current edit once and separates later unsaved changes from the earlier file receipt', () => {
  const locate = vi.fn(), open = vi.fn(), name = '清晨观察.html'
  const tab = { kind: 'document' as const, id: 'a', documentId: 'a', path: 'D:/作品/' + name, name, dirty: true, lesson: null }
  const edit = (index: number) => item(index, 'tool', { toolName: 'file.patch', status: 'draft-applied',
    documentId: 'a', applicationStatus: 'applied', revision: index + 1, error: '已应用到当前编辑稿，尚未写盘' })
  const receipt = item(3, 'tool', { toolName: 'file.save', status: 'completed', saveStatus: 'saved',
    documentId: 'a', revision: 2, documentName: name, targetLabel: name })
  const items = [edit(0), edit(1)], saved = [...items, item(2), receipt]
  const view = (entries: ExecutionItem[], current?: typeof tab) =>
    <WorkspaceMediaSourceProvider directory="D:/作品" workbookTabs={{
      tabs: [{ ...tab, id: 'b', documentId: 'b', path: 'D:/作品/同名/' + name }, ...(current ? [current] : [])],
      prepareOfficeFiles: async () => true,
    }}><ExecutionTimeline projection={{ conversationId: 'existing', cursor: entries.length, items: entries }}
      onLocateDocument={locate} onOpenSavedFile={open} /></WorkspaceMediaSourceProvider>
  const { rerender } = render(view(items, tab))
  fireEvent.click(screen.getByRole('button', { name: '回到编辑稿：清晨观察.html' }))
  expect(locate).toHaveBeenCalledExactlyOnceWith('a')
  expect(screen.getByText('当前稿有未保存的修改。')).toBeVisible()
  const group = expand(screen.getByRole('article', { name: '工具组' }))
  const card = within(group).getAllByRole('article', { name: '工具执行' })[0]!
  expect(expand(card)).not.toHaveTextContent(/错误详情|draft-applied/)
  expect(card).toHaveTextContent('已应用到当前编辑稿，尚未写盘')
  rerender(view(saved, { ...tab, dirty: false }))
  expect(screen.queryByText(/当前稿有未保存/)).toBeNull()
  rerender(view(saved, tab))
  expect(screen.getByText('本次保存已完成，当前稿另有未保存的修改。')).toBeVisible()
  expect(screen.queryByRole('button', { name: /^回到编辑稿/ })).toBeNull()
  rerender(view(saved, { ...tab, path: 'D:/作品/校订/' + name }))
  fireEvent.click(screen.getByRole('button', { name: '打开文件：清晨观察.html' }))
  fireEvent.click(screen.getByRole('button', { name: '回到编辑稿：校订 / 清晨观察.html' }))
  expect(open).toHaveBeenCalledExactlyOnceWith('run', receipt.itemId)
  expect(locate.mock.calls).toEqual([['a'], ['a']])
  rerender(view(saved))
  expect(screen.queryByRole('button', { name: /^回到编辑稿/ })).toBeNull()
  expect(screen.queryByText(/当前稿.*未保存/)).toBeNull()
  const created = item(4, 'tool', { toolName: 'file.write', status: 'draft-applied', applicationStatus: 'applied', documentId: 'a' })
  const cardReceipt = { ...item(5, 'document.commit', { applicationStatus: 'applied', documentId: 'a', documentName: '未命名.html' }),
    itemId: HTML_DRAFT_COMMIT_ITEM_ID + ':' + created.itemId }
  rerender(view([created, cardReceipt], tab))
  expect(screen.getAllByRole('button', { name: /^(打开草稿|回到编辑稿)/ })).toHaveLength(1)
})

it('distinguishes same-name draft receipts by their page titles and opens the original IDs in reverse order', () => {
  const draft = (index: number, id: string, title: string) => ({
    ...item(index, 'document.commit', { applicationStatus: 'applied', documentId: id, documentName: '未命名.html', targetLabel: title }),
    itemId: HTML_DRAFT_COMMIT_ITEM_ID + ':' + id,
  })
  const locate = vi.fn()
  const first = draft(0, 'north', '观鸟日记')
  const view = (...items: ExecutionItem[]) =>
    <ExecutionTimeline projection={{ conversationId: 'drafts', cursor: items.length, items }} onLocateDocument={locate} />
  const { rerender } = render(view(first))
  expect(screen.getByRole('button', { name: '打开草稿：未命名.html' })).toBeVisible()
  rerender(view(first, draft(1, 'south', '观鱼日记')))
  for (const title of ['观鱼日记', '观鸟日记']) {
    const button = screen.getByRole('button', { name: '打开草稿：' + title + ' / 未命名.html' })
    expect(button).toHaveAttribute('title', title + ' / 未命名.html')
    fireEvent.click(button)
  }
  expect(locate.mock.calls).toEqual([['south', '观鱼日记'], ['north', '观鸟日记']])
})

it('opens existing webpage files by document ID and distinguishes them by the shortest folder after a write', () => {
  const page = (index: number, root: string) => ({
    ...item(index, 'document.commit', { applicationStatus: 'applied', documentId: root, documentName: '记录.html',
      label: '网页文件可编辑', targetLabel: root + '/资料/记录.html' }), runId: root, itemId: HTML_DRAFT_COMMIT_ITEM_ID,
  })
  const projection: ExecutionProjection = { conversationId: 'named', cursor: 2, items: [page(0, '甲'), page(1, '乙')] }
  const locate = vi.fn()
  const view = (path: string, name: string) => <WorkspaceMediaSourceProvider directory="D:/作品" workbookTabs={{
    tabs: [{ kind: 'document', id: '乙', documentId: '乙', path, name, dirty: true, lesson: null }],
    prepareOfficeFiles: async () => true,
  }}><ExecutionTimeline projection={projection} onLocateDocument={locate} /></WorkspaceMediaSourceProvider>
  const { rerender } = render(view('D:/作品/乙/资料/记录.html', '记录.html'))
  const second = screen.getByRole('button', { name: '回到编辑稿：乙 / 资料 / 记录.html' })
  expect(second).toHaveAttribute('title', '乙/资料/记录.html')
  fireEvent.click(second)
  rerender(view('D:/作品/校订/乙/资料/记录.html', '记录.html'))
  expect(screen.getByRole('button', { name: '回到编辑稿：校订 / 乙 / 资料 / 记录.html' }))
    .toHaveAttribute('title', '校订/乙/资料/记录.html')
  rerender(view('D:/作品/校订/教师稿.html', '教师稿.html'))
  const moved = screen.getByRole('button', { name: '回到编辑稿：教师稿.html' })
  expect(moved).toHaveAttribute('title', '校订/教师稿.html')
  fireEvent.click(moved)
  expect(locate.mock.calls).toEqual([['乙'], ['乙']])
})

it('tracks the same live webpage through Save As and later edits without rewriting its creation receipt', () => {
  const receipt = '可继续编辑，尚未保存。 草稿已收录网页附件 图例.html'
  const draft = { ...item(0, 'document.commit', { applicationStatus: 'applied', documentId: 'draft', documentName: '未命名.html' }),
    itemId: HTML_DRAFT_COMMIT_ITEM_ID, content: [{ kind: 'text' as const, text: receipt }] }
  const projection = { conversationId: 'chat', cursor: 1, items: [draft] }
  const locate = vi.fn()
  const tab = { kind: 'document' as const, id: 'draft', documentId: 'draft', path: '', name: '未命名.html', dirty: true, lesson: null }
  const saved = { ...tab, path: 'D:/作品/宽版.html', name: '宽版.html', dirty: false }
  const view = (current?: typeof tab) => <WorkspaceMediaSourceProvider directory={null} workbookTabs={{
    tabs: [{ ...saved, id: 'other', documentId: 'other', path: 'D:/作品/未命名.html', name: '未命名.html' }, ...(current ? [current] : [])],
    prepareOfficeFiles: async () => true,
  }}><ExecutionTimeline projection={projection} onLocateDocument={locate} /></WorkspaceMediaSourceProvider>
  const { rerender } = render(view(tab))
  const card = screen.getByRole('article', { name: '网页草稿' })
  expect(card).toHaveTextContent(receipt)
  rerender(view(saved))
  expect(card).toHaveTextContent('已保存')
  expect(card).not.toHaveTextContent('尚未保存')
  expect(card).toHaveTextContent('草稿已收录网页附件 图例.html')
  expect(locate).not.toHaveBeenCalled()
  fireEvent.click(within(card).getByRole('button', { name: '打开草稿：宽版.html' }))
  expect(locate.mock.calls).toEqual([['draft']])
  rerender(view({ ...saved, dirty: true }))
  expect(card).toHaveTextContent('有未保存的修改')
  expect(card).not.toHaveTextContent('已保存')
  rerender(view())
  expect(card).toHaveTextContent('创建时尚未保存')
  expect(draft.content[0].text).toBe(receipt)
})

it('updates saved, ended and parent facts for an unchanged tool item without replacing its mounted card', () => {
  const parent = { ...item(0), itemId: 'parent', data: { label: '原父项' } }
  const tool = { ...item(1, 'tool', { toolName: 'inspect', status: 'running', operationId: 'operation' }), parentItemId: 'parent' }
  const commit = item(2, 'document.commit', { operationId: 'operation', documentId: 'document', revision: 3, applicationStatus: 'applied' })
  let projection: ExecutionProjection = { conversationId: 'specific-facts', cursor: 3, items: [parent, tool, commit] }
  const { container, rerender } = render(<ExecutionTimeline projection={projection} />)
  const group = container.querySelector('.execution-timeline__tool-group > details') as HTMLDetailsElement
  act(() => { group.open = true; fireEvent(group, new Event('toggle')) })
  const card = screen.getByRole('article', { name: '工具执行' }); expand(card)
  expect(card).toHaveTextContent('已应用')
  expect(card).toHaveTextContent('原父项')
  projection = { ...projection, cursor: 4, items: [{ ...parent, data: { label: '新父项' } }, tool, commit,
    item(3, 'document.save', { documentId: 'document', revision: 3, saveStatus: 'saved' })] }
  rerender(<ExecutionTimeline projection={projection} />)
  expect(screen.getByRole('article', { name: '工具执行' })).toBe(card)
  expect(card).toHaveTextContent('已保存')
  expect(card).toHaveTextContent('新父项')
  projection = { ...projection, cursor: 5, items: [...projection.items, item(4, 'run.end', { status: 'partial' })] }
  rerender(<ExecutionTimeline projection={projection} />)
  expect(screen.getByRole('article', { name: '工具执行' })).toBe(card)
  expect(card).toHaveTextContent('任务已结束')
})

it('labels a stopped reply fragment, keeps the saved file accessible and skips empty interruption cards', () => {
  const open = vi.fn()
  const items = [
    item(0, 'tool', { toolName: 'file.write', status: 'written', saveStatus: 'saved', documentName: '第一份.md' }),
    { ...item(1, 'text', { status: 'interrupted' }), content: [{ kind: 'text' as const, text: '第二份已经保存' }] },
    item(2, 'reasoning', { status: 'interrupted' }),
    item(3, 'text', { status: 'interrupted' }),
    item(4, 'run.end', { status: 'stopped' }),
  ]
  render(<ExecutionTimeline projection={{ conversationId: 'cut', cursor: 5, items }} onOpenSavedFile={open} />)
  const reply = screen.getByRole('article', { name: '回复' })
  expect(reply).toHaveTextContent(/回复中断.*片段.*第二份已经保存/)
  expect(screen.queryByRole('article', { name: '模型提供的思考' })).toBeNull()
  expect(screen.getByText('已停止').closest('summary')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '打开文件：第一份.md' }))
  expect(open).toHaveBeenCalledExactlyOnceWith('run', 'item-0')
})

it('marks an in-flight reply as a fragment only after the stop receipt arrives', () => {
  const draft = { ...item(0, 'text', { status: 'running' }), content: [{ kind: 'text' as const, text: '第二份已经保存' }] }
  const projection = { conversationId: 'stop', cursor: 1, items: [draft] }
  const { rerender } = render(<ExecutionTimeline projection={projection} />)
  expect(screen.getByRole('article', { name: '回复' })).not.toHaveTextContent('回复中断')
  rerender(<ExecutionTimeline projection={{ ...projection, cursor: 2, items: [draft, item(1, 'run.end', { status: 'stopped' })] }} />)
  expect(screen.getByRole('article', { name: '回复' })).toHaveTextContent(/回复中断.*片段.*第二份已经保存/)
})

it('keeps saved files and marks a missing tool receipt as unconfirmed after app interruption', () => {
  const saved = item(0, 'tool', { toolName: 'file.write', status: 'written', saveStatus: 'saved', documentName: '第一份.md' })
  const pending = item(1, 'tool', { status: 'running', toolName: 'file.write', label: '准备写入文件' })
  const projection = { conversationId: 'restart', cursor: 2, items: [saved, pending] }
  const open = vi.fn()
  const { rerender } = render(<ExecutionTimeline projection={projection} onOpenSavedFile={open} />)
  const group = () => screen.getByRole('article', { name: '工具组' }).querySelector('summary')
  expect(group()).toHaveTextContent('正在准备写入文件')
  rerender(<ExecutionTimeline projection={{ ...projection, cursor: 3, items: [saved, pending, item(2, 'run.end', { status: 'interrupted' })] }}
    onOpenSavedFile={open} />)
  expect(group()).toHaveTextContent('1 次工具调用 · 1 项结果未确认')
  expect(group()).not.toHaveTextContent(/正在|未执行/)
  fireEvent.click(screen.getByRole('button', { name: '打开文件：第一份.md' }))
  expect(open).toHaveBeenCalledExactlyOnceWith('run', 'item-0')
})

it('counts interrupted preparations separately from calls with unknown outcomes', () => {
  const items = [
    item(0, 'tool', { toolName: 'file.write', status: 'completed', saveStatus: 'saved', documentName: '甲组练习.md' }),
    ...Array.from({ length: 5 }, (_, i) => item(i + 1, 'tool', { toolName: 'file.write', phase: 'generating', status: 'interrupted' })),
    item(6, 'tool', { phase: 'tool', status: 'unknown', transportDelivery: 'unknown' }),
    item(7, 'run.end', { status: 'partial' }),
  ]
  render(<ExecutionTimeline projection={{ conversationId: 'outcomes', cursor: items.length, items }} />)
  const summary = screen.getByRole('article', { name: '工具组' }).querySelector('summary')
  expect(summary).toHaveTextContent('2 次工具调用 · 准备中断 5 次，未执行')
  expect(summary).not.toHaveTextContent('5 项未执行')
  expect(summary).toHaveTextContent('部分完成')
  const details = expand(screen.getByRole('article', { name: '工具组' }))
  const steps = [...details.querySelectorAll('article summary')]
  const preparations = steps.filter(step => step.textContent?.includes('准备中断，未执行'))
  expect(preparations).toHaveLength(5)
  expect(steps.some(step => step.textContent?.includes('结果未知'))).toBe(true)
  const preparation = expand(preparations[0]!.closest('article')!)
  expect(preparation.querySelector('dd')).toHaveTextContent('准备中断，未执行')
})

it('counts explicitly unstarted actions separately from preparation attempts and actual calls', () => {
  const items = [
    item(0, 'tool', { toolName: 'file.write', status: 'not-started' }),
    item(1, 'tool', { toolName: 'file.write', phase: 'generating', status: 'interrupted' }),
  ]
  render(<ExecutionTimeline projection={{ conversationId: 'unstarted', cursor: items.length, items }} />)
  const summary = screen.getByRole('article', { name: '工具组' }).querySelector('summary')
  expect(summary).toHaveTextContent('准备中断 1 次，未执行')
  expect(summary).toHaveTextContent('1 项未执行')
  expect(summary).not.toHaveTextContent(/工具调用|执行记录/)
})

it('keeps an explicit user refusal visible after the final failed tool receipt', () => {
  const request: ExecutionEvent = {
    conversationId: 'deny', taskId: 'task', runId: 'run', itemId: 'write', source: 'builtin', type: 'tool',
    eventId: 'ask', time: 1, sequence: 1, update: 'append',
    data: { toolName: 'file.write', label: '写入文件', status: 'approval', approval: { reason: 'ask', documents: ['甲.md'], summary: '更新甲稿' } },
  }
  const projection = foldExecutionEvents(emptyExecutionProjection('deny'), [
    request, { ...request, eventId: 'deny', time: 2, sequence: 2, data: { status: 'denied', decision: 'deny' } },
    { ...request, eventId: 'result', time: 3, sequence: 3, update: 'snapshot', data: { status: 'failed', text: '你拒绝了这次修改，文件没有改变' } },
  ])
  render(<ExecutionTimeline projection={projection} />)
  const card = screen.getByText('写入文件').closest('article')!
  expect(card.querySelector('summary')).toHaveTextContent('你已拒绝')
  const details = expand(card)
  expect(details.querySelector('dd')).toHaveTextContent('你已拒绝，未执行')
  expect(details).toHaveTextContent('你拒绝了这次修改，文件没有改变')
  expect(details).not.toHaveTextContent('失败')
})

it('keeps tool failures, policy refusals and unknown results distinct from a user refusal', () => {
  const approval = { reason: 'ask' as const, documents: ['甲.md'], summary: '更新甲稿' }
  const items = [
    item(0, 'tool', { approval, label: '确认后写入', status: 'failed', decision: 'allow' }),
    item(1, 'tool', { approval, label: '权限受限', status: 'denied' }),
    item(2, 'tool', { approval, label: '未收到结果', status: 'unknown' }),
  ]
  render(<ExecutionTimeline projection={{ conversationId: 'other', cursor: items.length, items }} />)
  const failed = screen.getByText('确认后写入').closest('article')!
  expect(failed.querySelector('summary')).toHaveTextContent('失败')
  expect(expand(failed).querySelector('dd')).toHaveTextContent('执行失败')
  expect(screen.getByText('权限受限').closest('summary')).toHaveTextContent('· 已拒绝')
  expect(screen.getByText('未收到结果').closest('summary')).toHaveTextContent('结果未知')
})

it('keeps an approval stop on the individual card without counting it as an executed call', () => {
  const request: ExecutionEvent = {
    conversationId: 'stop', taskId: 'task', runId: 'run', itemId: 'write', source: 'builtin', type: 'tool',
    eventId: 'ask', time: 1, sequence: 1, update: 'snapshot',
    data: { toolName: 'file.write', label: '写入文件', status: 'approval', approval: { reason: 'ask', documents: ['补充材料.md'], summary: '新增补充材料' } },
  }
  const projection = foldExecutionEvents(emptyExecutionProjection('stop'), [
    request, { ...request, eventId: 'skip', time: 2, sequence: 2, data: { status: 'not-started' } },
    { ...request, eventId: 'end', time: 3, sequence: 3, itemId: 'end', type: 'run.end', data: { status: 'stopped' } },
  ])
  render(<ExecutionTimeline projection={projection} />)
  expect(screen.getByText('写入文件').closest('summary')).toHaveTextContent('未执行')
  const summary = screen.getByRole('article', { name: '工具组' }).querySelector('summary')
  expect(summary).toHaveTextContent('已停止')
  expect(summary).not.toHaveTextContent(/工具调用|准备中断|项未执行/)
})

it('keeps reply text free of terminal badges and retains the run result in expandable process details', () => {
  const reply = { ...item(0, 'text', { status: 'completed' }), content: [{ kind: 'text' as const, text: '文件已经保存。' }] }
  render(<ExecutionTimeline projection={{ conversationId: 'plain-reply', cursor: 2, items: [reply, item(1, 'run.end', { status: 'partial' })] }} />)
  const card = screen.getByRole('article', { name: '回复' })
  expect(card).toHaveTextContent('文件已经保存。')
  expect(card).not.toHaveTextContent('已完成')
  expect(screen.queryByRole('article', { name: '任务结果' })).toBeNull()
  const process = screen.getByText('执行记录').closest('details')!
  act(() => { process.open = true; fireEvent(process, new Event('toggle')) })
  expect(screen.getByRole('article', { name: '任务结果' }).querySelector('details')).not.toHaveAttribute('open')
})

it('places current activity after the latest reply and removes it when the run ends', () => {
  const reply = { ...item(1, 'text', { status: 'completed' }), content: [{ kind: 'text' as const, text: '正在处理当前文件。' }] }
  const projection = { conversationId: 'latest-activity', cursor: 2, items: [item(0, 'run.state', { status: 'running' }), reply] }
  const { rerender } = render(<ExecutionTimeline projection={projection} />)
  const activity = screen.getByRole('status')
  expect(screen.getByRole('article', { name: '回复' }).compareDocumentPosition(activity) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  rerender(<ExecutionTimeline projection={{ ...projection, cursor: 3, items: [...projection.items, item(2, 'run.end', { status: 'completed' })] }} />)
  expect(screen.queryByRole('status')).toBeNull()
})

it('keeps local message times across midnight and times the run from its first state through its recorded end', () => {
  const start = new Date(2026, 11, 31, 23, 59, 1).getTime(), replyAt = start + 60_000
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  try {
    vi.setSystemTime(replyAt + 5000)
    const messages = [{ messageId: 'user', role: 'user' as const, text: '请继续', createdAt: start - 2000, attachmentIds: [] }]
    const projection = { conversationId: 'clock', cursor: 2, items: [
      { ...item(0, 'run.state', { status: 'running' }), firstTime: start, time: replyAt + 3000 },
      { ...item(1), firstTime: replyAt, time: replyAt + 4000, content: [{ kind: 'text' as const, text: '处理好了' }] },
    ] }
    const { rerender } = render(<ExecutionTimeline projection={projection} userMessages={messages} />)
    const user = screen.getByRole('article', { name: '用户消息' }).querySelector('time')
    expect(user).toHaveTextContent('2026/12/31 23:58')
    expect(user).toHaveAttribute('title', '2026/12/31 23:58:59')
    const reply = screen.getByRole('article', { name: '回复' }).querySelector('time')
    expect(reply).toHaveTextContent('01/01 00:00')
    expect(reply).toHaveAttribute('datetime', new Date(replyAt).toISOString())
    expect(screen.getByRole('timer')).toHaveTextContent('已用时 1分5秒')
    act(() => { vi.advanceTimersByTime(3000) })
    expect(screen.getByRole('timer')).toHaveTextContent('已用时 1分8秒')
    rerender(<ExecutionTimeline projection={{ ...projection, cursor: 3, items: [...projection.items,
      { ...item(2, 'run.end', { status: 'completed' }), time: replyAt + 7000 }] }} userMessages={messages} />)
    expect(screen.queryByRole('timer')).toBeNull()
    expect(within(screen.getByRole('article', { name: '工具组' })).getByText('用时 1分7秒'))
      .toHaveAttribute('title', '2026/12/31 23:59:01 至 2027/01/01 00:00:08（含等待）')
  } finally { vi.useRealTimers() }
})

it('does not query image results until the new conversation has a valid identity', () => {
  const list = vi.fn().mockResolvedValue([])
  const imageResults = { list } as unknown as ImageResultsDesktopAPI
  const { rerender } = render(<ExecutionTimeline projection={emptyExecutionProjection('')} imageResults={imageResults} workspaceId="workspace" />)
  expect(list).not.toHaveBeenCalled()
  rerender(<ExecutionTimeline projection={emptyExecutionProjection('conversation')} imageResults={imageResults} workspaceId="workspace" />)
  expect(list).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace', conversationId: 'conversation' })
})

it('previews the active native reply image without leaking its internal source into the card', async () => {
  const readChoice = vi.fn().mockResolvedValue({ bytes: Uint8Array.of(1), mimeType: 'image/png' })
  const imageResults = { list: vi.fn().mockResolvedValue([]), readChoice } as unknown as ImageResultsDesktopAPI
  const resourceId = 'workspace-image:original'
  const native = { ...item(0, 'image', { resourceIds: [resourceId], output: 'internal-reference' }), source: 'external-mcp' as const }
  const view = render(<ExecutionTimeline projection={{ conversationId: 'chat', cursor: 1, items: [native] }}
    imageResults={imageResults} workspaceId="workspace" />)
  const card = view.container.querySelector<HTMLElement>('.execution-timeline__card--image')!
  await act(async () => { expand(card) })
  expect(readChoice).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: 'workspace', resourceId }, true)
  expect(card).not.toHaveTextContent('internal-reference')
})

it('reads user turns and execution output in time order without duplicating the user history heading', () => {
  const projection: ExecutionProjection = { conversationId: 'conversation', cursor: 2, items: [
    { ...item(0, 'text', { label: '第一条回复' }), time: 15 },
    { ...item(1, 'text', { label: '第二条回复' }), time: 35 },
  ] }
  const messages = [
    { messageId: 'one', role: 'user' as const, text: '第一条提问', createdAt: 10, attachmentIds: [] },
    { messageId: 'two', role: 'user' as const, text: '第二条提问', createdAt: 30, attachmentIds: [] },
  ]
  render(<ExecutionTimeline projection={projection} userMessages={messages} />)
  const cards = [...screen.getByRole('region', { name: '任务过程' }).querySelectorAll(':scope > article')]
  expect(cards.map(card => card.textContent)).toEqual([
    expect.stringContaining('第一条提问'), expect.stringContaining('第一条回复'),
    expect.stringContaining('第二条提问'), expect.stringContaining('第二条回复'),
  ])
  expect(screen.queryByText('当前没有正在运行的任务')).toBeNull()
})

it('pages 5000 records and preserves scrolled position, focused input, and expanded cards through interleaved run events', () => {
  const items = Array.from({ length: 5000 }, (_, index) => item(index))
  items[0] = item(0, 'run.state', { status: 'running' })
  items[4999] = item(4999, 'tool', { toolName: 'inspect', input: '{"target":"object"}', status: 'running' })
  let projection: ExecutionProjection = { conversationId: 'conversation', cursor: 5000, items }
  const view = (value: ExecutionProjection) => <><input aria-label="输入要求" /><div className="execution-assistant__history" data-testid="scroll"><ExecutionTimeline projection={value} /></div></>
  const { rerender } = render(view(projection))
  const region = screen.getByRole('region', { name: '任务过程' })
  const pageEntries = () => region.querySelectorAll(':scope > [data-execution-item]')
  expect(pageEntries()).toHaveLength(100)
  expect(region).toHaveAttribute('aria-busy', 'true')
  expand(within(region).getByRole('article', { name: '工具组' }))
  const tool = screen.getByRole('article', { name: '工具执行' }), details = expand(tool)
  const host = screen.getByTestId('scroll')
  Object.defineProperties(host, { scrollHeight: { configurable: true, value: 10000 }, clientHeight: { configurable: true, value: 300 } })
  host.scrollTop = 1200; fireEvent.scroll(host)
  const input = screen.getByLabelText('输入要求'); input.focus()
  projection = { ...projection, cursor: 5002, items: [...items.slice(0, -1), { ...items[4999], data: { ...items[4999].data, status: 'completed', output: '{"result":"tool-finished"}' } }, item(5000, 'usage', { usage: { outputTokens: 10 } }), item(5001, 'text', { status: 'completed' })] }
  rerender(view(projection))
  expect(host.scrollTop).toBe(1200)
  expect(document.activeElement).toBe(input)
  expect(screen.getByRole('article', { name: '工具执行' })).toBe(tool)
  expect(details.open).toBe(true)
  expect(within(tool).getByText(/tool-finished/)).toBeInTheDocument()
  expect(region).toHaveAttribute('aria-busy', 'true')
  expect(region).not.toHaveAttribute('aria-live')
  projection = { ...projection, cursor: 5003, items: [...projection.items, item(5002, 'run.end', { status: 'completed' })] }
  rerender(view(projection))
  expect(screen.getByRole('region', { name: '任务过程', busy: false })).toBe(region)
  expect(document.activeElement).toBe(input)
  fireEvent.click(screen.getByRole('button', { name: /读取更早记录/ }))
  expect(pageEntries()).toHaveLength(100)
  const jump = screen.getByRole('button', { name: '回到最新（100 条新记录）' })
  expect(jump).toHaveAttribute('title', '回到最新（100 条新记录）')
  expect(jump).toHaveTextContent('99+')
  expect(document.activeElement).toBe(input)
  fireEvent.click(jump)
  expect(pageEntries()).toHaveLength(100)
  expect(host.scrollTop).toBe(10000)
})

it('keeps actual tool arguments, output, differences and errors safe while distinguishing application from saving', () => {
  const events: ExecutionEvent[] = [
    { eventId: 'start', conversationId: 'c', taskId: 'task', runId: 'run', itemId: 'tool', time: 1, sequence: 1, source: 'builtin', type: 'tool', update: 'snapshot', data: { toolName: 'text.replace', status: 'running', input: JSON.stringify({ apiKey: 'private-key', path: 'C:/Users/person/private.md', content: '<script>window.hacked=true</script>' }) } },
    { eventId: 'finish', conversationId: 'c', taskId: 'task', runId: 'run', itemId: 'tool', time: 2, sequence: 2, source: 'builtin', type: 'tool', update: 'snapshot', data: { status: 'completed', output: '{"receipt":"returned"}', applicationStatus: 'failed', error: 'cannot apply', diff: '- before\n+ requested', documentId: 'document', revision: 3 } },
  ]
  let projection = foldExecutionEvents(emptyExecutionProjection('c'), events)
  const locate = vi.fn()
  const { container, rerender } = render(<ExecutionTimeline projection={projection} onLocateDocument={locate} />)
  expand(screen.getByRole('article', { name: '工具组' }))
  const card = screen.getByRole('article', { name: '工具执行' }); expand(card)
  expect(within(card).getByText('已运行')).toBeInTheDocument()
  expect(within(card).getByText('应用失败')).toBeInTheDocument()
  expect(within(card).queryByText('保存未确认')).not.toBeInTheDocument()
  expect(within(card).getByRole('region', { name: '参数' })).toHaveTextContent('[已隐藏]')
  expect(within(card).getByRole('region', { name: '参数' })).not.toHaveTextContent('private-key')
  expect(within(card).getByRole('region', { name: '参数' })).not.toHaveTextContent('C:/Users/person')
  expect(container.querySelector('script')).toBeNull()
  expect(within(card).getByRole('region', { name: '实际差异' })).toHaveTextContent('+ requested')
  expect(within(card).getByRole('region', { name: '错误详情' })).toHaveTextContent('cannot apply')
  fireEvent.click(within(card).getByRole('button', { name: '定位文档' })); expect(locate).toHaveBeenCalledWith('document')
  projection = foldExecutionEvents(projection, [{ ...events[1], eventId: 'applied', sequence: 3, data: { applicationStatus: 'applied', documentId: 'document', revision: 4 } },
    { ...events[1], eventId: 'save-failed', sequence: 4, itemId: 'save', type: 'document.save', data: { documentId: 'document', revision: 4, saveStatus: 'failed' } }])
  rerender(<ExecutionTimeline projection={projection} onLocateDocument={locate} />)
  expect(within(card).getByText('已应用')).toBeInTheDocument()
  expect(within(card).getByText('保存失败')).toBeInTheDocument()
  expect(within(card).getByRole('region', { name: '参数' })).toHaveTextContent('private.md')
})

it('loads large outputs on demand in readable pages and treats external tool completion independently', async () => {
  const ref = { id: 'a'.repeat(64), bytes: 25000, mime: 'text/plain;charset=utf-8' as const }
  const external = { ...item(0, 'tool', { status: 'running', outputRef: ref }), source: 'external-mcp' as const }
  const projection: ExecutionProjection = { conversationId: 'external', cursor: 1, items: [external] }
  const readBlob = vi.fn(async () => 'x'.repeat(25000))
  const { rerender } = render(<ExecutionTimeline projection={projection} readBlob={readBlob} />)
  expand(screen.getByRole('article', { name: '工具组' }))
  const card = screen.getByRole('article', { name: '工具执行' }); expand(card)
  expect(readBlob).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /读取完整内容/ }))
  await screen.findByRole('button', { name: /继续读取内容/ })
  expect(within(card).getByRole('region', { name: '工具输出' }).querySelector('pre')?.textContent).toHaveLength(12000)
  fireEvent.click(screen.getByRole('button', { name: /继续读取内容/ }))
  expect(within(card).getByRole('region', { name: '工具输出' }).querySelector('pre')?.textContent).toHaveLength(24000)
  rerender(<ExecutionTimeline projection={{ ...projection, cursor: 2, items: [{ ...external, data: { ...external.data, status: 'completed' } }, { ...item(1, 'document.save', { saveStatus: 'saved' }), runId: 'manual-save' }] }} readBlob={readBlob} />)
  expect(screen.getByRole('region', { name: '任务过程', busy: false })).toBeInTheDocument()
  expect(screen.getByText(/仅显示实际工具事实/)).toBeInTheDocument()
  expect(readBlob).toHaveBeenCalledTimes(1)
})
