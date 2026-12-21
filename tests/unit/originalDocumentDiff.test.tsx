import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceWorkbookDiff } from '../../src/renderer/lessonWorkspace/view/WorkspaceWorkbookDiff'
import { WorkspaceOfficeDiff } from '../../src/renderer/lessonWorkspace/view/WorkspaceOfficeDiff'
import { CourseChanges } from '../../src/renderer/lessonWorkspace/view/WorkspaceCourseDiff'
import { compareWorkspaceDesigns } from '../../src/shared/workbench/workspaceDesignDiff'
import type { WorkspaceFilesAPI } from '../../src/shared/workbench/workspaceFiles'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const before = { commit: 'base', name: '工程当前稿', createdAt: '', files: [] }
const after = { commit: 'chosen', name: '所选来源', createdAt: '', files: [] }

it('shows current cells then the candidate and highlights Word text from the same two pinned versions', async () => {
  const read = vi.fn(async ({ request }: { request: { action: string; commit: string } }) => {
    const value = request.commit === 'base' ? 41 : 45
    return request.action === 'read' ? { bytes: Uint8Array.of(value) }
      : [{ id: 'p1', label: '第 1 段', text: '报名 ' + value + ' 人' }]
  })
  const versions = { files: read as unknown as WorkspaceFilesAPI, workspaceId: 'workspace', before, after }
  vi.stubGlobal('desktopAPI', {
    embeddedWorkbook: async ({ bytes }: { bytes: Uint8Array }) => ({
      snapshot: { inspection: { sheets: [{ name: '报名', cells: [{ cell: 'B2', value: bytes[0] }] }] } },
    }),
  })
  const { rerender } = render(<WorkspaceWorkbookDiff {...versions} path="报名.xlsx" />)
  const cells = within(await screen.findByRole('table', { name: '单元格变化' }))
  expect(cells.getAllByRole('columnheader').map(item => item.textContent)).toEqual(['单元格', '工程当前稿', '所选来源'])
  expect(cells.getByRole('rowheader')).toHaveTextContent('报名!B2')
  expect(cells.getAllByRole('cell').map(item => item.textContent)).toEqual(['41', '45'])
  rerender(<WorkspaceOfficeDiff {...versions} path="通知.docx" />)
  const paragraphs = within(await screen.findByRole('table', { name: '文字变化' }))
  expect(paragraphs.getAllByRole('cell').map(item => item.querySelector('mark')?.textContent)).toEqual(['1', '5'])
  expect(screen.queryByText('报名!B2')).toBeNull()
  expect(read.mock.calls.map(([arg]) => arg.request)).toEqual([
    { action: 'read', path: '报名.xlsx', commit: 'base' }, { action: 'read', path: '报名.xlsx', commit: 'chosen' },
    { action: 'text', path: '通知.docx', commit: 'base' }, { action: 'text', path: '通知.docx', commit: 'chosen' },
  ])
})

it('distinguishes unchanged slide text from unchanged layout', async () => {
  const files = vi.fn(async () => []) as unknown as WorkspaceFilesAPI
  render(<WorkspaceOfficeDiff files={files} workspaceId="workspace" before={before} after={after} path="班会.pptx" />)
  expect(await screen.findByText(/未发现文字变化.*仅比较幻灯片文字.*不含版式/)).toBeVisible()
})

it('aligns matching design layers without a desktop bridge', async () => {
  const board = newDesign(), layer = newLayer('text', { name: '标题' })
  const pack = (text: string) => new TextEncoder().encode(JSON.stringify({
    format: 'guoling.design', version: 1, board: { ...board, layers: [{ ...layer, text }] }, assets: [],
  }))
  const result = compareWorkspaceDesigns(pack('春游报名'), pack('春游成行'))
  render(<CourseChanges result={result} kind="图层" before={before.name} after={after.name} />)
  const table = within(await screen.findByRole('table', { name: '图层变化' }))
  expect(table.getByRole('rowheader')).toHaveTextContent(/标题.*图层文字/)
  expect(table.getAllByRole('cell').map(item => item.textContent)).toEqual(['春游报名', '春游成行'])
})
