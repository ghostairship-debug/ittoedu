// @vitest-environment node
import { expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { archiveStory, emptyStory, moveShot, openStoryArchive, type StoryShot } from '../../src/renderer/workbench/studio/storyboard'
import { captionAt, importVtt, readVtt, splitCaptions, writeVtt } from '../../src/renderer/workbench/studio/storyboardCaptions'

const saveDialog = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ dialog: { showSaveDialog: saveDialog } }))
import { writeBinaryExportFile } from '../../src/main/fileDialogs'

const file = { name: '字幕.vtt', text: '\uFEFFWEBVTT\r\n\r\nA\r\n00:00.100 --> 00:00.800\r\nA &amp; B\r\n第二行\r\n\r\n00:00:00.500 --> 00:00:01.300\r\n跨镜\r\n' }
it('edits one source cue without flattening multiline, identifier, positioning or ignored blocks', () => {
  const source = file.text.replace('00:00.800', '00:00.800 align:start') + '\r\nNOTE 旁白\r\n\r\nbad --> range\r\n待改'
  const track = readVtt(source)
  expect(track.edit({ 1: '次镜' })).toBe(source.replace('跨镜', '次镜'))
  expect(track.edit({ 0: 'A\nB' })).toBe(source.replace('A &amp; B\r\n第二行', 'A\r\nB'))
  expect(track.edit({ 0: 'A\r\nB' })).toBe(source.replace('A &amp; B\r\n第二行', 'A\r\nB'))
  expect(track.edit({ 0: 'A &amp; B\r\n第二行' })).toBe(source)
  expect(() => track.edit({ 0: 'A\r\rB' })).toThrow('空行')
  expect(track.edit({}, .1)).toContain('00:00:00.200 --> 00:00:00.900 align:start')
  expect(() => track.edit({}, -.2)).toThrow('早于原片开始')
})

it('removes one cue while preserving neighbouring edits, notes and source formatting', () => {
  const track = readVtt(file.text + '\r\nNOTE 旁白\r\n')
  const result = track.removeCue(0, { 0: '已删除', 1: '保留手改' })!
  const remaining = readVtt(result.vtt)
  expect(remaining.edit(result.edits)).toBe('\uFEFFWEBVTT\r\n\r\n00:00:00.500 --> 00:00:01.300\r\n保留手改\r\n\r\nNOTE 旁白\r\n')
  expect(remaining.removeCue(0, result.edits)).toBeUndefined()
  expect(track.cues).toHaveLength(2)
})

function project() {
  const value = emptyStory()
  const shot: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), name: '短片.webm', mime: 'video/webm',
    duration: 5, start: 1, end: 3, rate: 2, caption: '原字幕', fit: 'contain', muted: false }
  value.story.shots = [shot, { ...shot, id: crypto.randomUUID(), start: 3, end: 4, rate: .5, caption: '' }]
  value.media.set(shot.asset, new Blob(['clip'], { type: shot.mime }))
  return value
}

it('binds overlapping and crossing cues to source time and writes the edited order after a ZIP round trip', async () => {
  const value = project()
  const result = importVtt(value.story, file)
  expect(result.existing).toBe(true)
  expect(result.apply(true).shots[0].caption).toBe('')
  const story = result.apply(false)
  const [a, b] = story.shots
  expect(captionAt(a, 2)).toBe('原字幕\nA & B\n第二行\n跨镜')
  expect(captionAt(a, 2.6)).toBe('原字幕\n跨镜')
  expect(b.cues?.[0].end).toBeCloseTo(3.15)
  a.rate = 1
  story.shots = moveShot(story.shots, 0, 1)
  const loaded = openStoryArchive(await archiveStory({ ...value, story }))
  expect(loaded.story.vttSources).toEqual([file])
  expect(loaded.media.size).toBe(1)
  expect(readVtt(writeVtt(loaded.story)).cues).toEqual([
    { start: 0, end: .3, text: '跨镜' }, { start: 2, end: 4, text: '原字幕' },
    { start: 2.2, end: 3.6, text: 'A & B\n第二行' }, { start: 3, end: 4, text: '跨镜' },
  ])
})

it('splits still captions on local time, flags simplification and leaves the old project alone on invalid input', () => {
  const value = project()
  const [shot] = value.story.shots
  const { left, right } = splitCaptions({ ...shot, duration: null, start: 0, cues: [{ start: .2, end: 1.5, text: '图' }] }, 1)
  expect(left).toEqual([{ start: .2, end: 1, text: '图' }])
  expect(right).toEqual([{ start: 0, end: .5, text: '图' }])
  const styled = importVtt(value.story, { name: 'a.vtt', text: 'WEBVTT\n\n00:00.500 --> 00:05.200 align:start\n<i>字幕</i>' })
  expect(styled.warnings).toContain('纯文字')
  expect(styled.warnings).toContain('超出')
  const partial = importVtt(value.story, { ...file, text: file.text + '\ninvalid --> 00:01.000\n异常' })
  expect(partial.warnings).toContain('跳过 1 条')
  expect(partial.apply(false).shots[0].cues).toHaveLength(2)
  expect(() => importVtt(value.story, { name: 'a.vtt', text: 'WEBVTT\n\n00:00.500 --> 00:00.000\n反向' })).toThrow('开始时间')
  expect(value.story.shots[0]).not.toHaveProperty('cues')
})

it('saves UTF-8 WebVTT with a native format filter and .vtt suffix', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'story-vtt-'))
  try {
    const path = join(dir, '字幕')
    saveDialog.mockResolvedValue({ canceled: false, filePath: path })
    await writeBinaryExportFile({} as BrowserWindow, '字幕.vtt', 'vtt', new TextEncoder().encode(file.text))
    expect(saveDialog.mock.calls[0][1].filters[0].extensions).toEqual(['vtt'])
    expect(await readFile(path + '.vtt', 'utf8')).toBe(file.text)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
