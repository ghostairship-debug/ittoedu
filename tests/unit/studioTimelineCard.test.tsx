import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkbenchSurfaceContext, type WorkbenchSurface } from '../../src/renderer/lessonWorkspace/view/WorkbenchSurface'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { StudioStoryboard } from '../../src/renderer/workbench/studio/StudioStoryboard'
import { ClipActions } from '../../src/renderer/workbench/studio/ClipActions'
import { emptyStory, type StoryShot } from '../../src/renderer/workbench/studio/storyboard'
import { playStory, webmSupported } from '../../src/renderer/workbench/studio/storyboardMedia'
import { storyboardEvidence } from '../../src/renderer/workbench/studio/storyboardEvidence'
import { readStoryDraft, saveStoryDraft } from '../../src/renderer/workbench/studio/storyboardStorage'
import type { ExecutionSendInput } from '../../src/shared/workbench/executionDesktop'

vi.mock('../../src/renderer/workbench/studio/storyboardStorage', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/renderer/workbench/studio/storyboardStorage')>(),
  readStoryDraft: vi.fn(), saveStoryDraft: vi.fn(async () => {}),
}))
vi.mock('../../src/renderer/workbench/studio/storyboardMedia', () => ({
  inspectShot: async () => ({ poster: '' }), preparePreview: async () => () => {}, webmSupported: vi.fn(() => false), playStory: vi.fn(),
}))
vi.mock('../../src/renderer/workbench/studio/storyboardEvidence', () => ({
  storyboardEvidence: vi.fn(async () => ({ instruction: '选段画面和字幕' })),
}))

const originalApi = window.desktopAPI
afterEach(() => {
  cleanup()
  vi.mocked(webmSupported).mockReset()
  window.desktopAPI = originalApi
  elementCards.setWorkspace(null)
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

function openStoryboard(answer: () => object) {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true }, close() {} })
  vi.mocked(saveStoryDraft).mockClear()
  const project = emptyStory()
  const video: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '镜头.webm', mime: 'video/webm',
    duration: 6, start: 1, end: 5, fit: 'contain', muted: false, caption: '远景' }
  const still: StoryShot = { ...video, id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '图.png',
    mime: 'image/png', duration: null, start: 0, end: 4, caption: '近景' }
  project.story.shots = [video, still]
  for (const shot of project.story.shots) project.media.set(shot.asset, new Blob(['data'], { type: shot.mime }))
  vi.mocked(readStoryDraft).mockResolvedValueOnce({ ...project, revision: null })

  const conversation = { workspaceId: 'alpha', conversationId: 'local', revision: 1, messages: [] }
  const send = vi.fn(async (request: ExecutionSendInput) => ({
    conversation: { ...conversation, messages: [{ role: 'assistant', runId: 'run', text: JSON.stringify(answer()) }] },
    submission: { submissionId: request.submissionId, runId: 'run', state: 'accepted' },
    run: { runId: 'run', status: 'completed' },
  }))
  window.desktopAPI = {
    execution: { send, createConversation: async () => conversation, conversation: async () => conversation,
      deleteConversation: async () => {}, subscribe: () => () => {} },
    executionSettings: { read: async () => ({
      profile: { revision: 1, roles: { conversation: { connectionId: 'local', model: 'test' } } },
      connections: [{ connection: { id: 'local', billing: { kind: 'token-plan' } }, hasCredential: true }],
    }) },
  } as unknown as typeof window.desktopAPI
  elementCards.setWorkspace('alpha')
  const surface = { mode: 'studio', section: 'storyboard', studioReference: { current: null }, studioEdit: { current: null },
    clipEdit: { current: null }, setTimeline(value: WorkbenchSurface['timeline']) { surface.timeline = value } } as unknown as WorkbenchSurface
  const insert = vi.fn()
  const studio = (context: WorkbenchSurface) => <WorkbenchSurfaceContext.Provider value={context}>
    <StudioStoryboard workspaceId="alpha" onInsert={insert}/>
  </WorkbenchSurfaceContext.Provider>
  return { project, video, still, send, surface, insert, studio, view: render(studio(surface)) }
}

