import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionTimeline } from '../../src/renderer/workbench/ExecutionTimeline'
import { ImageResultCard } from '../../src/renderer/workbench/ImageResultCard'
import { WorkspaceMediaSourceProvider, type WorkspaceMediaSource } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import type { ImageResultEvent, ImageResultView, ImageResultsDesktopAPI } from '../../src/shared/workbench/imageResultsDesktop'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { prepareGlxImage } from '../../src/core/v2/glxImage'
import { captureSelection, workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
it('S14 image result updates preserve edit focus and previews never start image generation or application', async () => {
  const owner = { workspaceId: 'workspace', conversationId: 'conversation', runId: 'run', jobId: 'job' }
  let view: ImageResultView = { ...owner, source: 'external-mcp', applications: [], job: {
    version: 1, jobId: 'job', runId: 'run', documentId: 'document', requestDigest: 'digest', stopped: false, createdAt: '2026-09-23T00:00:00Z', updatedAt: '2026-09-23T00:00:00Z', operation: 'generate', status: 'ready',
    resources: [{ resourceId: 'image', digest: 'digest', width: 32, height: 24, byteLength: 3, mimeType: 'image/png' }],
    provenance: { executor: 'guoling-direct-chatgpt-images', endpoint: 'https://chatgpt.com/backend-api/codex/images/generations', connectionId: 'connection', connectionRevision: 1, accountId: 'account', authKind: 'oauth', billing: { kind: 'subscription' }, references: [], querySupport: 'unavailable', charge: 'unknown', requestedImageModel: 'chosen-image' },
  } }
  let emit: (event: ImageResultEvent) => void = () => {}
  const api: ImageResultsDesktopAPI = { read: vi.fn(async () => view), list: vi.fn(async () => [view]), subscribe: listener => { emit = listener; return () => {} },
    preview: vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png', width: 32, height: 24 })),
    apply: vi.fn(), edit: vi.fn(), stop: vi.fn(), }
  const documents = { list: async () => [], subscribe: () => () => {} } as unknown as DocumentHostAPI
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:preview') })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
  render(<ImageResultCard api={api} owner={owner} documents={documents} />)
  expect(await screen.findByText('图片已生成')).toBeVisible()
  expect(screen.getByText(/实际图片模型：供应商未报告/)).toBeVisible()
  const prompt = screen.getByLabelText('继续编辑图片'); fireEvent.change(prompt, { target: { value: '保留这段未发送要求' } }); prompt.focus()
  view = { ...view, job: { ...view.job, status: 'unapplied', stopped: true } }
  act(() => emit(view)); await screen.findByText('已生成，停止后尚未应用')
  expect(document.activeElement).toBe(prompt); expect(prompt).toHaveValue('保留这段未发送要求')
  fireEvent.click(screen.getByRole('button', { name: '预览图片' }))
  expect(await screen.findByAltText('生成的图片预览')).toHaveAttribute('src', 'blob:preview')
  await waitFor(() => expect(api.preview).toHaveBeenCalledExactlyOnceWith({ ...owner, resourceId: 'image' }))
  expect(api.apply).not.toHaveBeenCalled(); expect(api.edit).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: '插入图片' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '替换选中图片' })).toBeDisabled()
})

const owner = { workspaceId: 'workspace', conversationId: 'conversation', runId: 'run', jobId: 'job' }
function readyView(documentId: string): ImageResultView {
  return { ...owner, source: 'builtin', applications: [], job: {
    version: 1, ...owner, documentId, requestDigest: 'digest', stopped: false, createdAt: '2026-09-23T00:00:00Z', updatedAt: '2026-09-23T00:00:00Z',
    operation: 'generate', status: 'ready', resources: [{ resourceId: 'image', digest: 'digest', width: 1536, height: 1024, byteLength: 3, mimeType: 'image/png' }],
    provenance: { executor: 'guoling-direct-chatgpt-images', endpoint: 'https://chatgpt.com/backend-api/codex/images/generations', connectionId: 'connection', connectionRevision: 1,
      accountId: 'account', authKind: 'oauth', billing: { kind: 'subscription' }, references: [], querySupport: 'unavailable', charge: 'unknown', requestedImageModel: 'chosen-image' },
  } }
}

