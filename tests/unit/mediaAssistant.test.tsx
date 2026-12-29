import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { MediaAssistant } from '../../src/renderer/editing/media/MediaAssistant'
import { videoContext } from '../../src/renderer/documentFiles/html/HtmlVideoContext'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { clipEvidence } from '../../src/renderer/workbench/studio/clipEvidence'
import type { VideoTimeline } from '../../src/shared/html/videoTimeline'
import { executionFixture, settings } from '../helpers/elementCardFixture'

vi.mock('../../src/renderer/workbench/studio/clipEvidence', () => ({ clipEvidence: vi.fn() }))
const sample = { frames: [{ time: 2, dataUrl: 'data:image/jpeg;base64,AQI=' }], issues: [] }
const cue = (text: string) => ({ start: 1, end: 3, text })
const previous = window.desktopAPI

function SubtitleEditor() {
  const [timeline, setTimeline] = useState<VideoTimeline>({
    segments: [{ start: 0, end: 6, rate: 1, volume: 1, muted: false }], captions: [cue('原文')], annotations: [],
  })
  const context = videoContext({ handle: 'video', src: 'data:video/mp4;base64,AQI=', duration: 6, time: 2,
    selection: { kind: 'captions', index: 0 }, timeline, apply: async next => setTimeline(next) })
  return <>
    <input aria-label="字幕" value={timeline.captions[0]!.text}
      onChange={event => setTimeline({ ...timeline, captions: [cue(event.target.value)] })} />
    <MediaAssistant context={context} suggestions={['润色字幕']} />
  </>
}

function mount() {
  const f = executionFixture()
  const receive = vi.fn(async () => ({ id: crypto.randomUUID(), representations: [{ kind: 'image', id: 'original-image' }] }))
  window.desktopAPI = { execution: f.execution, executionSettings: settings(), attachments: { receive } } as unknown as typeof previous
  elementCards.setWorkspace('media')
  vi.mocked(clipEvidence).mockResolvedValue(sample)
  render(<SubtitleEditor />)
  const caption = screen.getByLabelText('字幕'), input = screen.getByLabelText('AI 修改要求')
  const button = (name: string) => screen.getByRole('button', { name })
  const send = () => fireEvent.click(button('发送'))
  const respond = async (text: string) => {
    const request = f.submissions.at(-1)!
    const reply = JSON.stringify({ summary: '改为' + text, edit: { timeline: { captions: [cue(text)] } } })
    act(() => { f.finish(request.conversationId, request.runId!, { state: 'none', fields: [] }, 'completed', reply) })
    await screen.findByText('改为' + text)
  }
  return { f, receive, input, caption, button, send, respond }
}

afterEach(async () => {
  cleanup()
  await act(async () => { elementCards.setWorkspace(null) })
  window.desktopAPI = previous
  vi.mocked(clipEvidence).mockReset()
})

it('用真实字幕选区提交、应用，再追问时保留手改，过期提案只能按当前稿重提', async () => {
  const { f, receive, caption, input, button, send, respond } = mount()
  fireEvent.change(caption, { target: { value: '第一次手改' } })
  fireEvent.click(button('润色字幕'))
  expect(input).toHaveValue('润色字幕')
  send()
  await screen.findByRole('button', { name: '停止当前' })
  expect(clipEvidence).toHaveBeenCalledWith(expect.objectContaining({ start: 1, end: 3, currentTime: 2 }))
  expect(receive).toHaveBeenCalledWith(expect.objectContaining({ mediaType: 'image/jpeg', bytes: new Uint8Array([1, 2]) }))
  expect(f.submissions[0]).toMatchObject({ text: expect.stringContaining('第一次手改'),
    attachments: [{ representationId: 'original-image', delivery: 'inline', role: 'reference' }] })
  expect(screen.getByText('附带 1 张画面')).toBeVisible()
  await respond('精简稿')
  expect(caption).toHaveValue('第一次手改')
  fireEvent.click(button('应用修改'))
  await screen.findByText('已应用，可撤销')
  expect(caption).toHaveValue('精简稿')

  fireEvent.change(input, { target: { value: '再口语一些' } })
  send()
  await screen.findByRole('button', { name: '停止当前' })
  expect(f.submissions[1].text).toContain('精简稿')
  fireEvent.change(caption, { target: { value: '第二次手改' } })
  await respond('旧版建议')
  expect(screen.getByText('当前稿或选区已改变')).toBeVisible()
  expect(screen.queryByRole('button', { name: '应用修改' })).toBeNull()
  expect(caption).toHaveValue('第二次手改')
  fireEvent.click(button('用当前稿重提'))
  expect(input).toHaveValue('再口语一些')
  expect(f.submissions).toHaveLength(2)
  send()
  await screen.findByRole('button', { name: '停止当前' })
  expect(f.api.createConversation).toHaveBeenCalledOnce()
  expect(f.submissions[2].text).toContain('第二次手改')
  expect(f.submissions[2].attachments[0].attachmentId).not.toBe(f.submissions[1].attachments[0].attachmentId)
  await respond('新版建议')
  fireEvent.click(button('应用修改'))
  await waitFor(() => expect(screen.getAllByText('已应用，可撤销')).toHaveLength(2))
  expect(caption).toHaveValue('新版建议')
})

it('收集帧期间手改会撤销本次发送，并保留编辑器内容和输入框草稿', async () => {
  const { f, receive, caption, input, button, send } = mount()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.mocked(clipEvidence).mockImplementationOnce(async () => { await gate; return sample })
  fireEvent.click(button('润色字幕'))
  send()
  await waitFor(() => expect(clipEvidence).toHaveBeenCalledOnce())
  expect(button('取消发送')).toBeVisible()
  fireEvent.change(caption, { target: { value: '发送中手改' } })
  await act(async () => { release() })
  expect((await screen.findAllByText(/收集素材期间/))[0]).toBeVisible()
  expect(receive).not.toHaveBeenCalled()
  expect(f.api.send).not.toHaveBeenCalled()
  expect(caption).toHaveValue('发送中手改')
  expect(input).toHaveValue('润色字幕')
  expect(button('发送')).toBeEnabled()
})
