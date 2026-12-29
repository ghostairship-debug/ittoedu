// @vitest-environment node
import { expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { captureHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { updateVideoReader, videoSource, videoTagEdits } from '../../src/main/workbench/htmlPreview/htmlVideoSource'
import { readVideoTimeline, timelineDuration, videoTimelineSchema } from '../../src/shared/html/videoTimeline'
import { htmlPreviewRequestSchema, type HtmlPreviewSourceLocator, type HtmlVideoChange } from '../../src/shared/workbench/htmlPreview'
import type { HtmlPreviewTargetReport } from '../../src/shared/html/preview/contracts'
import { launchTestChromium } from '../helpers/launchTestChromium'

const materials = 'tests/fixtures/r18CommonTasks/materials/'
const clip = async (name: string) => ({ name, mimeType: 'video/webm', bytes: await fs.readFile(materials + name) })
function report(src = ''): HtmlPreviewTargetReport {
  return { handle: 'v', kind: 'image', rawText: src, attributeName: 'src', sectionOrder: null, scriptCreated: false,
    domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'video', index: 0 }],
    video: { controls: true, loop: false, autoplay: false, muted: false, playsinline: false, preload: 'metadata', poster: false },
    imageStyle: { width: '320px', height: '180px', 'auto-height': '1' },
    live: { selector: '#clip', tag: 'video', display: 'block', movable: true, rotatable: true, translate: 'none', rotate: 'none', scale: 'none' },
    rect: { x: 0, y: 0, width: 320, height: 180 },
    authoring: { authorKey: 'video', record: { kind: 'image', binding: { kind: 'dom', baseline: '',
      path: [{ tag: 'body', index: 1 }, { tag: 'video', index: 0, attributes: { id: 'clip' } }] }, overrides: {} } } }
}

