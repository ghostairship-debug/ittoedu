import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceRecoveryPanel } from '../../src/renderer/workbench/WorkspaceRecoveryPanel'
import type { DocumentRecoverySummary } from '../../src/shared/workbench/desktop'

afterEach(cleanup)

it('labels HTML recovery rows by bound or suggested filename while keeping other document labels', async () => {
  const draft = (name: string, kind: DocumentRecoverySummary['kind']): DocumentRecoverySummary => ({
    name, kind, documentId: name, epoch: 'epoch', revision: 2, dirty: true, recoverable: true,
    binding: { kind: 'untitled', suggestedName: name },
  })
  const rows: DocumentRecoverySummary[] = [
    draft('未命名.html', 'text'),
    { ...draft('原稿', 'text'), binding: { kind: 'file', path: 'D:/活动/原稿.HTM', bindingVersion: 1, version: null } },
    draft('笔记.html.txt', 'text'),
    draft('记录.md', 'markdown'),
    { ...draft('课件.glx', 'text'), glx: true },
  ]
  const api = { recoverySummaries: async () => rows, recoverable: vi.fn(), restore: vi.fn(), discardRecovery: vi.fn(), subscribe: () => () => {} }
  render(<WorkspaceRecoveryPanel api={api} onRestored={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: '恢复稿（5）' }))
  for (const [name, label] of [['未命名.html', 'HTML 网页'], ['原稿.HTM', 'HTML 网页'], ['笔记.html.txt', '纯文本文档'],
    ['记录.md', 'Markdown 文档'], ['课件.glx', '果铃工程']]) {
    expect(screen.getByText(name).closest('li')?.textContent).toContain(label + ' · 尚未恢复')
  }
})
