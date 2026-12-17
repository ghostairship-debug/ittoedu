import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OfficeFieldButton, OfficeFieldLinks } from '../../src/renderer/documentFiles/office/OfficeFieldLinks'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import type { LessonFileTab } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { officeWorkbookKey, type OfficeField } from '../../src/shared/workbench/officeFields'
import type { WorkspaceFilesAPI, WorkspaceFilesChange, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { workspaceOfficeLinksRequestSchema, type WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'

beforeEach(() => { Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true } }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal') })
const project = '统计/A.glx', commit = 'a'.repeat(40)
const book = (assetId: string) => ({ path: project, embedded: { projectId: 'trip', assetId, name: '报名.xlsx' } })
const field = (id: string, asset: string): OfficeField => ({
  id, paragraphId: 'p', start: 0, value: '17', lastValue: '17', conflict: false,
  source: { ...book(asset), mode: 'live', sheet: '名单', cell: 'A1', anchor: { sheet: '名单', cell: 'A1', from: 0 } },
})
const button = (name: string) => screen.getByRole('button', { name })
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const choose = async (hint: string) => {
  const option = await screen.findByRole('option', { name: project + ' · 报名.xlsx · ' + hint }) as HTMLOptionElement
  change('来源工作簿', option.value)
  await waitFor(() => expect(screen.getByLabelText('工作表')).toBeEnabled())
}

async function mount(ppt = false, initial: OfficeField[] = []) {
  const calls: WorkspaceOfficeLinksRequest['request'][] = [], scans: Array<string | undefined> = []
  let fields = initial, notify: (change: WorkspaceFilesChange) => void
  let blocked: Promise<never> | undefined
  const path = ppt ? '/work/汇报.pptx' : '/work/通知.docx'
  const position = ppt ? { slide: 0, shapeId: '3' } : {}
  const paragraph = { ...position, id: 'p', paragraph: 0, label: '首段', text: '17 人' }
  const files = (async (input: WorkspaceFilesRequest) => {
    if (input.type === 'root') return { workspaceId: 'w', resolvedPath: input.directory, rootEntryId: 'r' }
    if (input.type === 'watch' || input.type === 'unwatch') return {}
    if (input.type === 'workspace-links') {
      if (input.request.action !== 'project-workbooks') return ['名单.xlsx']
      scans.push(input.request.commit)
      return input.request.commit ? [{ ...book('old'), hint: '去年' }]
        : [{ ...book('left'), hint: '甲班' }, { ...book('right'), hint: '乙班' }]
    }
    if (input.type === 'workspace-versions') return { versions: [{ name: '初稿', commit, files: [{ path: project }] }] }
    if (input.type !== 'workspace-office-links') throw new Error(input.type)
    const request = workspaceOfficeLinksRequestSchema.parse(input).request
    calls.push(request)
    if (request.action === 'refresh' && blocked) {
      const response = blocked
      blocked = undefined
      return response
    }
    if (request.action === 'relink') fields = fields.map(f => f.id === request.id ? { ...f, source: request.source } : f)
    const result = { binding: input.binding, inspection: { format: ppt ? 'pptx' : 'docx', paragraphs: [paragraph], fields },
      notices: [], conflicts: [], changed: false }
    if (request.action === 'refresh') return { ...result, observed: Object.fromEntries(fields
      .filter(f => request.fieldIds?.includes(f.id)).map(f => [f.id, officeWorkbookKey(f.source)])) }
    if (request.action === 'sheet') return { ...result, sourceVersion: request.embedded?.assetId,
      workbook: { sheets: ['名单', '复核'], sheet: request.sheet ?? '名单', cells: [{ cell: 'A1', value: '20' }] } }
    if (request.action === 'previewRange') return { ...result, range: { version: 'checked',
      cells: [{ cell: 'A1', row: 0, column: 0, before: '17', value: '20' }] } }
    return result
  }) as WorkspaceFilesAPI
  files.subscribe = listener => { notify = listener; return () => {} }
  vi.stubGlobal('desktopAPI', { workspaceFiles: files })
  const ui = (bindingVersion: number, officePending = false) => {
    const snapshot = { binding: { path, bindingVersion, fileVersion: 'v' + bindingVersion }, bytes: new Uint8Array(),
      history: { undoDepth: 0, redoDepth: 0, entries: [] } }
    const tab: LessonFileTab = { id: 'd', path, kind: ppt ? 'presentation' : 'word', name: '通知', lesson: null, dirty: false, officePending,
      pptxSnapshot: ppt ? { ...snapshot, inspection: { format: 'pptx', slides: [], width: 800, height: 600, workspaceFields: fields } } : undefined,
      officeSnapshot: ppt ? undefined : { ...snapshot, inspection: { format: 'docx', paragraphs: [], tables: [], workspaceFields: fields } } }
    return <WorkspaceMediaSourceProvider directory="/work" files={files}>
      <OfficeFieldLinks tab={tab} capture={async () => tab}>
        <OfficeFieldButton target={{ ...position, paragraph: 0, start: 0, text: '17' }} disabled={false}
          table={ppt ? undefined : { label: '表 1', target: { format: 'docx', table: 0, row: 0, column: 0 } }} />
      </OfficeFieldLinks>
    </WorkspaceMediaSourceProvider>
  }
  const view = render(ui(1))
  const open = button(ppt ? '关联 Excel 或 Word' : '关联 Excel')
  await waitFor(() => expect(open).toBeEnabled())
  return { scans, calls, open: async () => { fireEvent.click(open); await screen.findByRole('option', { name: '名单.xlsx' }) },
    update(next: OfficeField[], bindingVersion = 2, pending = false) { fields = next; view.rerender(ui(bindingVersion, pending)) },
    interruptRefresh() {
      let fail!: (reason: Error) => void
      blocked = new Promise<never>((_, reject) => { fail = reject })
      return () => act(async () => fail(new Error('Office 草稿已更新，请重新读取后修改。')))
    },
    save: () => act(async () => notify({ workspaceId: 'w', changedPaths: [project] })) }
}

it('opens the GLX picker on demand and retains the selected original through a sheet change and live Word binding', async () => {
  const { open, calls, scans } = await mount()
  await open()
  expect(scans).toEqual([])
  change('工作簿来源', 'project')
  await choose('乙班')
  change('工作表', '复核')
  await waitFor(() => expect(screen.getByLabelText('单元格')).toBeEnabled())
  expect(calls.at(-1)).toEqual({ action: 'sheet', ...book('right'), sheet: '复核' })
  change('单元格', 'A1')
  change('更新方式', 'live')
  fireEvent.click(button('关联所选文字'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(calls.at(-1)).toMatchObject({ action: 'bind', sourceVersion: 'right',
    source: { ...book('right'), sheet: '复核', cell: 'A1', mode: 'live' } })
})

it('relinks a PPT field to a workbook found only in the selected Git version without carrying over the old anchor', async () => {
  const { open, calls, scans } = await mount(true, [field('id', 'left')])
  await open()
  fireEvent.click(button('更改'))
  await screen.findByText('20', { selector: 'mark' })
  expect(screen.getByLabelText('来源工作簿')).toHaveValue(officeWorkbookKey(book('left')))
  change('更新方式', 'pinned')
  await screen.findByRole('option', { name: /初稿/ })
  change('本地版本', commit)
  await choose('去年')
  expect(scans).toEqual([undefined, commit])
  expect(screen.queryByRole('option', { name: /甲班/ })).toBeNull()
  expect(calls.at(-1)).toMatchObject({ action: 'sheet', ...book('old'), commit })
  change('单元格', 'A1')
  fireEvent.click(button('更新关联'))
  await screen.findByRole('status')
  expect(calls.at(-1)).toEqual({ action: 'relink', id: 'id', sourceVersion: 'old',
    source: { ...book('old'), mode: 'pinned', commit, sheet: '名单', cell: 'A1' } })
})

it('uses one saved project original for range preview and manual binding', async () => {
  const { open, calls } = await mount()
  await open()
  change('工作簿来源', 'project')
  await choose('甲班')
  fireEvent.click(button('按区域关联'))
  change('Excel 区域', 'A1:A1')
  fireEvent.click(button('预览区域'))
  fireEvent.click(await screen.findByRole('button', { name: '关联 1 个单元格' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const source = { ...book('left'), mode: 'manual', sheet: '名单', range: 'A1:A1' }
  expect(calls.slice(-2)).toMatchObject([{ action: 'previewRange', source }, { action: 'bindRange', source, version: 'checked' }])
})

it('rechecks a field switched to another workbook at the same path and keeps distinct observations on one save', async () => {
  const { calls, update, save, scans } = await mount(false, [field('one', 'left'), field('two', 'left')])
  update([field('one', 'right'), field('two', 'left')])
  await waitFor(() => expect(button('关联 Excel')).toBeEnabled())
  expect(calls.at(-1)).toMatchObject({ action: 'refresh', checkOnly: true, fieldIds: ['one'] })
  await save()
  expect(calls.at(-1)).toMatchObject({ action: 'refresh', changedPaths: [project], fieldIds: ['one', 'two'],
    observed: { one: officeWorkbookKey(book('right')), two: officeWorkbookKey(book('left')) } })
  expect(scans).toEqual([])
})

it('carries a PPT refresh interrupted by a different slide edit to the newer draft, skipping hand edits and undo', async () => {
  const original = [field('same', 'left'), field('manual', 'left'), field('undo', 'right')]
  const { calls, update, save, interruptRefresh } = await mount(true, original)
  const reject = interruptRefresh()
  await save()
  update(original, 1, true)
  await reject()
  expect(calls).toHaveLength(2)
  const edited = [original[0], { ...original[1], value: '手改', conflict: true }, { ...original[2], value: '15', lastValue: '15' }]
  update(edited)
  await waitFor(() => expect(button('关联 Excel 或 Word')).toBeEnabled())
  expect(calls).toHaveLength(3)
  expect(calls[2]).toEqual({ action: 'refresh', liveOnly: true, fieldIds: ['same'], changedPaths: [project],
    observed: { same: officeWorkbookKey(book('left')) }, review: [] })

  const failed = interruptRefresh()
  await save()
  await failed()
  expect(calls).toHaveLength(4)
  update(edited, 3)
  expect(calls).toHaveLength(4)
})
