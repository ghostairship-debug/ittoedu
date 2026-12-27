import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { StudioStoryboard } from '../../src/renderer/workbench/studio/StudioStoryboard'
import { emptyStory, type StoryShot } from '../../src/renderer/workbench/studio/storyboard'
import { readStoryDraft, saveStoryDraft } from '../../src/renderer/workbench/studio/storyboardStorage'

vi.mock('../../src/renderer/workbench/studio/StudioObjectAi', () => ({ StudioObjectAi: () => null }))
vi.mock('../../src/renderer/workbench/studio/storyboardStorage', () => ({
  readStoryDraft: vi.fn(), saveStoryDraft: vi.fn(async () => {}),
}))
vi.mock('../../src/renderer/workbench/studio/storyboardMedia', () => ({
  inspectShot: async () => ({ poster: '' }), preparePreview: async () => () => false, webmSupported: () => false,
}))
afterEach(() => { cleanup(); vi.clearAllMocks() })

const click = async (button: HTMLElement) => act(async () => { fireEvent.click(button) })
const seek = (time: string) => fireEvent.change(screen.getByLabelText('播放位置'), { target: { value: time } })
const trim = async (end: string) => {
  const field = screen.getByLabelText('出点（秒）')
  fireEvent.change(field, { target: { value: end } })
  await act(async () => { fireEvent.blur(field) })
}

async function openShot(source: 'image' | 'video' = 'video') {
  const project = emptyStory()
  const still = source === 'image'
  const shot: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), start: 0, caption: '', fit: 'contain', muted: false,
    name: still ? '湖岸.png' : '课堂.webm', mime: still ? 'image/png' : 'video/webm',
    duration: still ? null : 4, end: still ? .7 : 4 }
  project.story.shots.push(shot)
  project.media.set(shot.asset, new Blob([source], { type: shot.mime }))
  vi.mocked(readStoryDraft).mockResolvedValueOnce({ ...project, revision: null })
  render(<StudioStoryboard workspaceId="lesson" onInsert={() => {}} />)
  await screen.findByLabelText('镜头字幕')
}

it('discards an unfinished still duration on Escape before moving to the caption', async () => {
  await openShot('image')
  const field = screen.getByLabelText('停留时长（秒）')
  field.focus()
  fireEvent.change(field, { target: { value: '7' } })
  fireEvent.keyDown(field, { key: 'Escape' })
  await act(async () => { screen.getByLabelText('镜头字幕').focus() })
  expect(saveStoryDraft).not.toHaveBeenCalled()
  expect(field).toHaveValue(.7)
  expect(screen.getByLabelText('撤销分镜编辑')).toBeDisabled()
})

it('undoes a shot fit change from the selector without reverting the caption', async () => {
  await openShot('image')
  const caption = screen.getByLabelText('镜头字幕')
  const fit = screen.getByRole('combobox', { name: '画面适配' })
  caption.focus()
  await act(async () => { fireEvent.change(caption, { target: { value: '候鸟飞回湖岸' } }) })
  expect(fireEvent.keyDown(caption, { key: 'z', ctrlKey: true })).toBe(true)
  fit.focus()
  expect(fireEvent.keyDown(fit, { key: 'ArrowDown' })).toBe(true)
  await act(async () => { fireEvent.change(fit, { target: { value: 'cover' } }) })
  expect(fireEvent.keyDown(fit, { key: 'z', ctrlKey: true, isComposing: true })).toBe(true)
  expect(fireEvent.keyDown(fit, { key: 'Delete' })).toBe(true)
  const saved = () => vi.mocked(saveStoryDraft).mock.lastCall![2].story.shots[0]
  await act(async () => { expect(fireEvent.keyDown(fit, { key: 'z', ctrlKey: true })).toBe(false) })
  expect(saved()).toMatchObject({ caption: '候鸟飞回湖岸', fit: 'contain' })
  await act(async () => { expect(fireEvent.keyDown(fit, { key: 'y', ctrlKey: true })).toBe(false) })
  expect(saved()).toMatchObject({ caption: '候鸟飞回湖岸', fit: 'cover' })
})

it('leaves composition keys to the input method and applies timing on Enter and blur', async () => {
  await openShot()
  const field = screen.getByLabelText('出点（秒）')
  field.focus()
  fireEvent.change(field, { target: { value: '3.5' } })
  fireEvent.keyDown(field, { key: 'Escape', isComposing: true })
  fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
  expect(field).toHaveFocus()
  expect(field).toHaveValue(3.5)
  expect(saveStoryDraft).not.toHaveBeenCalled()
  await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
  expect(vi.mocked(saveStoryDraft).mock.lastCall![2].story.shots[0].end).toBe(3.5)
  field.focus()
  fireEvent.change(field, { target: { value: '3.1' } })
  await act(async () => { screen.getByLabelText('镜头字幕').focus() })
  expect(saveStoryDraft).toHaveBeenCalledTimes(2)
  expect(vi.mocked(saveStoryDraft).mock.lastCall![2].story.shots[0].end).toBe(3.1)
})

it('keeps the playhead and subtitle redo when a split and reordered clip is dropped back on itself', async () => {
  await openShot()
  seek('1')
  await click(screen.getByText('分割'))
  seek('2')
  await click(screen.getByText('分割'))
  await trim('3.5')
  await click(screen.getByText('前移'))
  seek('1.3')
  await act(async () => { fireEvent.change(screen.getByLabelText('镜头字幕'), { target: { value: '课堂讨论' } }) })
  await click(screen.getByLabelText('撤销分镜编辑'))
  const saves = vi.mocked(saveStoryDraft).mock.calls.length
  const clip = screen.getByLabelText('镜头序列').querySelector<HTMLElement>('[aria-pressed="true"]')!
  const dataTransfer = { files: [], effectAllowed: 'all' }
  fireEvent.dragStart(clip, { dataTransfer })
  await act(async () => { fireEvent.drop(clip, { dataTransfer }) })
  expect(screen.getByLabelText('播放位置')).toHaveValue('1.3')
  expect(saveStoryDraft).toHaveBeenCalledTimes(saves)
  await click(screen.getByLabelText('重做分镜编辑'))
  expect(vi.mocked(saveStoryDraft).mock.lastCall![2].story.shots.map(s => [s.start, s.end, s.caption]))
    .toEqual([[0, 1, ''], [2, 3.5, '课堂讨论'], [1, 2, '']])
})

it('keeps a trim available for redo when restore is pressed on an already full clip', async () => {
  await openShot()
  await trim('3')
  await click(screen.getByLabelText('撤销分镜编辑'))
  await click(screen.getByText('恢复全片'))
  expect(screen.getByLabelText('重做分镜编辑')).toBeEnabled()
  await click(screen.getByLabelText('重做分镜编辑'))
  expect(screen.getByLabelText('出点（秒）')).toHaveValue(3)
})