it.each(['再加两只白鹭', '调亮海面'])('retains the unsubmitted image edit on collapse and keeps later typing (%s)', async next => {
  const ready = readyView('workspace:fixture')
  ready.job.resources.push({ ...ready.job.resources[0], resourceId: 'second' })
  let complete!: () => void
  const edit = vi.fn(() => new Promise<void>(resolve => { complete = resolve }))
  const api = { read: vi.fn(async () => ready), list: vi.fn(async () => [ready]), edit,
    subscribe: () => () => {}, preview: vi.fn(), apply: vi.fn(), stop: vi.fn() } as unknown as ImageResultsDesktopAPI
  const { container } = render(<ExecutionTimeline workspaceId={owner.workspaceId} imageResults={api} projection={{
    conversationId: owner.conversationId, cursor: 1, items: [{ runId: owner.runId, taskId: 'task', itemId: 'art',
      source: 'builtin', type: 'image', time: 1, sequence: 1, content: [], data: { jobId: owner.jobId } }],
  }} />)
  const details = container.querySelector<HTMLDetailsElement>('.execution-timeline__card--image > details')!
  const show = (open: boolean) => act(() => { details.open = open; fireEvent(details, new Event('toggle')) })
  expect(api.read).not.toHaveBeenCalled()
  show(true)
  fireEvent.change(await screen.findByLabelText('继续编辑图片'), { target: { value: '保留水彩纹理' } })
  show(false)
  show(true)
  const prompt = await screen.findByLabelText('继续编辑图片')
  expect(api.read).toHaveBeenCalledOnce()
  expect(prompt).toHaveValue('保留水彩纹理')
  expect(edit).not.toHaveBeenCalled()
  fireEvent.change(prompt, { target: { value: '调亮海面' } })
  fireEvent.click(screen.getByRole('button', { name: '发送图片编辑请求' }))
  fireEvent.change(screen.getByLabelText('图片'), { target: { value: 'second' } })
  fireEvent.change(prompt, { target: { value: '' } })
  fireEvent.change(prompt, { target: { value: next } })
  await act(async () => { complete() })
  expect(prompt).toHaveValue(next)
  expect(edit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ resourceId: 'image', prompt: '调亮海面' }))
})

it('returns to the chosen image and its unsent draft after switching conversations, without sending it', async () => {
  const view = readyView('workspace:fixture')
  view.job.resources.push({ ...view.job.resources[0], resourceId: 'second' })
  const api: ImageResultsDesktopAPI = { read: async source => ({ ...view, ...source }), list: async () => [],
    edit: vi.fn(async () => view), subscribe: () => () => {}, preview: vi.fn(), apply: vi.fn(), stop: vi.fn() }
  const timeline = (conversationId: string) => <ExecutionTimeline workspaceId="workspace" imageResults={api} projection={{
    conversationId, cursor: 1, items: [{ runId: 'run', taskId: 'task', itemId: 'art',
      source: 'builtin', type: 'image', time: 1, sequence: 1, content: [], data: { jobId: 'job' } }],
  }} />
  const { container, rerender } = render(timeline('first'))
  const openCard = async () => {
    const details = container.querySelector<HTMLDetailsElement>('.execution-timeline__card--image > details')!
    if (!details.open) act(() => { details.open = true; fireEvent(details, new Event('toggle')) })
    return screen.findByLabelText('继续编辑图片')
  }
  const first = await openCard()
  fireEvent.change(screen.getByLabelText('图片'), { target: { value: 'second' } })
  fireEvent.change(first, { target: { value: '只让第二张图的河水变亮' } })
  rerender(timeline('other'))
  const other = await openCard()
  expect(other).toHaveValue('')
  fireEvent.change(other, { target: { value: '江面再宽一点' } })
  rerender(timeline('first'))
  expect(await openCard()).toHaveValue('只让第二张图的河水变亮')
  expect(screen.getByLabelText('图片')).toHaveValue('second')
  rerender(timeline('other'))
  expect(await openCard()).toHaveValue('江面再宽一点')
  expect(screen.getByLabelText('图片')).toHaveValue('image')
  expect(api.edit).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: '发送图片编辑请求' }))
  await waitFor(() => expect(screen.getByLabelText('继续编辑图片')).toHaveValue(''))
  rerender(timeline('first'))
  expect(await openCard()).toHaveValue('只让第二张图的河水变亮')
  rerender(timeline('other'))
  expect(await openCard()).toHaveValue('')
  expect(api.edit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    conversationId: 'other', resourceId: 'image', prompt: '江面再宽一点',
  }))
})

