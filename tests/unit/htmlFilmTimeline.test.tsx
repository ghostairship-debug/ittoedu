import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { HtmlPreviewPane } from '../../src/renderer/documentFiles/html/HtmlPreviewPane'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import { VisualRegionButton, type RegionCapture } from '../../src/renderer/workbench/regions/VisualRegionButton'
import TimeReference from '../../src/renderer/workbench/regions/TimeReference'
import type { DocumentOperation } from '../../src/shared/workbench/document'
import type { RegionFrameRequest } from '../../src/shared/workbench/visualRegion'

afterEach(() => { cleanup(); officeFocus.setOpenFiles([], null); vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function mount(source: string) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const driver = new TextDriver(), documentId = 'film', epoch = 'one'
  const session = await DocumentSession.create({ documentId, epoch, model: driver.load(new TextEncoder().encode(source)),
    binding: { kind: 'file', path: 'movie.html', version: null, bindingVersion: 1 } }, driver,
  { async append() {}, async save() { throw Error('unexpected save') } })
  const lease = { leaseId: 'l', loadId: 'a', documentId, epoch, revision: 0, bindingVersion: 1, url: 'about:blank' }
  const read = async () => session.read()
  const dispatch = vi.fn((op: DocumentOperation) => session.execute(op))
  const sample = vi.fn(async (request: RegionFrameRequest) => ({
    frames: request.seconds.map(seconds => ({ seconds, url: 'data:image/png;base64,AQ==' })), warnings: [],
  }))
  vi.stubGlobal('desktopAPI', { documents: { read, dispatch }, sampleRegionFrames: sample,
    attachments: { receive: async () => ({ id: crypto.randomUUID(), representations: [{ kind: 'image', id: 'png' }] }) } })
  onTestFinished(workbenchSelection.register(documentId, read))
  officeFocus.setOpenFiles([{ path: 'movie.html', format: 'html', documentId, epoch }], 'movie.html')
  const requests: RegionCapture[] = []
  const drafts = new HtmlTextDrafts()
  const view = () => <div className="lesson-workspace-workbench"><div className="lesson-file-tab">
    <HtmlPreviewPane lease={lease} committed={session.read()} tabId="tab" textDrafts={drafts} onReloadRequest={() => {}} onUndo={() => {}} onRedo={() => {}} />
    <VisualRegionButton shortcut disabled={false} canCapture canReceiveImage documents={[]} report={vi.fn()}
      onCapture={r => requests.push(r)}/>
  </div></div>
  const ui = render(view())
  const frame = ui.getByTitle('HTML 预览') as HTMLIFrameElement
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  let seq = 0
  const receive = (data: object) => act(async () => {
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow,
      data: { protocol: 1, leaseId: 'l', loadId: 'a', ...data } }))
  })
  const ready = async () => {
    fireEvent.load(frame)
    await receive({ event: 'ready', sectionCount: 0, sectionsAmbiguous: false })
    const mode = post.mock.calls.map(c => c[0]).findLast(m => m.type === 'html-preview.edit-mode')
    await receive({ event: 'edit-mode-ready', seq: ++seq, requestId: mode.requestId, enabled: false })
  }
  await ready()
  const film = (position: number) => receive({ event: 'film', seq: ++seq, state: {
    width: 360, height: 640, duration: 12, fps: 24, assetsReady: true, renderMode: 'canvas', playing: false, position } })
  return { ui, film, sample, session, dispatch, post, requests, refresh: async () => { ui.rerender(view()); await ready() } }
}

it('静态页面与伪标签不显示时间轴，注册时钟后可逐帧、拖移和引用时段，时间引用使用实际舞台', async () => {
  const { ui, film, post, requests, sample } = await mount('<canvas data-video-stage data-duration="99"></canvas>' +
    '<script>const tag = "<audio data-at=2>"</script><template><audio data-at=2></audio></template>')
  expect(ui.queryByLabelText('时间轴')).toBeNull()
  await film(2)
  fireEvent.click(ui.getByLabelText('下一帧'))
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ action: 'step', deltaFrames: 1 }), '*')
  fireEvent.click(ui.getByText('起点'))
  fireEvent.change(ui.getByLabelText('播放进度'), { target: { value: '5' } })
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ action: 'seek', seconds: 5 }), '*')
  await film(5)
  fireEvent.click(ui.getByText('终点'))
  fireEvent.click(ui.getByText('引用区间'))
  expect(requests).toHaveLength(1)
  await expect(requests[0].result).resolves.toMatchObject({ region: { playbackSeconds: 2, comparison: { end: 5 } } })
  expect(sample).toHaveBeenCalledWith(expect.objectContaining({ seconds: [2, 5], fps: 24, viewport: { width: 360, height: 640 } }))
  fireEvent.click(ui.getByText('清除区间'))
  fireEvent.click(ui.getByText('引用时刻'))
  await requests[1].result
  expect(sample.mock.calls[1][0].seconds).toEqual([5])
  Object.assign(HTMLDialogElement.prototype, { showModal() {}, close() {} })
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  })
  render(<TimeReference anchor={new DOMRect()} documentId="film" onCapture={vi.fn()} close={vi.fn()} report={vi.fn()}/>)
  await ui.findByText('片长 12 秒')
  expect(ui.getByText(/按 24 帧/)).toBeTruthy()
  expect(ui.getByLabelText(/时刻.*秒/)).toHaveValue(5)
})

it('无 film 的定时音频独立显示，五种声轨操作写回同一会话，逐步撤销恢复原稿', async () => {
  const prefix = '<script>const t = "<audio data-at=2>"</script><audio src="keep.wav"></audio>'
  const source = prefix + '<audio title="旁白" data-at="1" data-duration="4" src="a.wav"></audio>'
  const { ui, session, dispatch, refresh } = await mount(source)
  fireEvent.click(ui.getByText('声轨 (1)'))
  expect(ui.getByText('4 秒')).toBeTruthy()
  const edit = async (label: string, value: string, expected: string) => {
    const field = ui.getByLabelText(label)
    fireEvent.change(field, { target: { value } })
    fireEvent.blur(field)
    await waitFor(() => expect(session.read().model.source).toContain(expected))
    await refresh()
  }
  await edit('起播秒数', '2.5', 'data-at="2.5"')
  await edit('音量', '0.4', 'data-volume="0.4"')
  fireEvent.click(ui.getByLabelText('静音'))
  await waitFor(() => expect(session.read().model.source).toContain('muted'))
  await refresh()
  expect(ui.getByLabelText('取消静音')).toBeTruthy()
  await edit('音频来源', 'voice?a=1&b=2', 'src="voice?a=1&amp;b=2"')
  fireEvent.click(ui.getByLabelText('删除声轨'))
  await waitFor(() => expect(session.read().model.source).toBe(prefix))
  expect(dispatch).toHaveBeenCalledTimes(5)
  expect(session.read()).toMatchObject({ dirty: true, undoDepth: 5 })
  for (let i = 0; i < 5; i++) await session.execute({ actor: 'human', operationId: crypto.randomUUID(),
    documentId: session.documentId, epoch: 'one', baseRevision: session.read().revision, mutation: { type: 'undo' } })
  expect(session.read().model.source).toBe(source)
})
