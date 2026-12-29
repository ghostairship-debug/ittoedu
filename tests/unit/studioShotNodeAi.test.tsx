import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { restoreLegacyBoard } from '../fixtures/legacyStudioBoards'
import type { ComponentProps } from 'react'
import type { StudioObjectAi } from '../../src/renderer/workbench/studio/StudioObjectAi'
import { StudioStoryboard } from '../../src/renderer/workbench/studio/StudioStoryboard'
import WorkflowStudio from '../../src/renderer/workbench/studio/WorkflowStudio'
import { emptyStory, type StoryShot } from '../../src/renderer/workbench/studio/storyboard'
import { readStoryDraft, saveStoryDraft } from '../../src/renderer/workbench/studio/storyboardStorage'

const card = vi.hoisted(() => vi.fn((_props: ComponentProps<typeof StudioObjectAi>) => null))
vi.mock('../../src/renderer/workbench/studio/StudioObjectAi', () => ({ StudioObjectAi: card }))
vi.mock('../../src/renderer/workbench/studio/storyboardStorage', () => ({
  readStoryDraft: vi.fn(), saveStoryDraft: vi.fn(async () => {}),
}))
vi.mock('../../src/renderer/workbench/studio/storyboardMedia', () => ({
  inspectShot: async () => ({ poster: '' }), preparePreview: async () => () => {}, webmSupported: () => false,
}))
afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear() })

const current = () => card.mock.calls.filter(([props]) => props.selectionReference !== false).at(-1)![0]
function apply(patch: Record<string, string | boolean | number>) {
  current().apply([{ id: current().items[0].id, patch }])
}

it('edits the selected node as one local step without executing it or consuming the conversation draft', () => {
  const props = { workspaceId: 'alpha', draft: '仅本次运行', route: 'test', onClose: vi.fn(), onRun: vi.fn() }
  restoreLegacyBoard(props.workspaceId)
  const view = render(<WorkflowStudio {...props}/>)
  fireEvent.click(screen.getByText('核对与汇总'))
  const before = current().items[0]
  expect(Object.keys(before.values).sort()).toEqual(['label', 'task'])
  expect(() => apply({ label: '甲'.repeat(101) })).toThrow('100')
  act(() => apply({ label: '合并结果', task: '列出共同结论' }))
  expect(screen.getByLabelText('任务内容')).toHaveValue('列出共同结论')
  expect(screen.getByText('3 个节点 · 2 条连线')).toBeInTheDocument()
  fireEvent.click(screen.getByTitle('撤销'))
  expect(current().items).toEqual([before])
  fireEvent.click(screen.getByTitle('重做'))
  view.unmount()
  render(<WorkflowStudio {...props}/>)
  fireEvent.click(screen.getByText('合并结果'))
  expect(screen.getByLabelText('任务内容')).toHaveValue('列出共同结论')
  fireEvent.click(screen.getByText('运行流程'))
  expect(screen.getByText('确认运行')).toBeDisabled()
  expect(props.onRun).not.toHaveBeenCalled()
})

it('edits only the current clip, rejects invalid trims and preserves independent undo of manual subtitles', async () => {
  const project = emptyStory(), onInsert = vi.fn()
  const video: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '本机视频.webm', mime: 'video/webm',
    duration: 6, start: 0, end: 6, fit: 'contain', muted: false, caption: '' }
  const still: StoryShot = { ...video, id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '本机图.png', mime: 'image/png', duration: null }
  project.story.shots = [still, video]
  for (const shot of project.story.shots) project.media.set(shot.asset, new Blob(['data'], { type: shot.mime }))
  vi.mocked(readStoryDraft).mockResolvedValueOnce({ ...project, revision: null })
  render(<StudioStoryboard workspaceId="alpha" onInsert={onInsert}/>)
  const select = await screen.findByText(video.name)
  expect(current().items[0].values).toEqual({ caption: '', fit: 'contain', end: 6 })
  fireEvent.click(select)
  fireEvent.change(screen.getByLabelText('镜头字幕'), { target: { value: '手改' } })
  act(() => { expect(() => apply({ start: 5, end: 4, caption: '无效' })).toThrow('时间区间') })
  expect(saveStoryDraft).toHaveBeenCalledTimes(1)
  await act(async () => apply({ start: 1, end: 5, rate: 1.5, volume: .35, muted: true, caption: '提案', fit: 'cover' }))
  const changed = vi.mocked(saveStoryDraft).mock.lastCall![2]
  expect(changed.story.shots).toEqual([still, { ...video, start: 1, end: 5, rate: 1.5, volume: .35, muted: true, caption: '提案', fit: 'cover' }])
  expect(screen.getByLabelText('音量（%）')).toHaveValue(35)
  expect(changed.media.get(video.asset)).toBe(project.media.get(video.asset))
  expect(onInsert).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('撤销分镜编辑'))
  expect(current().items[0].values).toEqual({ caption: '手改', fit: 'contain', start: 0, end: 6, rate: 1, volume: 1, muted: false })
  fireEvent.click(screen.getByLabelText('重做分镜编辑'))
  fireEvent.click(screen.getByText('分镜写入草稿'))
  expect(onInsert).toHaveBeenCalledWith(expect.stringContaining('提案'))
})
