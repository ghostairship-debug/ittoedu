import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OfficeFieldDialog } from '../../src/renderer/documentFiles/office/OfficeFieldDialog'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { compareOfficeFields } from '../../src/shared/workbench/officeFieldRecovery'
import type { OfficeFieldInspection } from '../../src/shared/workbench/officeFields'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import type { WorkspaceOfficeLinksRequest, WorkspaceOfficeLinksResponse } from '../../src/shared/workbench/workspaceOfficeLinks'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true } })
})
afterEach(() => { cleanup(); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal') })

const paragraph = (shapeId: string, shapeName: string, text: string) => ({
  id: 'slide1#' + shapeId, shapeId, shapeName, label: '第 1 页 · ' + shapeName, text, slide: 0, paragraph: 0,
})
const old: OfficeFieldInspection = {
  format: 'pptx',
  paragraphs: [paragraph('2', '标题', '春游报名'), paragraph('7', '人数', '有 23 人'), paragraph('9', '判定', '暂缓')],
  fields: [
    { id: 'title', paragraphId: 'slide1#2', value: '春游报名', lastValue: '春游报名', start: 0, conflict: false,
      source: { kind: 'docx', path: '通知.docx', target: { kind: 'title' }, mode: 'live' } },
    { id: 'amount', paragraphId: 'slide1#7', value: '23', lastValue: '23', start: 2, conflict: false,
      source: { path: '报名.xlsx', sheet: '原表', cell: 'C3', mode: 'manual' } },
    { id: 'outcome', paragraphId: 'slide1#9', value: '暂缓', lastValue: '暂缓', start: 0, conflict: false,
      source: { path: '报名.xlsx', sheet: '原表', cell: 'I1', mode: 'live' } },
  ],
}
const current: WorkspaceOfficeLinksResponse = {
  binding: { path: '/work/说明.pptx', bindingVersion: 2, fileVersion: 'current' },
  inspection: { format: 'pptx', fields: [],
    paragraphs: [paragraph('18', '标题', '手改标题'), paragraph('19', '人数', '有 23 人'), paragraph('20', '人数', '有 24 人')] },
  changed: false, conflicts: [], notices: [],
}
const commit = 'd'.repeat(40)
const button = (name: string) => screen.getByRole('button', { name })

async function open() {
  const calls: WorkspaceOfficeLinksRequest['request'][] = []
  const onChange = vi.fn()
  const files = (async (input: WorkspaceFilesRequest) => {
    if (input.type === 'workspace-links') return input.request.action === 'sources' ? ['说明.pptx', '备份/说明.pptx'] : []
    if (input.type === 'workspace-versions') return { versions: [{ name: '投影前', commit, files: [{ path: '说明.pptx' }, { path: '报名.xlsx' }] }] }
    if (input.type !== 'workspace-office-links') throw Error(input.type)
    expect(input.binding).toEqual(current.binding)
    const request = input.request
    calls.push(request)
    if (request.action === 'compare') return { ...current,
      recovery: { ...compareOfficeFields(old, current.inspection), version: request.commit ?? 'copy-v1' } }
    if (request.action === 'recover' && request.commit) throw Error('对照版本已变化，请重新比对。')
    return { ...current, changed: true }
  }) as WorkspaceFilesAPI
  render(<WorkspaceMediaSourceProvider directory="/work" files={files}>
    <OfficeFieldDialog files={files} workspaceId="local" result={current} restored={null} disabled={false}
      moves={[]} notice="" review={[]} onChange={onChange} onClose={vi.fn()} />
  </WorkspaceMediaSourceProvider>)
  fireEvent.click(button('找回关联'))
  await screen.findByRole('option', { name: '备份/说明.pptx' })
  const version = await screen.findByRole('option', { name: /投影前.*说明\.pptx/ })
  expect(screen.queryByRole('option', { name: '说明.pptx' })).toBeNull()
  expect(screen.queryByRole('option', { name: /报名\.xlsx/ })).toBeNull()
  const choose = (value: string) => fireEvent.change(screen.getByLabelText('对照旧稿'), { target: { value } })
  return { calls, onChange, choose, version: (version as HTMLOptionElement).value }
}

it('lets the author recover only explicitly selected locations after all markers are lost', async () => {
  const { calls, onChange, choose } = await open()
  choose('备份/说明.pptx')
  fireEvent.click(button('对比关联'))
  const title = within(await screen.findByRole('group', { name: /通知.docx/ }))
  expect(title.getByRole('radio', { name: '保留现状' })).toBeChecked()
  expect(title.getByText(/保留手改/)).toBeVisible()
  expect(screen.getByText(/没有找到可确认/)).toBeVisible()
  expect(button('补回所选关联')).toBeDisabled()
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(title.getByRole('radio', { name: /#18/ }))
  const amount = within(screen.getByRole('group', { name: /原表!C3/ }))
  fireEvent.click(amount.getByRole('radio', { name: /#19/ }))
  expect(button('补回 2 处关联')).toBeEnabled()
  fireEvent.click(amount.getByRole('radio', { name: /#20/ }))
  expect(amount.getByRole('radio', { name: /#19/ })).not.toBeChecked()
  fireEvent.click(amount.getByRole('radio', { name: '保留现状' }))
  fireEvent.click(button('补回 1 处关联'))
  await screen.findByText(/已补回 1 处关联.*请保存演示文稿/)
  expect(calls).toEqual([{ action: 'compare', path: '备份/说明.pptx' }, {
    action: 'recover', path: '备份/说明.pptx', version: 'copy-v1',
    choices: [{ id: 'title', paragraphId: 'slide1#18', start: 0, text: '手改标题' }],
  }])
  expect(onChange).toHaveBeenCalledOnce()
})

it('uses an explicit historical baseline and clears stale options when switching sources', async () => {
  const { calls, onChange, choose, version } = await open()
  choose(version)
  fireEvent.click(button('对比关联'))
  fireEvent.click(await screen.findByRole('radio', { name: /#19/ }))
  fireEvent.click(button('补回 1 处关联'))
  await screen.findByText('对照版本已变化，请重新比对。')
  expect(calls).toEqual([{ action: 'compare', path: '说明.pptx', commit }, {
    action: 'recover', path: '说明.pptx', commit, version: commit,
    choices: [{ id: 'amount', paragraphId: 'slide1#19', start: 2, text: '23' }],
  }])
  choose('备份/说明.pptx')
  expect(button('补回所选关联')).toBeDisabled()
  expect(screen.queryByRole('radio')).toBeNull()
  fireEvent.click(button('返回'))
  await waitFor(() => expect(button('找回关联')).toBeEnabled())
  expect(onChange).not.toHaveBeenCalled()
})
