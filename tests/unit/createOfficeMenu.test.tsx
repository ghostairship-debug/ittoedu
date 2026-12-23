import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LessonWorkspaceShell } from '../../src/renderer/lessonWorkspace/LessonWorkspaceShell'
import type { RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import type { LessonDesktopRequest, LessonDesktopResult } from '../../src/shared/lessonDesktopContract'

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

function mount(cancel?: 'folder' | 'save') {
  const open = vi.fn(async ({ path }: { path: string }) => ({
    binding: { path, fileVersion: 'v1', bindingVersion: 1 }, bytes: new Uint8Array(),
    inspection: path.endsWith('.docx')
      ? { format: 'docx', paragraphs: [{ index: 0, text: '', editable: true }], tables: [] }
      : { format: 'xlsx', sheets: [{ name: 'Sheet1', cells: [] }] },
    history: { undoDepth: 0, redoDepth: 0, entries: [] },
  }))
  const pptx = vi.fn(() => new Promise<never>(() => {}))
  vi.stubGlobal('desktopAPI', { officeDocument: open, pptxPreview: pptx })
  const operation = vi.fn(async (input: LessonDesktopRequest): Promise<LessonDesktopResult> => {
    switch (input.operation) {
      case 'choose-workspace': return cancel === 'folder' ? { cancelled: true } : { directory: '/workspace' }
      case 'create-office': {
        if (cancel === 'save') return { cancelled: true }
        const name = (input.name || '空白') + '.' + input.format
        return { createdFile: { name, path: input.directory + '/' + name, kind: 'file' } }
      }
      default: return { lessons: [], recent: [], projects: [], entries: [] }
    }
  })
  const port: RecoverableDocumentFilePort = {
    openDocument: vi.fn(), saveDocument: vi.fn(), watchDocument: () => () => {},
  }
  render(<LessonWorkspaceShell lessonOperation={operation} documentPort={port} />)
  return { operation, open, pptx }
}

function fromHome(format: string) {
  const home = within(screen.getByRole('region', { name: '没有打开的文件' }))
  fireEvent.click(home.getByRole('button', { name: new RegExp(format) }))
}

it('uses the folder picker once and opens new originals from home and the tab menu', async () => {
  const { operation, open, pptx } = mount()
  fromHome('DOCX')
  await screen.findByRole('tab', { name: '空白.docx' })
  expect(open).toHaveBeenCalledWith({ type: 'office-document.open', draft: true, path: '/workspace/空白.docx' })
  for (const format of ['xlsx', 'pptx']) {
    const toggle = screen.getByLabelText('新建标签页')
    fireEvent.click(toggle)
    const menu = within(toggle.closest('details')!)
    const choices = within(menu.getByRole('group', { name: '新建文件' }))
    expect(choices.getAllByRole('button').map(button => button.textContent)).toEqual(['果铃工程', 'PPT 演示', 'Word 文档', 'Excel 表格', '网页', '更多'])
    expect(menu.getByRole('group', { name: '打开与导入' })).toBeVisible()
    expect(menu.getByLabelText('文档名')).toHaveValue('')
    fireEvent.change(menu.getByLabelText('文档名'), { target: { value: '计划' } })
    const choice = choices.getByRole('button', { name: new RegExp(format.toUpperCase()) })
    await waitFor(() => expect(choice).toBeEnabled())
    fireEvent.click(choice)
    expect(await screen.findByRole('tab', { name: '计划.' + format })).toHaveAttribute('aria-selected', 'true')
  }
  expect(operation.mock.calls.filter(([request]) => request.operation === 'choose-workspace')).toHaveLength(1)
  expect(operation).toHaveBeenCalledWith({ operation: 'create-office', format: 'xlsx', directory: '/workspace', name: '计划', openPaths: ['/workspace/空白.docx'] })
  expect(open).toHaveBeenCalledWith({ type: 'office-document.open', draft: true, path: '/workspace/计划.xlsx' })
  expect(pptx).toHaveBeenCalledWith({ type: 'pptx-preview.open', draft: true, path: '/workspace/计划.pptx' })
})

it.each(['folder','save'] as const)('does not open an editor when the %s dialog is cancelled', async cancel => {
  const { operation, open, pptx } = mount(cancel)
  fromHome('XLSX')
  await waitFor(() => expect(operation).toHaveBeenCalledWith(expect.objectContaining({ operation: cancel === 'folder' ? 'choose-workspace' : 'create-office' })))
  await waitFor(() => expect(within(screen.getByRole('region', { name: '没有打开的文件' })).getByRole('button', { name: /XLSX/ })).toBeEnabled())
  expect(operation.mock.calls.filter(([request]) => request.operation === 'create-office')).toHaveLength(cancel === 'folder' ? 0 : 1)
  expect(open).not.toHaveBeenCalled()
  expect(pptx).not.toHaveBeenCalled()
  expect(screen.getByRole('region', { name: '没有打开的文件' })).toBeInTheDocument()
})