it.each(['播放', '导出 WebM'])('switching documents pauses only preview and preserves progress during %s', async name => {
  vi.mocked(webmSupported).mockReturnValue(true)
  vi.mocked(playStory).mockImplementationOnce(async (_canvas, _project, _from, _record, report, signal) => {
    report(2.25)
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    return undefined
  })
  const { surface, studio, view } = openStoryboard(() => ({}))
  await screen.findByLabelText('播放位置')
  const click = async (label: string) => {
    const button = await screen.findByRole('button', { name: label })
    await act(async () => { fireEvent.click(button) })
  }
  await click(name)
  const signal = vi.mocked(playStory).mock.lastCall![5]
  await act(async () => view.rerender(studio({ ...surface, mode: 'document' })))
  expect(signal.aborted).toBe(name === '播放')
  view.rerender(studio(surface))
  expect(screen.getByLabelText('播放位置')).toHaveValue('2.25')
  if (name === '导出 WebM') await click('取消合成')
  expect(screen.getByRole('button', { name: '播放' })).toBeEnabled()
  expect(saveStoryDraft).not.toHaveBeenCalled()
})

it('reviews a matching chat reply locally without replacing the foreground shot or applying a stale proposal', async () => {
  const { surface, send, studio, view, video, still } = openStoryboard(() => ({}))
  const caption = await screen.findByLabelText('镜头字幕')
  const initial = surface.timeline!
  expect(initial.snapshot()).toContain('近景')
  expect(surface.studioReference.current!()).not.toContain('近景')
  const reply = JSON.stringify({ changes: [{ id: 2, patch: { caption: '片尾' } }] })
  await act(async () => { fireEvent.change(caption, { target: { value: '保留手改' } }) })
  const current = surface.timeline!
  expect(current.version).not.toBe(initial.version)
  expect(() => current.review(initial.version, reply)).toThrow()
  expect(screen.queryByText('应用修改')).toBeNull()
  const selection = surface.studioReference.current!()
  expect(selection).toContain('保留手改')
  await act(async () => { current.review(current.version, reply) })
  expect(screen.getByText(/字幕.*近景 → 片尾/)).toBeVisible()
  expect(surface.studioReference.current!()).toBe(selection)
  expect(saveStoryDraft).toHaveBeenCalledTimes(1)
  expect(vi.mocked(saveStoryDraft).mock.lastCall![2].story.shots[1]).toEqual(still)
  await act(async () => { fireEvent.click(screen.getByText('应用修改')) })
  expect(saveStoryDraft).toHaveBeenCalledTimes(2)
  expect(vi.mocked(saveStoryDraft).mock.lastCall![2].story.shots).toEqual([
    { ...video, caption: '保留手改' }, { ...still, caption: '片尾' },
  ])
  expect(send).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByLabelText('关闭 AI 卡')) })
  view.rerender(studio({ ...surface, section: 'design' }))
  expect(surface.timeline).toBeUndefined()
  view.rerender(studio(surface))
  expect(surface.timeline).toBeDefined()
  view.rerender(studio({ ...surface, mode: 'home' }))
  expect(surface.timeline).toBeUndefined()
})

