// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { parseProjectDocuments, projectSummary, readProjectSection, serializeProjectDocuments, type ProjectData } from '../../../src/core/v2/guolingProject'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { launchTestChromium } from '../../helpers/launchTestChromium'

it('保存重开后，预览、交付按原片时钟剪辑和显示字幕，保留封面、总音量和单次结束事件', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(4000)
  const poster = await page.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg'))
  const path = 'motion.webm'
  const film = await readFile('tests/fixtures/r18CommonTasks/materials/' + path)
  const first = { start: 1.2, end: 1.7, volume: .25, muted: true, rate: 1 }
  const second = { start: .2, end: .7, volume: .5, muted: false, rate: 1.25 }
  const timeline = { segments: [first, second], captions: [], annotations: [] }
  const project: ProjectData = {
    manifest: { schemaVersion: 2, projectId: 'film', title: '影片', entry: 'a.html', exportPolicy: 'safe' },
    deck: { pages: [{ id: 'a', path: 'a.html', title: 'A', width: 900, height: 600 }],
      toc: [{ pageIds: ['a'] }], navigation: 'authored', mix: { volume: .5 } },
    bindings: { links: [] },
    canvas: { blocks: [{ id: 'movie', pageId: 'a', path, shared: true, frame: { x: 0, y: 0, w: 350, h: 220, z: 1 },
      media: { poster, timeline, volume: first.volume, muted: first.muted, playbackRate: first.rate },
      clip: { start: first.start, end: first.end }, captions: 'script.vtt' }], cameras: [], states: [] },
    files: { 'a.html': '<p>A</p>', [path]: film,
      'script.vtt': 'WEBVTT\n\n00:00:00.100 --> 00:00:00.900\n开头\n\n00:00:01.100 --> 00:00:01.800\n后面\n' },
  }
  const opened = parseProjectDocuments(serializeProjectDocuments(project), project.files)
  const described = structuredClone(opened)
  described.canvas.blocks[0].media!.timeline!.audio = { dub: { name: '配音', start: 0, volume: 1, src: 'data:audio/wav;base64,AAAA' } }
  for (const description of [projectSummary(described, 1), readProjectSection(described, 'canvas')]) {
    expect(JSON.stringify(description)).not.toContain('base64')
    expect(description).toMatchObject({ blocks: [{ media: { hasPoster: true,
      timeline: { audio: { dub: { name: '配音', start: 0, volume: 1 } } } } }] })
  }
  expect(described.canvas.blocks[0].media!.timeline!.audio.dub!.src).toContain('base64')
  const preview = (blockId?: string) => renderGlxSource(opened, path, { pageId: 'a', blockId,
    renderOffice: async () => '', mediaUrl: () => { throw Error('no external data') } })
  // The editor asks for the untrimmed source without a placement.
  expect(await preview()).not.toContain('data-gl-video-timeline')
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  for (const mode of ['preview', 'delivery', 'single']) {
    if (mode === 'single') delete opened.canvas.blocks[0]!.media!.timeline
    const source = mode === 'preview' ? await preview('movie') : (await compileDelivery(opened)).html
    await page.setContent(source)
    const player = page.locator('video')
    expect(await player.getAttribute('data-clip-start')).toBe('1.2')
    await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0)
    expect(await player.evaluate((v: HTMLVideoElement) => [v.poster, v.paused, v.currentTime])).toEqual([poster, true, 0])
    const seen = await player.evaluate(async (v: HTMLVideoElement, mode) => {
      if (mode === 'preview') {
        window.postMessage({ type: 'glx.media.mix', gain: .5 }, '*')
        await new Promise<void>(resolve => addEventListener('message', event => {
          if (event.data.type === 'glx.media.mix') resolve()
        }))
      }
      const events: Array<[number, number, boolean, number, string]> = []
      const finished = new Promise<void>(resolve => v.addEventListener('ended', () => resolve(), { once: true }))
      v.addEventListener('seeked', () => {
        if (v.paused) return
        const cue = v.textTracks[0]?.activeCues?.[0] as VTTCue | undefined
        events.push([+v.currentTime.toFixed(1), v.volume, v.muted, v.playbackRate, cue?.text ?? ''])
      })
      await v.play()
      await finished
      return { events, paused: v.paused }
    }, mode, { timeout: 4000 })
    const parts = [[1.2, .125, true, 1, '后面'], [.2, .25, false, 1.25, '开头']]
    expect(seen).toEqual({ events: mode === 'single' ? parts.slice(0, 1) : parts, paused: true })
  }
  expect(errors).toEqual([])
}, 20000)
