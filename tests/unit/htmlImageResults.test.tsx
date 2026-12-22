import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HtmlLightEditOverlay } from '../../src/renderer/documentFiles/html/HtmlLightEditOverlay'
import { HtmlImageResults } from '../../src/renderer/documentFiles/html/HtmlImageResults'
import type { HtmlSelectedTarget } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { WorkspaceImageChoice } from '../../src/shared/workbench/imageResultsDesktop'

const committed: DocumentSnapshot = { documentId: 'doc', epoch: 'epoch', revision: 1,
  model: { kind: 'text', source: '<img alt="标记" src="old.png" width="100">', resources: { assets: {}, components: {} } },
  binding: { kind: 'untitled', suggestedName: '草稿.html' }, dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0 }
const target: HtmlSelectedTarget = { report: { handle: 'pic', kind: 'image', rawText: 'old.png', domPath: [], sectionOrder: null,
  attributeName: 'src', rect: { x: 0, y: 0, width: 100, height: 60 }, scriptCreated: false },
  resolved: { handle: 'pic', status: 'editable', locator: { documentId: 'doc', epoch: 'epoch', revision: 1,
    bindingVersion: 0, targetKind: 'image', elementSpan: { start: 0, end: 40 },
    valueSpan: { start: 19, end: 26 }, attributeName: 'src', expectedRaw: 'old.png' } } }
const choice: WorkspaceImageChoice = { kind: 'search', ref: { kind: 'workspace', workspaceId: 'ws', resourceId: 'resource' },
  source: { kind: 'open-library', title: '班徽' }, width: 1000, height: 600 }
const original = { bytes: Uint8Array.of(4, 5), mimeType: 'image/png' }
const preview = { bytes: Uint8Array.of(1), mimeType: 'image/jpeg' }

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('URL', class extends URL { static createObjectURL = vi.fn(() => 'blob:thumbnail'); static revokeObjectURL = vi.fn() })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('finds older originals locally and retires their buttons immediately on a workspace switch', async () => {
  const items = Array.from({ length: 9 }, (_, i) => ({ ...choice, ref: { ...choice.ref, resourceId: String(i) },
    source: { ...choice.source!, title: i === 8 ? '旧图' : `封面${i}`, author: i === 8 ? '木子' : '小林' } }))
  const choices = vi.fn().mockResolvedValueOnce(items).mockResolvedValueOnce([])
  const readChoice = vi.fn(async () => preview), choose = vi.fn()
  vi.stubGlobal('desktopAPI', { imageResults: { choices, readChoice } })
  const view = render(<HtmlImageResults workspaceId="ws" busy={false} choose={choose} />)
  const filter = await screen.findByRole('searchbox', { name: '筛选图片成果' })
  const results = screen.getByRole('group', { name: '工作空间图片成果' })
  await waitFor(() => expect(results.querySelectorAll('img')).toHaveLength(4))
  expect(readChoice).toHaveBeenCalledTimes(4)
  fireEvent.change(filter, { target: { value: '木子' } })
  const older = screen.getByRole('button', { name: /旧图/ })
  await waitFor(() => expect(older.querySelector('img')).toHaveAttribute('src', 'blob:thumbnail'))
  fireEvent.click(older)
  expect(choose).toHaveBeenCalledWith(items[8])
  expect(readChoice).toHaveBeenCalledTimes(5)
  expect(readChoice).toHaveBeenLastCalledWith(items[8].ref, true)
  expect(choices).toHaveBeenCalledTimes(1)
  view.rerender(<HtmlImageResults workspaceId="other" busy={false} choose={choose} />)
  expect(screen.queryByRole('button', { name: /旧图/ })).toBeNull()
  await screen.findByText(/还没有生成/)
})

it('shows a newly available result from this workspace without replacing the current image', async () => {
  const choices = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...choice, kind: 'edit' }])
  const stop = vi.fn(), subscribe = vi.fn().mockReturnValue(stop)
  const choose = vi.fn()
  vi.stubGlobal('desktopAPI', {
    execution: { workspace: async () => ({ workspace: { workspaceId: 'ws' } }) },
    imageResults: { choices, subscribe, readChoice: async () => preview },
  })
  const view = render(<HtmlImageResults directory="/lesson" busy={false} choose={choose} />)
  await screen.findByText(/还没有生成/)
  const ready = { status: 'ready', resources: [choice.ref] }
  const emit = subscribe.mock.calls[0][0]
  act(() => emit({ workspaceId: 'other', job: ready }))
  expect(choices).toHaveBeenCalledTimes(1)
  act(() => emit({ workspaceId: 'ws', job: ready }))
  const item = await screen.findByRole('button', { name: /使用改图/ })
  expect(choose).not.toHaveBeenCalled()
  fireEvent.click(item)
  expect(choose).toHaveBeenCalledOnce()
  view.unmount()
  expect(stop).toHaveBeenCalledOnce()
})

