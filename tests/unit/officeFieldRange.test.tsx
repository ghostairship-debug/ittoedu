import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OfficeFieldButton, OfficeFieldLinks } from '../../src/renderer/documentFiles/office/OfficeFieldLinks'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import type { LessonFileTab } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import type { OfficeTableTarget } from '../../src/shared/workbench/officeFields'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { workspaceOfficeLinksRequestSchema, type WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true } })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  officeFocus.setOpenFiles([], null)
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
})
const button = (name: string) => screen.getByRole('button', { name })
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const commit = 'c'.repeat(40)

async function open(target: OfficeTableTarget) {
  const calls: WorkspaceOfficeLinksRequest['request'][] = []
  const ppt = target.format === 'pptx'
  const path = '/work/说明.' + target.format, label = ppt ? '第 1 页 · 名单' : '表格 2'
  const binding = { path, bindingVersion: 2, fileVersion: 'current' }
  const files = (async (input: WorkspaceFilesRequest) => {
    if (input.type === 'root') return { workspaceId: 'root', rootEntryId: 'dir', resolvedPath: input.directory }
    if (input.type === 'watch' || input.type === 'unwatch') return {}
    if (input.type === 'workspace-links') return input.request.action === 'scope' ? null : ['报名.xlsx']
    if (input.type === 'workspace-versions') return { versions: [{ name: '第一版', commit, files: [{ path: '存档.xlsx' }] }] }
    if (input.type !== 'workspace-office-links') throw Error(input.type)
    const request = workspaceOfficeLinksRequestSchema.parse(input).request
    expect(input.binding).toEqual(binding)
    calls.push(request)
    const result = { binding, inspection: { format: target.format, paragraphs: [], fields: [] }, conflicts: [], notices: [], changed: false }
    if (request.action === 'sheet') return { ...result, workbook: { sheets: ['原表', '复核'], sheet: request.sheet ?? '原表', cells: [] } }
    if (request.action === 'previewRange') {
      const cells = Array.from({ length: 9 }, (_, i) => {
        const row = Math.floor(i / 3), col = i % 3
        return { cell: 'ABC'[col] + (row + 1), row: target.row + row, column: target.column + col, before: '原文' + i,
          ...(i === 4 ? { reason: 'Excel 合并单元格' } : { value: '读数' + i }) }
      })
      return { ...result, range: { version: 'checked', cells } }
    }
    if (request.action === 'bindRange' && request.source.mode === 'pinned') throw Error('来源已改变，请重新预览。')
    return { ...result, changed: request.action === 'bindRange' }
  }) as WorkspaceFilesAPI
  vi.stubGlobal('desktopAPI', { workspaceFiles: files })
  const snapshot = { bytes: new Uint8Array(), binding, history: { undoDepth: 0, redoDepth: 0, entries: [] } }
  const tab: LessonFileTab = {
    id: 'doc', path, name: '说明', dirty: false, kind: ppt ? 'presentation' : 'word', lesson: null,
    pptxSnapshot: ppt ? { ...snapshot, inspection: { format: 'pptx', slides: [], width: 800, height: 600 } } : undefined,
    officeSnapshot: ppt ? undefined : { ...snapshot, inspection: { format: 'docx', paragraphs: [], tables: [] } },
  }
  render(<WorkspaceMediaSourceProvider directory="/work" files={files}>
    <OfficeFieldLinks tab={tab} capture={async () => tab}>
      <OfficeFieldButton disabled={false} table={{ target, label }} />
    </OfficeFieldLinks>
  </WorkspaceMediaSourceProvider>)
  const name = ppt ? '关联 Excel 或 Word' : '关联 Excel'
  await waitFor(() => expect(button(name)).toBeEnabled())
  fireEvent.click(button(name))
  await screen.findByRole('option', { name: '报名.xlsx' })
  expect(button('单处关联')).toHaveAttribute('aria-pressed', 'true')
  if (ppt) expect(button('找回关联')).toBeEnabled()
  fireEvent.click(button('按区域关联'))
  expect(screen.getByText(label + ' · 从第 ' + (target.row + 1) + ' 行第 ' + (target.column + 1) + ' 列开始')).toBeVisible()
  return calls
}

