// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { path as ffmpeg } from '@seankit/ffmpeg'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { readVtt } from '../../src/renderer/workbench/studio/storyboardCaptions'
import { readStudioClip, writeStudioClip, type StudioWorkspace } from '../../src/renderer/workbench/studio/storyboardStorage'
import { emptyStory, type StoryShot } from '../../src/renderer/workbench/studio/storyboard'
import { applyStoryboard, storyboardProposal } from '../../src/renderer/workbench/studio/storyboardAi'
import { studioChanges } from '../../src/renderer/workbench/studio/studioProposal'
import { arrangeEditList, readEditList, writeEditList } from '../../src/renderer/workbench/studio/storyboardEditList'

it('reopens standalone playback settings, rebases timed captions and preserves the original', async () => {
  const blobs = new Map<string, Blob>()
  const files: StudioWorkspace = { read: async name => blobs.get(name), write: async (name, blob) => { blobs.set(name, blob) } }
  const media = new Blob(['original'], { type: 'video/webm' })
  const clip = { trimStart: 1, trimEnd: 6, duration: 7, rate: 2, volume: .4, muted: true }
  const captions = { offsetSeconds: .5, vtt: 'WEBVTT\n\n00:01.500 --> 00:04.500\n字幕' }
  const path = await writeStudioClip('draft', files, media, clip, captions)
  const reopened = await readStudioClip('draft', files, path)
  expect(reopened).toMatchObject({ ...clip, captions })
  expect(await reopened.media.text()).toBe('original')
  expect(readVtt(reopened.playbackVtt!).cues).toEqual([{ start: .5, end: 2, text: '字幕' }])
})

it('samples only selected footage and exports independently edited volume for contiguous shots', async () => {
  const source = execFileSync(ffmpeg!, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=duration=1:size=128x96:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libvpx', '-c:a', 'libopus', '-f', 'webm', 'pipe:1'])
  const { story } = emptyStory()
  const shot: StoryShot = { id: crypto.randomUUID(), asset: crypto.randomUUID(), start: .1, end: .5, name: '课堂.webm',
    duration: 1, mime: 'video/webm', fit: 'contain', muted: false, caption: '' }
  story.shots = [shot, { ...shot, id: crypto.randomUUID(), start: .5, end: .9 }]
  const selection = storyboardProposal(story, 'test')
  const edited = applyStoryboard(story, studioChanges('{"changes":[{"id":1,"patch":{"volume":0.25}}]}', selection, selection))
  const imported = arrangeEditList(readEditList(writeEditList(edited.shots)), story.shots, [])
  expect(imported.shots).toEqual(edited.shots)
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
    export { storyboardEvidence, standaloneEvidence } from './src/renderer/workbench/studio/storyboardEvidence'
    export { readVtt } from './src/renderer/workbench/studio/storyboardCaptions'
    export { playStory } from './src/renderer/workbench/studio/storyboardMedia'
    export { clipEvidence } from './src/renderer/workbench/studio/clipEvidence'
  ` }, bundle: true, write: false, format: 'iife', globalName: 'testBoard', target: 'es2022' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.route('https://story.invalid/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
    await page.goto('https://story.invalid/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const result = await page.evaluate(async ({ movie, story }) => {
      const api = Reflect.get(window, 'testBoard')
      const file = new Blob([new Uint8Array(movie)], { type: 'video/webm' })
      const project = { story, media: new Map([[story.shots[0].asset, file]]) }
      const selected = await api.storyboardEvidence(project, [story.shots[1]], story.shots[1], .6, false)
      const all = await api.storyboardEvidence(project, story.shots, story.shots[1], .6, true)
      const track = api.readVtt('WEBVTT\n\n00:00.100 --> 00:00.300\n原字幕')
      const cue = await api.standaloneEvidence({ media: file, trimStart: 0, trimEnd: .9, duration: 1, edits: { 0: '手改' } },
        track, .1, 0, true)
      const canvas = document.createElement('canvas')
      canvas.width = 128
      canvas.height = 96
      const bytes = await api.playStory(canvas, project, 0, true, () => {}, new AbortController().signal)
      const output = await api.clipEvidence({ source: bytes, start: 0, end: .8, mimeType: 'video/webm', audio: true, frames: 'none' })
      const samples = new Int16Array(output.audio.bytes.buffer, 44)
      const loudness = (at: number) => samples.slice(at * 16000, (at + .18) * 16000).reduce((sum, value) => sum + Math.abs(value), 0)
      return { selected: [selected.images.length, selected.instruction, !!selected.audio],
        board: [all.images.length, all.audio.name], cue: [cue.instruction, cue.audio.bytes.length],
        relativeVolume: loudness(.1) / loudness(.5) }
    }, { movie: Array.from(source), story: edited })
    expect(result.selected).toEqual([3, expect.stringContaining('0.540、0.700、0.860'), false])
    expect(result.board).toEqual([2, 'shot-2-clip.wav'])
    expect(result.cue).toEqual([expect.stringContaining('手改'), 44 + 3200 * 2])
    expect(result.relativeVolume).toBeCloseTo(.25, 1)
  } finally { await browser.close() }
}, 20000)
