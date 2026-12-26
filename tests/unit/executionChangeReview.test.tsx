import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionChangeReview } from '../../src/renderer/workbench/ExecutionChangeReview'
import { textChangePreview, type ChangeReviewEntry } from '../../src/shared/workbench/executionReview'

afterEach(cleanup)

async function review(before: string, after: string, overrides: Partial<ChangeReviewEntry> = {}) {
  const entry: ChangeReviewEntry = { runId: 'run', entryId: 'edit', callId: 'edit', name: 'file.patch', path: '观察单.txt',
    source: 'host-file', status: 'applied', availability: 'ready', preview: textChangePreview(before, after), ...overrides }
  render(<ExecutionChangeReview runId="run" rollback={vi.fn()} loadPage={async () => ({
    total: 1, files: [{ path: entry.path!, entryIds: [entry.entryId] }], entries: [entry],
  })} />)
  return screen.findByRole('article')
}

it('keeps unchanged words out of both nearby edits and preserves both original texts', async () => {
  const before = '记录：灰雁 3 只，白鹭 4 只。', after = '记录：野鸭 3 只；白鹭 4 只。'
  const card = await review(before, after)
  expect([...card.querySelectorAll('del')].map(node => node.textContent)).toEqual(['灰雁', '，'])
  expect([...card.querySelectorAll('ins')].map(node => node.textContent)).toEqual(['野鸭', '；'])
  expect([...card.querySelectorAll('pre')].map(node => node.textContent)).toEqual([before, after])
  expect(within(card).getByRole('button', { name: '回退此项' })).toBeEnabled()
})

it('shows a deletion without striking unchanged words or implying a replacement', async () => {
  const card = await review('地点：东岸附近。', '地点：东岸。')
  expect(card.querySelector('del')).toHaveTextContent(/^附近$/)
  expect(card.querySelector('ins')).toBeNull()
})

it('distinguishes CRLF from LF in the first line of the submitted preview', async () => {
  const card = await review('北岸\r\n白鹭', '北岸\n白鹭')
  expect(card.querySelector('del')).toHaveTextContent('CRLF')
  expect(card.querySelector('ins')).toHaveTextContent('LF')
})

it('does not count the far edge of a shortened preview as a second edit', async () => {
  const card = await review('', '', { preview: { line: 8, truncated: true, before: '灰雁在东', after: '野鸭在东岸' } })
  expect([...card.querySelectorAll('ins')].map(node => node.textContent)).toEqual(['野鸭'])
  expect(card).toHaveTextContent('仅显示第一处差异附近的片段')
  expect(card).toHaveTextContent('回退包含此项的全部修改')
})

it('omits an artificial clipped-end deletion after an insertion on a long line', async () => {
  const rest = Array.from({ length: 120 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join('')
  const card = await review('观察：' + rest, '观察：鸥🪶' + rest)
  expect(card.querySelector('ins')).toHaveTextContent('鸥🪶')
  expect(card.querySelector('del')).toBeNull()
})

it('identifies submitted text without inferring a later edit when a file may only be open', async () => {
  const card = await review('白鹭', '灰雁', { availability: 'conflict', reason: '当前文件已改变或已由编辑器打开' })
  expect(card).not.toHaveTextContent('当前内容已改变')
  expect(card).toHaveTextContent('当前文件已改变或已由编辑器打开')
  expect(within(card).getAllByText(/AI 提交时/).some(node => !node.closest('details'))).toBe(true)
  expect(within(card).queryByRole('button', { name: '回退此项' })).toBeNull()
})

it('keeps the next page visible when an earlier rollback finishes while reading it', async () => {
  let finish!: () => void
  const resolved = new Promise<void>(resolve => { finish = resolve })
  const loadPage = vi.fn(async ({ offset }: { offset?: number }) => {
    const entries: ChangeReviewEntry[] = Array.from({ length: offset ? 1 : 50 }, (_, i) => {
      const id = String((offset ?? 0) + i + 1)
      return { entryId: id, callId: id, runId: 'run', name: 'file.write', path: '记录' + id + '.txt',
        status: 'applied', source: 'host-file', availability: 'ready' }
    })
    return { entries, total: 51, nextOffset: offset ? undefined : 50,
      files: entries.map(e => ({ path: e.path!, entryIds: [e.entryId] })) }
  })
  render(<ExecutionChangeReview runId="run" loadPage={loadPage} rollback={async () => {
    await resolved
    return { entryId: '1', status: 'reverted', message: '已恢复观察记录 1' }
  }} />)
  const first = (await screen.findByText('记录1.txt')).closest('article')!
  fireEvent.click(within(first).getByRole('button', { name: '回退此项' }))
  fireEvent.click(screen.getByRole('button', { name: '下一页' }))
  await screen.findByText('记录51.txt')
  await act(async () => { finish(); await resolved })
  expect(screen.getByText('记录51.txt')).toBeVisible()
  expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '上一页' }))
  expect(await screen.findByText('已恢复观察记录 1')).toBeInTheDocument()
})