it('refreshes the workspace picker when a native Agent returns an original without a generation job', async () => {
  const choices = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...choice, kind: 'agent' }])
  const unsubscribe = vi.fn(), subscribe = vi.fn().mockReturnValue(unsubscribe)
  const choose = vi.fn()
  vi.stubGlobal('desktopAPI', { execution: { subscribe }, imageResults: { choices, readChoice: async () => preview } })
  const view = render(<HtmlImageResults workspaceId="ws" busy={false} choose={choose} />)
  await screen.findByText(/还没有生成/)
  act(() => subscribe.mock.calls[0][0]({ type: 'image', source: 'external-mcp', data: { resourceIds: ['workspace-image:result'] } }))
  await screen.findByRole('button', { name: /使用原生 Agent 图片/ })
  expect(choose).not.toHaveBeenCalled()
  view.unmount()
  expect(unsubscribe).toHaveBeenCalledOnce()
})

async function openPicker(fullImage: Promise<typeof original>) {
  const execution = { workspace: vi.fn(async () => ({ workspace: { workspaceId: 'ws' } })) }
  const imageResults = { choices: vi.fn(async () => [choice]), readChoice: vi.fn((_ref, small) => small ? Promise.resolve(preview) : fullImage) }
  const selectImage = vi.fn()
  vi.stubGlobal('desktopAPI', { execution, imageResults, selectImage })
  const onImage = vi.fn(async () => ({ status: 'unchanged' as const, revision: 1 }))
  const view = (selected = target, snapshot = committed) => <WorkspaceMediaSourceProvider directory="/lesson">
    <HtmlLightEditOverlay committed={snapshot} target={selected} position={{ left: 0, top: 0 }} value=""
      onValue={vi.fn()} onText={vi.fn()} onImage={onImage} onClose={vi.fn()} />
  </WorkspaceMediaSourceProvider>
  const mounted = render(view())
  expect(screen.getByRole('button', { name: '替换图片' })).toBeEnabled()
  expect(imageResults.choices).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '从图片成果选择' }))
  const item = await screen.findByRole('button', { name: '使用检索图 1 班徽' })
  await waitFor(() => expect(item.querySelector('img')).toHaveAttribute('src', 'blob:thumbnail'))
  expect(execution.workspace).toHaveBeenCalledWith('/lesson')
  expect(imageResults.choices).toHaveBeenCalledWith('ws')
  expect(imageResults.readChoice).toHaveBeenCalledWith(choice.ref, true)
  fireEvent.click(item)
  expect(imageResults.readChoice).toHaveBeenLastCalledWith(choice.ref, false)
  return { mounted, view, onImage, selectImage }
}

it('replaces the selected HTML image with the original result through the same edit callback as a local file', async () => {
  const { onImage, selectImage } = await openPicker(Promise.resolve(original))
  await waitFor(() => expect(onImage).toHaveBeenCalledWith({ ...original, name: '图片成果.png' }))
  expect(selectImage).not.toHaveBeenCalled()
  expect(screen.queryByRole('group', { name: '工作空间图片成果' })).toBeNull()
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:thumbnail')
  fireEvent.click(screen.getByRole('button', { name: '替换图片' }))
  expect(selectImage).toHaveBeenCalledOnce()
  await act(async () => {})
})

it.each(['source', 'selection'])('drops a late image read after a change to the %s', async change => {
  let finish!: (image: typeof original) => void
  const { mounted, view, onImage } = await openPicker(new Promise(resolve => { finish = resolve }))
  mounted.rerender(change === 'source' ? view(target, { ...committed, revision: 2 })
    : view({ ...target, report: { ...target.report, handle: 'other' } }))
  await act(async () => { finish(original) })
  expect(onImage).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: '替换图片' })).toBeEnabled()
})
