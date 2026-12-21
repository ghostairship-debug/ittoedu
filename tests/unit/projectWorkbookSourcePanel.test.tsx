import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkspaceEmbeddedSource } from '../../src/shared/workbench/workspaceLinks'
import { EmbeddedSources, matchesSource } from '../../src/renderer/lessonWorkspace/view/WorkspaceLinksDialog'

afterEach(cleanup)
const sources: WorkspaceEmbeddedSource[] = [
  { id: 'A/报名.xlsx', name: '报名.xlsx', format: 'xlsx', views: [], readers: [
    { id: '通知.docx', name: '通知.docx', format: 'docx', location: '第 3 页', fields: ['报名!C3 → count'] },
  ] },
  { id: 'B/报名.xlsx', name: '报名.xlsx', format: 'xlsx', views: [
    { instanceId: 'main', location: '第 2 页', detail: '签到!A1:B3' },
    { instanceId: 'extra', location: '第 6 页', detail: '明细!A5:D7' },
  ], readers: [] },
  { id: '通知.docx', name: '通知.docx', format: 'docx', views: [
    { instanceId: 'notice', location: '第 3 页', detail: '通知正文' },
  ], readers: [] },
]
it('can find an unplaced workbook by its field and locate the reader outside the filtered inventory', () => {
  const locate = vi.fn()
  const filtered = sources.filter(source => matchesSource(source, 'c3'))
  render(<EmbeddedSources sources={sources} filtered={filtered} locate={locate} />)
  expect(screen.getByText('报名.xlsx（1）')).toBeVisible()
  expect(screen.getByText('报名!C3 → count')).toBeVisible()
  expect(screen.queryByText('报名.xlsx（2）')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '定位使用处 通知.docx' }))
  expect(locate).toHaveBeenCalledWith('notice')
})

it('keeps duplicate numbering, selection and independent actions stable after filtering', () => {
  const locate = vi.fn(), extract = vi.fn()
  const filtered = sources.filter(source => matchesSource(source, '明细'))
  render(<EmbeddedSources sources={sources} filtered={filtered} locate={locate} selected={['extra']}
    actions={item => <button onClick={() => extract(item.id)}>提取</button>} />)
  fireEvent.click(screen.getByText('报名.xlsx（2）'))
  expect(screen.getByText(/2 个视图共享/)).toHaveTextContent('独立内嵌')
  expect(screen.getByText(/明细!A5:D7 · 画布已选/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '定位 报名.xlsx（2） 第 6 页 明细!A5:D7' }))
  expect(locate).toHaveBeenCalledWith('extra')
  fireEvent.click(screen.getByRole('button', { name: '提取' }))
  expect(extract).toHaveBeenCalledWith('B/报名.xlsx')
})