it('换片后本地重开可播放、触发原事件，恢复原片保留封面与播放设置及子源', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'video-source-'))
  const file = path.join(root, 'video.html')
  const other = '<video id="other" src="old.webm"></video>'
  const children = '<source src="old.webm" type="video/webm"><track kind="captions" label="词汇">'
  const original = '<!doctype html><body><video id="clip" width="320" controls onplaying="this.dataset.played=1">' +
    children + '</video>' + other
  const browser = await launchTestChromium()
  try {
    await fs.writeFile(file, original)
    await fs.copyFile(materials + 'motion.webm', path.join(root, 'old.webm'))
    const host = new DocumentHostService(path.join(root, 'journal'))
    const first = await host.open(file)
    if (first.binding.kind !== 'file') throw new Error('file binding')
    const service = new HtmlSourceEditService({ readDocument: id => host.internalAPI.read(id),
      execute: op => host.internalAPI.dispatch(op), withFileAccess: work => host.fileCoordinator.withFileAccess(work) })
    const key = { leaseId: 'lease', loadId: 'load' }
    const identity = { documentId: first.documentId, epoch: first.epoch, bindingVersion: first.binding.bindingVersion }
    const commit = async (target: HtmlPreviewTargetReport, change: HtmlVideoChange) => {
      const snapshot = await host.internalAPI.read(first.documentId)
      const { revision } = snapshot
      const context = { snapshot, tabId: 'tab', rootRealPath: root, entryRealPath: file, bindingPath: file,
        lease: { ...key, ...identity, revision, url: 'http://preview.test/' } }
      const resolved = await service.resolveTarget({ type: 'html-preview.resolve-target', ...key, revision, targets: [target] }, context)
      expect(resolved.targets[0]).toMatchObject({ status: 'editable', locator: { videoEditable: true, originalVideo: !!target.rawText } })
      const request = htmlPreviewRequestSchema.parse({ type: 'html-preview.edit', ...key, ...identity, operationId: 'clip-' + revision,
        baseRevision: revision, target: target.handle, change })
      if (request.type !== 'html-preview.edit') throw new Error('edit')
      const result = await service.edit(request, context)
      if (result.status !== 'applied') throw new Error(JSON.stringify(result))
      await host.saveToPath(first.documentId)
      return result.patch
    }
    const poster = { name: 'cover.svg', mimeType: 'image/svg+xml', bytes: await fs.readFile(materials + 'parabola-blue.svg') }
    const swap = await commit(report(), { kind: 'video', ...await clip('motion-blue.webm'), poster,
      controls: false, muted: true, playsinline: true, loop: true, preload: 'auto' })
    expect(swap.value).toMatch(/^data:video\/webm;base64,/)
    expect(swap.videoBefore).toEqual({ src: null, controls: '', muted: null, playsinline: null, loop: null, preload: null, poster: null })
    expect(swap.lineBreaks?.forward).toMatchObject({ css: expect.stringContaining('aspect-ratio') })
    const page = await browser.newPage()
    const play = async () => {
      await page.goto(pathToFileURL(file).href)
      const video = page.locator('#clip')
      await video.evaluate(el => (el as HTMLVideoElement).play())
      expect(await video.getAttribute('data-played')).toBe('1')
      expect(await video.getAttribute('poster')).toMatch(/^data:image\/svg\+xml;base64,/)
      return video.evaluate(el => (el as HTMLVideoElement).currentSrc)
    }
    expect(await play()).toBe(swap.value)
    const restore = await commit(report(swap.value), { kind: 'video', restore: true })
    expect(restore.video).toEqual({ src: null })
    expect(restore.videoBefore).toEqual({ src: swap.value })
    expect(await play()).toMatch(/\/old\.webm$/)
    const saved = await fs.readFile(file, 'utf8')
    expect(saved).toContain(children + '</video>' + other)
    expect(saved).not.toContain('data-gl-original-video')
    expect(saved).toContain('loop=""')
    expect(saved).not.toContain(' controls')
  } finally {
    await browser.close()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

it('单次挂载的模板视频连续换片后可恢复最初地址，独立保留新样式', async () => {
  const source = '<main id="mount"></main><template id="fragment"><video src="old.mp4?a=1&amp;b=2" poster="old.png"></video></template>' +
    '<script>document.getElementById("mount").replaceChildren(document.getElementById("fragment").content.cloneNode(true))</script>'
  const locator: HtmlPreviewSourceLocator = { documentId: 'doc', epoch: 'epoch', bindingVersion: 0, revision: 0,
    targetKind: 'image', elementSpan: { start: 0, end: 0 }, valueSpan: null, attributeName: 'src', expectedRaw: '' }
  const target = report('old.mp4?a=1&b=2')
  target.scriptCreated = true
  target.domPath.splice(2, 0, { name: 'main', index: 0 })
  const apply = async (html: string, change: HtmlVideoChange) => {
    const start = videoSource(html, target, locator, false)
    if (start === undefined) throw new Error('video')
    const edit = await videoTagEdits(html, start, change, 'test')
    target.rawText = edit.video.src ?? ''
    return edit.edits.sort((a,b) => b.from - a.from).reduce((s,e) => s.slice(0,e.from) + e.text + s.slice(e.to), html)
  }
  const one = await apply(source, { kind: 'video', ...await clip('motion.webm') })
  const two = await apply(one, { kind: 'video', ...await clip('motion-blue.webm'), autoplay: true, poster: null })
  const restored = await apply(two.replace('<video ', '<video style="opacity:.7" '), { kind: 'video', restore: true })
  expect(restored).toContain('<video style="opacity:.7" src="old.mp4?a=1&amp;b=2" autoplay="">')
})

it('离线多段剪辑保留原播放器与结束事件，按成片时间显示字幕和标注，可清除全部剪辑', async () => {
  const url = async (name: string) => 'data:video/webm;base64,' + (await clip(name)).bytes.toString('base64')
  const orig = await url('motion.webm'), insert = await url('motion-blue.webm')
  const html = '<!doctype html><meta charset="utf-8"><body><video src="original.webm" width="480"></video>' +
    '<script>const player=document.querySelector("video");player.onended=()=>{player.dataset.done=String(1+Number(player.dataset.done||0))}</script></body>'
  const timeline = videoTimelineSchema.parse({
    audio: { original: 0.7, denoise: true },
    sources: { b: { name: 'blue', src: insert, duration: 2.07 } },
    segments: [
      { start: 0.2, end: 0.8, rate: 1, volume: 0.4, muted: false },
      { start: 1.3, end: 1.6, rate: 1.5, volume: 0.25, muted: true },
      { start: 0.3, end: 0.9, rate: 1, volume: 0.5, muted: true, source: 'b' },
      { start: 0.6, end: 1.1, rate: 1.25, volume: 0.8, muted: false },
    ],
    captions: [{ start: 0, end: 1.8, text: '字幕 & </script>' }],
    annotations: [{ start: 0, end: 0.6, text: '重点', x: 60, y: 45, color: '#ffdd33', size: 25 }],
  })
  expect(timelineDuration(timeline)).toBeCloseTo(1.8)
  const apply = async (source: string, change: HtmlVideoChange) => {
    const { edits } = await videoTagEdits(source, source.indexOf('<video'), change, 'edit')
    return updateVideoReader(edits.sort((a,b) => b.from - a.from).reduce((s,e) => s.slice(0,e.from) + e.text + s.slice(e.to), source))
  }
  const edited = await apply(html, { kind: 'video', timeline })
  expect((updateVideoReader(edited).match(/id="gl-video-timeline"/g) ?? []).length).toBe(1)
  const replaced = await apply(edited, { kind: 'video', ...await clip('motion-blue.webm') })
  expect(replaced).not.toContain('data-gl-video-timeline=')
  expect(await apply(replaced, { kind: 'video', restore: true })).toBe(edited)
  const closure = await captureHtmlClosure({ html: edited, portableData: true,
    siblingFiles: new Map([['original.webm', (await clip('motion.webm')).bytes]]) })
  const bytes = await preparePortableHtml({ filename: 'lesson.html', text: edited, closure })
  const browser = await launchTestChromium()
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'video-export-'))
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.context().setOffline(true)
    const filename = path.join(root, 'delivered.html')
    await fs.writeFile(filename, bytes)
    await page.goto(pathToFileURL(filename).href)
    const video = page.locator('video')
    expect(readVideoTimeline(await video.getAttribute('data-gl-video-timeline'))).toEqual(timeline)
    expect(errors).toEqual([])
    await page.waitForFunction(() => document.querySelector('video')!.readyState >= 2 && !document.querySelector('video')!.seeking)
    const state = await video.evaluate((v: HTMLVideoElement) => ({
      time: v.currentTime, volume: v.volume, cues: Array.from(v.textTracks[0]?.activeCues ?? []).map(c => (c as VTTCue).text),
    }))
    expect(state.time).toBeCloseTo(0.2)
    expect(state.volume).toBeCloseTo(0.4)
    expect(state.cues).toEqual(expect.arrayContaining([expect.stringContaining('字幕'), expect.stringContaining('重点')]))
    const observed = await video.evaluate(async (v: HTMLVideoElement) => {
      const steps: [number, boolean, number, boolean][] = []
      const first = v.currentSrc
      v.addEventListener('seeked', () => steps.push([v.playbackRate, v.muted, v.volume, v.currentSrc !== first]))
      await v.play()
      await new Promise(resolve => v.addEventListener('ended', resolve, { once: true }))
      return { steps, time: v.currentTime, done: v.dataset.done, original: v.getAttribute('src') }
    })
    expect(errors).toEqual([])
    expect(observed.original).toBe(orig)
    expect(observed.done).toBe('1')
    expect(observed.time).toBeCloseTo(1.1, 1)
    expect(observed.steps).toEqual([[1.5,true,0.25,false],[1,true,0.5,true],[1.25,false,0.8,false]])
    expect(await apply(edited, { kind: 'video', timeline: null })).toBe(html)
  } finally {
    await browser.close()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
