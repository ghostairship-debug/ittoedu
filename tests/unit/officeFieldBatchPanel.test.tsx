import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OfficeFieldDialog } from '../../src/renderer/documentFiles/office/OfficeFieldDialog'
import type { OfficeField } from '../../src/shared/workbench/officeFields'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { workspaceOfficeLinksRequestSchema, type WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true } })
})
afterEach(() => { cleanup(); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal') })

const button = (name: string) => screen.getByRole('button', { name })
const check = (name: string | RegExp) => screen.getByRole('checkbox', { name })
const sheet = { path: '报名.xlsx', sheet: '原表', mode: 'live' } as const
function open(restored = false) {
  const calls: WorkspaceOfficeLinksRequest['request'][] = []
  const fields: OfficeField[] = ['A1','B1','C1','A2','B2','C2','A3','B3','C3'].map((cell, i) => ({
    id: cell, paragraphId: 'p' + i, start: 0, value: '数值' + i, lastValue: '数值' + i, conflict: cell === 'B2',
    source: { ...sheet, cell, ...(cell === 'A1' && { mode: 'pinned', commit: 'a'.repeat(40) }) },
  }))
  fields.push({ id: 'title', paragraphId: 'p9', start: 0, value: '春游', lastValue: '春游', conflict: false,
    source: { kind: 'docx', path: '通知.docx', target: { kind: 'title' }, mode: 'manual' } })
  const paragraphs = fields.map((f, index) => ({ id: f.paragraphId, paragraph: index, label: '第 ' + (index + 1) + ' 段', text: f.value }))
  const result = { binding: { path: '/work/说明.pptx', bindingVersion: 1, fileVersion: 'current' },
    inspection: { format: 'pptx' as const, fields, paragraphs }, changed: false, conflicts: [], notices: [] }
  const files = (async (input: WorkspaceFilesRequest) => {
    if (input.type === 'workspace-links') return [sheet.path]
    if (input.type !== 'workspace-office-links') throw Error(input.type)
    const { request } = workspaceOfficeLinksRequestSchema.parse(input)
    calls.push(request)
    return { ...result, changed: true }
  }) as WorkspaceFilesAPI
  render(<OfficeFieldDialog files={files} workspaceId="root" result={result}
    moves={[{ action: 'relocate', from: sheet.path, to: '旧稿/报名.xlsx', fieldIds: ['B1'] }]}
    restored={restored ? '旧稿' : null} disabled={false} notice="" review={['title']} onChange={vi.fn()} onClose={vi.fn()} />)
  fireEvent.click(button('批量管理'))
  return calls
}

it('starts empty, selects one source, supports exceptions, and submits the visible selection as one edit', async () => {
  const calls = open()
  expect(screen.getByRole('status')).toHaveTextContent('已选 0 处，共 10 处')
  expect(button('断开所选并保留文字')).toBeDisabled()
  const all = check('全选 报名.xlsx 的 9 处关联')
  fireEvent.click(all)
  expect(button('断开 9 处并保留文字')).toBeEnabled()
  expect(check(/文档主标题/)).not.toBeChecked()
  fireEvent.click(check(/原表!C3/))
  expect(all).toBePartiallyChecked()
  expect(screen.getByRole('status')).toHaveTextContent('已选 8 处')
  fireEvent.click(button('断开 8 处并保留文字'))
  await screen.findByText(/已断开 8 处关联，当前文字已保留/)
  expect(calls).toEqual([{ action: 'unlinkMany', fieldIds: ['A1','B1','C1','A2','B2','C2','A3','B3'] }])
})

it('refreshes only checked references with usable sources, excluding moved, pinned and hand-edited locations', async () => {
  const calls = open()
  fireEvent.click(check('全选 报名.xlsx 的 9 处关联'))
  fireEvent.click(check(/原表!C3/))
  expect(screen.getByRole('status')).toHaveTextContent('3 处不参与刷新')
  fireEvent.click(button('刷新 5 处'))
  await waitFor(() => expect(button('批量管理')).toBeVisible())
  expect(calls).toEqual([{ action: 'refresh', fieldIds: ['C1','A2','C2','A3','B3'] }])
})

it('drops an abandoned selection and permits unlinking a single pinned field in a restored copy', async () => {
  const calls = open(true)
  fireEvent.click(check('全选 报名.xlsx 的 9 处关联'))
  fireEvent.click(button('返回'))
  expect(within(screen.getByRole('region', { name: '已关联的内容' })).getAllByRole('button', { name: '断开' })).toHaveLength(10)
  fireEvent.click(button('批量管理'))
  expect(screen.queryByRole('button', { name: /刷新/ })).toBeNull()
  expect(check('全选 报名.xlsx 的 9 处关联')).not.toBeChecked()
  fireEvent.click(check(/原表!A1/))
  fireEvent.click(button('断开 1 处并保留文字'))
  await screen.findByText(/已断开 1 处关联/)
  expect(calls).toEqual([{ action: 'unlinkMany', fieldIds: ['A1'] }])
})