it('routes the assistant to the current clip only, previews the whole timeline separately and commits one reversible edit', async () => {
  let reply: object = { intent: { seconds: 2 } }
  const { project, video, still, send, surface, insert, view } = openStoryboard(() => reply)
  await screen.findByLabelText('镜头字幕')
  expect(surface.studioReference.current!()).toContain('当前镜头')
  expect(send).not.toHaveBeenCalled()
  const ready = window.desktopAPI
  Reflect.deleteProperty(window, 'desktopAPI')
  await act(async () => surface.studioEdit!.current!('保留两秒'))
  expect(screen.getByLabelText('AI 修改要求')).toHaveValue('保留两秒')
  expect(screen.getByRole('alert')).toHaveTextContent('尚未就绪')
  window.desktopAPI = ready
  await act(async () => { fireEvent.click(screen.getByText('发送')) })
  expect(send).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('alert')).toBeNull()
  const request = send.mock.calls[0][0]
  expect(request).toMatchObject({ permission: 'read-only', documents: [], attachments: [] })
  expect(JSON.parse(request.text.split('\n\n')[0].split('\n').at(-1)!)).toMatchObject({ instruction: '保留两秒', items: [{ id: 1 }] })
  expect(request.text).toContain('选段画面和字幕')
  expect(storyboardEvidence).toHaveBeenLastCalledWith(expect.anything(), [video], video, 0, false)
  expect(request.text).not.toContain(video.id)
  expect(request.text).not.toContain('近景')
  expect(screen.getByText(/终点.*5 → 3/)).toBeVisible()
  expect(saveStoryDraft).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByLabelText('关闭 AI 卡')) })

  reply = { changes: [{ id: 2, patch: { caption: '新片头', seconds: 4 } }], intent: { totalSeconds: 6, order: [2, 1], ratio: '9:16' } }
  fireEvent.click(screen.getByLabelText('AI 附本镜原音'))
  fireEvent.click(screen.getByLabelText('AI 编排分镜'))
  fireEvent.change(screen.getByLabelText('AI 修改要求'), { target: { value: '整条改为 9:16 竖屏，近景开场，近景仍为四秒，合计六秒' } })
  await act(async () => { fireEvent.click(screen.getByText('发送')) })
  const timelineRequest = JSON.stringify(send.mock.lastCall![0], (_, value) =>
    value instanceof Blob ? 'MEDIA_BLOB' : value instanceof Map ? [...value] : value)
  expect(storyboardEvidence).toHaveBeenLastCalledWith(expect.anything(), [video, still], video, 0, true)
  expect(timelineRequest).not.toMatch(new RegExp([video.id, video.asset, still.id, still.asset, 'MEDIA_BLOB'].join('|')))
  expect(screen.getByText(/画幅.*16:9 → 9:16/)).toBeVisible()
  expect(screen.getByText(/总时长.*00:08.00 → 00:06.00/)).toBeVisible()
  expect(saveStoryDraft).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByText('应用修改')) })
  expect(saveStoryDraft).toHaveBeenCalledTimes(1)
  const saved = vi.mocked(saveStoryDraft).mock.lastCall![2]
  expect(saved.story.ratio).toBe('9:16')
  expect(saved.story.shots).toEqual([{ ...still, end: 4, caption: '新片头' }, { ...video, end: 3 }])
  expect(saved.media.get(video.asset)).toBe(project.media.get(video.asset))
  expect(screen.getByLabelText('镜头字幕')).toHaveValue('远景')
  await act(async () => { fireEvent.click(screen.getByLabelText('关闭 AI 卡')) })
  await act(async () => { fireEvent.click(screen.getByLabelText('撤销分镜编辑')) })
  expect(vi.mocked(saveStoryDraft).mock.lastCall![2].story.ratio).toBe('16:9')
  expect(vi.mocked(saveStoryDraft).mock.lastCall![2].story.shots).toEqual([video, still])
  await act(async () => { fireEvent.click(screen.getByLabelText('重做分镜编辑')) })
  expect(vi.mocked(saveStoryDraft).mock.lastCall![2].story.ratio).toBe('9:16')
  expect(vi.mocked(saveStoryDraft).mock.lastCall![2].story).toEqual(saved.story)

  // Select the first and third clips. All actions must leave the intervening
  // manually edited subtitle and its original media untouched.
  const bar = within(screen.getByRole('toolbar', { name: '镜头操作' }))
  const click = async (name: string) => act(async () => { fireEvent.click(bar.getByRole('button', { name })) })
  const clips = () => within(screen.getByLabelText('镜头序列')).getAllByRole('button')
  const key = async (key: string, ctrlKey = false) => act(async () => {
    fireEvent.keyDown(screen.getByLabelText('视频分镜'), { key, ctrlKey })
  })
  const latest = () => vi.mocked(saveStoryDraft).mock.lastCall![2]
  await click('复制')
  fireEvent.click(clips()[1])
  await act(async () => { fireEvent.change(screen.getByLabelText('镜头字幕'), { target: { value: '保留手改' } }) })
  const before = latest()
  fireEvent.click(clips()[0])
  fireEvent.click(clips()[2], { ctrlKey: true })
  await click('加入对话')
  expect(insert).toHaveBeenCalledWith(surface.studioReference.current!())
  expect(insert.mock.lastCall![0]).toContain('新片头')
  expect(insert.mock.lastCall![0]).toContain('远景')
  expect(insert.mock.lastCall![0]).not.toContain('保留手改')
  reply = { changes: [{ id: 1, patch: { caption: '更新近景' } }], intent: { order: [2, 1] } }
  await click('AI 修改')
  fireEvent.change(screen.getByLabelText('AI 修改要求'), { target: { value: '两镜互换，近景字幕改为更新近景' } })
  await act(async () => { fireEvent.click(screen.getByText('发送')) })
  const group = JSON.parse(send.mock.lastCall![0].text.split('\n\n')[0].split('\n').at(-1)!)
  expect(group.items.map((item: { values: { caption: string } }) => item.values.caption)).toEqual(['新片头', '远景'])
  expect(latest()).toBe(before)
  await act(async () => { fireEvent.click(screen.getByText('应用修改')) })
  await act(async () => { fireEvent.click(screen.getByLabelText('关闭 AI 卡')) })
  expect(latest().story.shots.map(s => s.caption)).toEqual(['远景', '保留手改', '更新近景'])
  expect(latest().story.shots[1]).toEqual(before.story.shots[1])
  await key('z', true)
  expect(latest().story).toEqual(before.story)
  await key('Delete')
  expect(latest().story.shots).toEqual([before.story.shots[1]])
  await key('z', true)
  expect(latest().media.get(video.asset)).toBe(project.media.get(video.asset))
  await key('d', true)
  expect(latest().story.shots.map(s => s.caption)).toEqual(['新片头', '保留手改', '远景', '新片头', '远景'])
  await key('z', true)
  fireEvent.click(clips()[2], { shiftKey: true })
  fireEvent.keyDown(screen.getByLabelText('镜头字幕'), { key: 'Backspace' })
  expect(latest().story).toEqual(before.story)
  await click('移除')
  expect(latest().story.shots).toEqual([])
  await key('z', true)
  expect(latest().story).toEqual(before.story)
  // The single cut and the storyboard can refer to the same file, but their edits are independent.
  const reopen = vi.fn(), patch = vi.fn(), currentShot = surface.studioReference.current!()
  const cut = (end: number) => <WorkbenchSurfaceContext.Provider value={surface}>
    <ClipActions scope="clip:alpha:one" name={video.name} duration={6} clip={{ start: 1, end }} edits={{}}
      reopen={reopen} onInsert={insert} onError={reason => { throw reason }} apply={patch}
      deselect={vi.fn()} setCaption={vi.fn()} removeCaption={vi.fn()} />
  </WorkbenchSurfaceContext.Provider>
  const single = render(cut(5))
  expect(surface.studioReference.current!()).toBe(currentShot)
  fireEvent.click(within(single.container).getByRole('button', { name: '加入对话' }))
  const snapshot = insert.mock.lastCall![0]
  single.rerender(cut(4))
  expect(surface.clipEdit!.current!(snapshot, '缩短一秒')).toBe(false)
  expect(reopen).not.toHaveBeenCalled()
  single.rerender(cut(5))
  reply = { changes: [{ id: 1, patch: { end: 4 } }] }
  await act(async () => { expect(surface.clipEdit!.current!(snapshot, '缩短一秒')).toBe(true) })
  expect(reopen).toHaveBeenCalledOnce()
  expect(patch).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByText('应用修改')) })
  expect(patch).toHaveBeenCalledWith({ end: 4 })
  expect(latest().story).toEqual(before.story)
  await act(async () => { fireEvent.click(screen.getByLabelText('关闭 AI 卡')) })
  single.unmount()
  expect(surface.clipEdit!.current).toBeNull()
  view.unmount()
  expect(surface.studioEdit?.current).toBeNull()
})
