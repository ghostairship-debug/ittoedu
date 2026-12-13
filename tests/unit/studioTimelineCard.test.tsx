import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkbenchSurfaceContext, type WorkbenchSurface } from '../../src/renderer/lessonWorkspace/view/WorkbenchSurface'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { StudioStoryboard } from '../../src/renderer/workbench/studio/StudioStoryboard'
import { emptyStory, type StoryShot } from '../../src/renderer/workbench/studio/storyboard'
import { readStoryDraft, saveStoryDraft } from '../../src/renderer/workbench/studio/storyboardStorage'
import type { ExecutionSendInput } from '../../src/shared/workbench/executionDesktop'

vi.mock('../../src/renderer/workbench/studio/storyboardStorage', () => ({
  readStoryDraft: vi.fn(), saveStoryDraft: vi.fn(async () => {}),
}))
vi.mock('../../src/renderer/workbench/studio/storyboardMedia', () => ({
  inspectShot: async () => ({ poster: '' }), preparePreview: async () => () => {}, webmSupported: () => false,
}))

const originalApi = window.desktopAPI
afterEach(() => {
  cleanup()
  window.desktopAPI = originalApi
  elementCards.setWorkspace(null)
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

it('routes the assistant to the current clip only, previews the whole timeline separately and commits one reversible edit', async () => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true }, close() {} })
  const project = emptyStory()
  const video: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '镜头.webm', mime: 'video/webm',
    duration: 6, start: 1, end: 5, fit: 'contain', muted: false, caption: '远景' }
  const still: StoryShot = { ...video, id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '图.png',
    mime: 'image/png', duration: null, start: 0, end: 4, caption: '近景' }
  project.story.shots = [video, still]
  for (const shot of project.story.shots) project.media.set(shot.asset, new Blob(['data'], { type: shot.mime }))
  vi.mocked(readStoryDraft).mockResolvedValueOnce({ ...project, revision: null })

  const conversation = { workspaceId: 'alpha', conversationId: 'local', revision: 1, messages: [] }
  let reply: object = { intent: { seconds: 2 } }
  const send = vi.fn(async (request: ExecutionSendInput) => ({
    conversation: { ...conversation, messages: [{ role: 'assistant', runId: 'run', text: JSON.stringify(reply) }] },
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
  const surface = { mode: 'studio', section: 'storyboard', studioReference: { current: null }, studioEdit: { current: null } } as unknown as WorkbenchSurface
  const view = render(<WorkbenchSurfaceContext.Provider value={surface}>
    <StudioStoryboard workspaceId="alpha" onInsert={vi.fn()}/>
  </WorkbenchSurfaceContext.Provider>)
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
  expect(JSON.parse(request.text.split('\n').at(-1)!)).toMatchObject({ instruction: '保留两秒', items: [{ id: 1 }] })
  expect(request.text).not.toContain(video.id)
  expect(request.text).not.toContain('近景')
  expect(screen.getByText(/终点.*5 → 3/)).toBeVisible()
  expect(saveStoryDraft).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByLabelText('关闭 AI 卡')) })

  reply = { changes: [{ id: 2, patch: { caption: '新片头', seconds: 4 } }], intent: { totalSeconds: 6, order: [2, 1] } }
  fireEvent.click(screen.getByLabelText('AI 编排分镜'))
  fireEvent.change(screen.getByLabelText('AI 修改要求'), { target: { value: '近景开场，近景仍为四秒，合计六秒' } })
  await act(async () => { fireEvent.click(screen.getByText('发送')) })
  expect(screen.getByText(/总时长.*00:08.00 → 00:06.00/)).toBeVisible()
  expect(saveStoryDraft).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByText('应用修改')) })
  expect(saveStoryDraft).toHaveBeenCalledTimes(1)
  const saved = vi.mocked(saveStoryDraft).mock.lastCall![2]
  expect(saved.story.shots).toEqual([{ ...still, end: 4, caption: '新片头' }, { ...video, end: 3 }])
  expect(saved.media.get(video.asset)).toBe(project.media.get(video.asset))
  expect(screen.getByLabelText('镜头字幕')).toHaveValue('远景')
  await act(async () => { fireEvent.click(screen.getByLabelText('关闭 AI 卡')) })
  await act(async () => { fireEvent.click(screen.getByLabelText('撤销分镜编辑')) })
  expect(vi.mocked(saveStoryDraft).mock.lastCall![2].story.shots).toEqual([video, still])
  await act(async () => { fireEvent.click(screen.getByLabelText('重做分镜编辑')) })
  expect(vi.mocked(saveStoryDraft).mock.lastCall![2].story).toEqual(saved.story)
  view.unmount()
  expect(surface.studioEdit?.current).toBeNull()
})