it('only reads and watches insertion targets when a result has an image to apply', async () => {
  const ready = readyView('workspace:fixture')
  let result: ImageResultView = { ...ready, job: { ...ready.job, status: 'running', resources: [] } }
  let emit: (event: ImageResultEvent) => void = () => {}
  const api: ImageResultsDesktopAPI = { read: async () => result, list: vi.fn(), preview: vi.fn(), apply: vi.fn(),
    edit: vi.fn(), stop: vi.fn(), subscribe: listener => { emit = listener; return () => {} } }
  const stop = vi.fn()
  const documents = { list: vi.fn(async () => []), subscribe: vi.fn(() => stop) } as unknown as DocumentHostAPI
  const { unmount } = render(<ImageResultCard api={api} owner={owner} documents={documents} />)
  await screen.findByText('图片请求进行中')
  expect(documents.list).not.toHaveBeenCalled()
  expect(documents.subscribe).not.toHaveBeenCalled()
  result = ready
  act(() => emit(result))
  await screen.findByLabelText('应用到文档')
  expect(documents.list).toHaveBeenCalledOnce()
  expect(documents.subscribe).toHaveBeenCalledOnce()
  unmount()
  expect(stop).toHaveBeenCalledOnce()
})

it('offers documents opened after an image card, without changing the chosen target or rereading every tab', async () => {
  const snapshot: DocumentSnapshot = { documentId: 'project', epoch: 'epoch', revision: 0, binding: { kind: 'untitled', suggestedName: '新工程.glx' },
    model: createGlxModel({ title: '新工程' }), dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const api: ImageResultsDesktopAPI = { read: async () => readyView('workspace:fixture'), list: vi.fn(), subscribe: () => () => {},
    preview: vi.fn(), edit: vi.fn(), stop: vi.fn(), apply: vi.fn() }
  const documents = { list: vi.fn(async () => []), read: vi.fn(async (id: string) => id === 'project' ? snapshot : {
    ...snapshot, documentId: id, binding: { kind: 'untitled', suggestedName: '网页.htm' }, model: { kind: 'text', source: '', resources: {} },
  }), subscribe: () => () => {} } as unknown as DocumentHostAPI
  type Tabs = NonNullable<WorkspaceMediaSource['workbookTabs']>['tabs']
  const renderCard = (tabs: Tabs) => <WorkspaceMediaSourceProvider directory="D:/备课" workbookTabs={{ tabs, prepareOfficeFiles: vi.fn() }}>
    <ImageResultCard api={api} documents={documents} owner={owner} />
  </WorkspaceMediaSourceProvider>
  const { rerender } = render(renderCard([]))
  const select = await screen.findByLabelText('应用到文档')
  const project = { kind: 'document' as const, id: 'project', documentId: 'project', glx: true, name: '新工程.glx', path: '', dirty: false, lesson: null }
  rerender(renderCard([project, { ...project, id: 'text', documentId: 'text', glx: false, name: '说明.txt' }]))
  expect(await screen.findByRole('option', { name: '新工程.glx' })).toHaveValue('project')
  fireEvent.change(select, { target: { value: 'project' } })
  rerender(renderCard([{ ...project, dirty: true }, { ...project, id: 'web', documentId: 'web', glx: false, name: '网页.htm' }]))
  expect(await screen.findByRole('option', { name: '网页.htm' })).toHaveValue('web')
  expect(select).toHaveValue('project')
  expect(documents.list).toHaveBeenCalledOnce()
  expect(documents.read).toHaveBeenCalledTimes(2)
})

it('shows distinguishing folders first for identical GLX names and applies by the chosen document ID', async () => {
  const snapshots: DocumentSnapshot[] = ['甲班', '乙班'].map((folder, index) => ({
    documentId: 'document-' + index, epoch: 'epoch-' + index, revision: 0, model: createGlxModel({ title: '观察课' }),
    binding: { kind: 'file', path: 'D:\\备课\\' + folder + '\\上册\\观察课.glx', version: null, bindingVersion: 1 },
    dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0,
  }))
  const api: ImageResultsDesktopAPI = { read: async () => readyView(snapshots[0].documentId), list: vi.fn(), subscribe: () => () => {},
    preview: vi.fn(), edit: vi.fn(), stop: vi.fn(), apply: vi.fn().mockResolvedValue({ revision: 1 }) }
  const documents = { list: async () => snapshots, subscribe: () => () => {} } as unknown as DocumentHostAPI
  const unregister = workbenchSelection.setFallback(async id => snapshots.find(doc => doc.documentId === id)!)
  try {
    render(<ImageResultCard api={api} owner={owner} documents={documents} />)
    const select = await screen.findByLabelText('应用到文档')
    expect(screen.getByRole('option', { name: '甲班 / 上册 / 观察课.glx' })).toHaveValue('document-0')
    const target = screen.getByRole<HTMLOptionElement>('option', { name: '乙班 / 上册 / 观察课.glx' })
    fireEvent.change(select, { target: { value: target.value } })
    expect(select).toHaveAttribute('title', 'D:\\备课\\乙班\\上册\\观察课.glx')
    fireEvent.change(screen.getByLabelText('目标页面'), { target: { value: 'start' } })
    fireEvent.click(screen.getByRole('button', { name: '插入图片' }))
    await waitFor(() => expect(api.apply).toHaveBeenCalledOnce())
    expect(vi.mocked(api.apply).mock.calls[0][0].target).toMatchObject({ documentId: 'document-1', epoch: 'epoch-1' })
  } finally { unregister() }
})

it('lets the user set a GLX insertion frame or independently replace one existing picture', async () => {
  const image = { width: 64, height: 32, mimeType: 'image/png', bytes: new Uint8Array([1]) }
  const lower = prepareGlxImage(createGlxModel({ title: '图片测试' }), {
    pageId: 'start', change: { kind: 'replace', filename: '月亮.png', mimeType: image.mimeType, bytes: image.bytes },
  }, image, 'existing')
  const model = prepareGlxImage(lower, { pageId: 'start', frame: { x: 55, y: 80, width: 64, height: 32 } },
    image, 'c837264a-2557-4eab-95a1-521b6bc645e5')
  const snapshot: DocumentSnapshot = { documentId: 'document', epoch: 'epoch', revision: 0, binding: { kind: 'untitled', suggestedName: '图片测试.glx' },
    model, dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const view = readyView(snapshot.documentId)
  const api: ImageResultsDesktopAPI = { read: vi.fn(async () => view), list: vi.fn(async () => [view]), subscribe: () => () => {}, preview: vi.fn(), edit: vi.fn(), stop: vi.fn(),
    apply: vi.fn(async input => ({ status: 'applied' as const, documentId: input.target.documentId, operationId: input.actionId, beforeRevision: 0, revision: 1, persistence: 'recoverable' as const })) }
  const documents = { list: async () => [snapshot], subscribe: () => () => {} } as unknown as DocumentHostAPI
  const unregister = workbenchSelection.setFallback(async () => snapshot)
  try {
    render(<ImageResultCard api={api} owner={owner} documents={documents} />)
    await screen.findByRole('button', { name: '插入图片' })
    fireEvent.change(screen.getByLabelText('应用到文档'), { target: { value: snapshot.documentId } })
    fireEvent.change(screen.getByLabelText('目标页面'), { target: { value: 'start' } })
    const details = screen.getByText(/画布位置与尺寸：/).closest('details')!
    await waitFor(() => expect(details.querySelector('summary')).toHaveTextContent('X 752 · Y 352 · 480×320'))
    expect(screen.getByRole('button', { name: '插入图片' })).toBeEnabled()
    fireEvent.click(details.querySelector('summary')!)
    fireEvent.change(screen.getByLabelText('X', { exact: true }), { target: { value: '730' } })
    fireEvent.change(screen.getByLabelText('Y', { exact: true }), { target: { value: '355' } })
    fireEvent.change(screen.getByLabelText('宽', { exact: true }), { target: { value: '0' } })
    expect(screen.getByRole('button', { name: '插入图片' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('宽', { exact: true }), { target: { value: '400' } })
    fireEvent.change(screen.getByLabelText('高', { exact: true }), { target: { value: '280' } })
    fireEvent.click(screen.getByRole('button', { name: '插入图片' }))
    await waitFor(() => expect(api.apply).toHaveBeenCalledWith(expect.objectContaining({ frame: { x: 730, y: 355, width: 400, height: 280 } })))
    expect(vi.mocked(api.apply).mock.calls[0][0].target.address).toEqual({ kind: 'glx-page', pageId: 'start' })
    expect(screen.getByRole('option', { name: '图层 1 · X 55 Y 80' })).toHaveAttribute('title', 'files/c837264a-2557-4eab-95a1-521b6bc645e5.png')
    const lowerImage = screen.getByRole<HTMLOptionElement>('option', { name: '2 · 月亮.png · X 1168 Y 640' })
    fireEvent.change(screen.getByLabelText('替换目标'), { target: { value: lowerImage.value } })
    expect(screen.getByLabelText('替换目标')).toHaveAttribute('title', 'files/existing.png')
    fireEvent.change(screen.getByLabelText('宽', { exact: true }), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: '替换选中图片' }))
    await waitFor(() => expect(api.apply).toHaveBeenCalledTimes(2))
    const [input] = vi.mocked(api.apply).mock.calls[1]
    expect(input.target.address).toEqual({ kind: 'glx-block', pageId: 'start', blockId: 'existing' })
    expect(input.frame).toBeUndefined()
  } finally { unregister() }
})

it.each(['caption', 'image'])('tracks the second of two identical HTML image URLs across a pending %s edit', async change => {
  const url = 'photo.png', html = '<p>春</p><img src="photo.png"><img src="photo.png">'
  const snapshot: DocumentSnapshot = { documentId: 'web', epoch: 'epoch', revision: 0, binding: { kind: 'untitled', suggestedName: '封面.html' },
    model: { kind: 'text', source: html, resources: { assets: {}, components: {} } }, dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const current = structuredClone(snapshot)
  current.model.source = change === 'caption' ? html.replace('春', '春天的花') : html.replace(/photo.png">$/, 'new.png">')
  current.revision++
  const view = readyView(snapshot.documentId)
  const api: ImageResultsDesktopAPI = { read: vi.fn(async () => view), list: vi.fn(), subscribe: () => () => {},
    preview: vi.fn(), edit: vi.fn(), stop: vi.fn(), apply: vi.fn().mockResolvedValue({ revision: 2 }) }
  const documents = { list: async () => [snapshot], subscribe: () => () => {} } as unknown as DocumentHostAPI
  const unregister = workbenchSelection.setFallback(async () => current)
  try {
    render(<ImageResultCard api={api} owner={owner} documents={documents} />)
    fireEvent.change(await screen.findByLabelText('应用到文档'), { target: { value: snapshot.documentId } })
    const from = html.lastIndexOf(url)
    act(() => workbenchSelection.setManual(snapshot.documentId, captureSelection(snapshot, [{
      kind: 'html-author-field', field: 'src', authorKey: 'image', source: { from, to: from + url.length, quote: '"' },
      record: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 2 }], baseline: url }, overrides: {} },
    }], '所选图片')))
    fireEvent.click(screen.getByRole('button', { name: '替换选中图片' }))
    if (change === 'image') {
      await screen.findByRole('alert')
      expect(api.apply).not.toHaveBeenCalled()
      return
    }
    await waitFor(() => expect(api.apply).toHaveBeenCalledOnce())
    const [input] = vi.mocked(api.apply).mock.calls[0]
    expect(input.frame).toBeUndefined()
    expect(input.target).toMatchObject({ revision: current.revision, address: { kind: 'html-author-field', field: 'src',
      source: { from: current.model.source.lastIndexOf(url) } } })
  } finally { act(() => workbenchSelection.closeDocument(snapshot.documentId)); unregister() }
})
