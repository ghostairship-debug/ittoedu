import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceVersionsCompare } from '../../src/renderer/lessonWorkspace/view/WorkspaceVersionsCompare'
import type { WorkspaceFilesAPI } from '../../src/shared/workbench/workspaceFiles'
import type { WorkspaceVersionsRequest } from '../../src/shared/workbench/workspaceVersions'

afterEach(cleanup)

const doc = '通知.docx', ppt = '班会.pptx'
const version = (name: string, commit: string) => ({
  name, commit, createdAt: '2026-12-15T08:00:00Z',
  files: [doc, ppt].map(path => ({ path, bytes: 5000, blob: commit })),
})
const previous = version('第一稿', 'a'.repeat(40))
const current = version('第二稿', 'b'.repeat(40))
const mount = (files: WorkspaceFilesAPI) => render(<WorkspaceVersionsCompare workspaceId="class" files={files}
  active={current} versions={[current, previous]} date={new Intl.DateTimeFormat('zh-CN')} />)

it('aligns paragraphs after an insertion, displays both actual locations and only reads the expanded Office file', async () => {
  const reads: WorkspaceVersionsRequest['request'][] = []
  mount((async ({ request }: WorkspaceVersionsRequest) => {
    reads.push(request)
    if (request.action !== 'text') throw new Error('意外调用')
    const first = request.commit === previous.commit
    if (request.path === ppt) return [{ id: 'shape', paragraph: 0, slide: 1, shapeId: '5',
      label: '第 2 页 · 标题 · 第 1 段', text: first ? '暂缓' : '成行' }]
    const lines = first ? ['欢迎', '达到 70% 即成行', '谢谢'] : ['春游', '欢迎', '达到 75% 即成行', '谢谢']
    return lines.map((text, paragraph) => ({ id: 'p' + paragraph, paragraph, text, label: `第 ${paragraph + 1} 段` }))
  }) as WorkspaceFilesAPI)
  expect(reads).toHaveLength(0)
  fireEvent.click(screen.getAllByRole('button', { name: '查看文字变化' })[0])
  const table = within(await screen.findByRole('table', { name: '文字变化' }))
  expect(table.getByText('春游')).toBeVisible()
  expect(table.getByText('第 2 段').parentElement).toHaveTextContent('达到 70% 即成行')
  expect(table.getByText('第 3 段').parentElement).toHaveTextContent('达到 75% 即成行')
  expect(table.queryByText(/欢迎|谢谢/)).toBeNull()
  expect(reads).toEqual([previous, current].map(v => ({ action: 'text', path: doc, commit: v.commit })))
  fireEvent.click(screen.getByRole('button', { name: '查看文字变化' }))
  expect(await screen.findByText(/仅比较幻灯片文字/)).toBeVisible()
  expect(screen.getAllByText('第 2 页 · 标题 · 第 1 段')).toHaveLength(2)
  expect(screen.getByText('暂缓')).toBeVisible()
  expect(screen.getByText('成行')).toBeVisible()
  expect(reads.slice(2)).toEqual([previous, current].map(v => ({ action: 'text', path: ppt, commit: v.commit })))
})

it('distinguishes no readable text changes from an unreadable historical file', async () => {
  const files = vi.fn(async ({ request }: WorkspaceVersionsRequest) => {
    if (request.action === 'text' && request.path === ppt) throw new Error('无法读取此演示文稿')
    return [{ id: 'p0', paragraph: 0, label: '第 1 段', text: '保留' }]
  })
  mount(files as WorkspaceFilesAPI)
  fireEvent.click(screen.getAllByRole('button', { name: '查看文字变化' })[0])
  expect(await screen.findByText(/未发现文字变化/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '查看文字变化' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('无法读取此演示文稿')
  expect(screen.queryByText(/未发现文字变化/)).toBeNull()
})