it('previews a saved Excel rectangle with absolute target positions and submits all usable cells once', async () => {
  const target = { format: 'docx', table: 1, row: 1, column: 2 } as const
  const calls = await open(target)
  change('来源工作簿', '报名.xlsx')
  await screen.findByRole('option', { name: '原表' })
  change('Excel 区域', 'a1:c3')
  change('更新方式', 'live')
  fireEvent.click(button('预览区域'))
  const panel = within(await screen.findByRole('region', { name: '区域关联预览' }))
  expect(panel.getByText('B2').closest('tr')).toHaveTextContent('第 3 行第 4 列原文4跳过 · Excel 合并单元格')
  expect(panel.getByText('C3').closest('tr')).toHaveTextContent('第 4 行第 5 列原文8读数8')
  expect(calls.map(call => call.action)).toEqual(['inspect', 'sheet', 'previewRange'])
  expect(button('关联 8 个单元格')).toBeEnabled()
  change('工作表', '复核')
  await waitFor(() => expect(button('预览区域')).toBeEnabled())
  expect(screen.queryByRole('region', { name: '区域关联预览' })).toBeNull()
  fireEvent.click(button('预览区域'))
  fireEvent.click(await screen.findByRole('button', { name: '关联 8 个单元格' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const source = { path: '报名.xlsx', sheet: '复核', range: 'A1:C3', mode: 'live' }
  expect(calls.slice(-2)).toEqual([{ action: 'previewRange', target, source }, { action: 'bindRange', target, source, version: 'checked' }])
  expect(calls.filter(c => c.action === 'bindRange')).toHaveLength(1)
})

it('reuses an open selection only from the current workspace and rechecks a PPT table on version changes', async () => {
  const target = { format: 'pptx', part: 'ppt/slides/slide5.xml', shapeId: '8', row: 0, column: 0 } as const
  officeFocus.setOpenFiles([{ path: '/else/报名.xlsx', format: 'xlsx' }, { path: '/work/报名.xlsx', format: 'xlsx' }], null)
  officeFocus.updateLocation('/else/报名.xlsx', { sheet: '其他', range: 'A4:B6' })
  officeFocus.updateLocation('/work/报名.xlsx', { sheet: '复核', range: 'A1:C3' })
  const calls = await open(target)
  expect(screen.queryByText(/其他!A4/)).toBeNull()
  fireEvent.click(button('使用选区 报名.xlsx · 复核!A1:C3'))
  await waitFor(() => expect(screen.getByLabelText('工作表')).toHaveValue('复核'))
  expect(screen.getByLabelText('Excel 区域')).toHaveValue('A1:C3')
  fireEvent.click(button('预览区域'))
  await screen.findByRole('button', { name: '关联 8 个单元格' })
  change('更新方式', 'pinned')
  expect(screen.queryByRole('button', { name: '关联 8 个单元格' })).toBeNull()
  await screen.findByRole('option', { name: /第一版/ })
  change('本地版本', commit)
  change('来源工作簿', '存档.xlsx')
  await waitFor(() => expect(button('预览区域')).toBeEnabled())
  fireEvent.click(button('预览区域'))
  fireEvent.click(await screen.findByRole('button', { name: '关联 8 个单元格' }))
  await screen.findByText('来源已改变，请重新预览。')
  expect(calls.at(-1)).toEqual({ action: 'bindRange', target, version: 'checked',
    source: { path: '存档.xlsx', sheet: '原表', range: 'A1:C3', mode: 'pinned', commit } })
  expect(screen.queryByRole('button', { name: '关联 8 个单元格' })).toBeNull()
  fireEvent.click(button('单处关联'))
  expect(button('找回关联')).toBeEnabled()
  expect(button('Word 文字')).toBeVisible()
})
