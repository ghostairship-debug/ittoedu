// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { path as ffmpeg } from '@seankit/ffmpeg'
import { build } from 'esbuild'
import { expect, it, vi } from 'vitest'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { importGlxMedia } from '../../src/main/workbench/glx/GlxInsert'
import type { glxClipSource } from '../../src/renderer/glx/glxClipSource'
import type { clipEvidence } from '../../src/renderer/workbench/studio/clipEvidence'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

it('从 GLX 按需读取选段画面与原声，不读取整部原片或沿用过期版本', async () => {
  const h = await glxOfficeSession({ 'index.html': '<main>示例</main>' })
  const file = join(h.root, '片段.webm')
  execFileSync(ffmpeg!, ['-loglevel', 'error', '-stream_loop', '-1', '-i', 'tests/fixtures/r18CommonTasks/materials/motion.webm',
    '-f', 'lavfi', '-i', 'sine=frequency=350:duration=24', '-t', '24', '-c:v', 'copy', '-c:a', 'libopus', file])
  const { documentId, epoch } = h
  const edited = await importGlxMedia(h.owner, file, { pageId: h.snapshot().deck.pages[0]!.id, epoch, baseRevision: h.session.revision })
  const scope = { documentId, epoch, baseRevision: edited.revision }
  const path = h.snapshot().manifest.media![0]!
  const ref = h.owner.readMediaRef(path)!
  const chunks = new Set<number>()
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: [
    'export { glxClipSource } from "./src/renderer/glx/glxClipSource"',
    'export { clipEvidence } from "./src/renderer/workbench/studio/clipEvidence"',
  ].join('\n') }, bundle: true, write: false, format: 'iife', globalName: 'Clip' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }))
    await page.goto('http://localhost/')
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    await page.exposeFunction('readClip', async (input: { type: string; index: number }) => {
      const result = await operateGlx(h.host, null!, input)
      if (result instanceof Uint8Array) {
        chunks.add(input.index)
        return Buffer.from(result).toString('base64')
      }
      return result
    })
    const result = await page.evaluate(async ({ scope, path }) => {
      const { Clip, readClip } = window as unknown as {
        Clip: { clipEvidence: typeof clipEvidence; glxClipSource: typeof glxClipSource }
        readClip(input: unknown): Promise<unknown>
      }
      Object.assign(window, { desktopAPI: { glx: async (input: unknown) => {
        const result = await readClip(input)
        return typeof result === 'string' ? Uint8Array.from(atob(result), ch => ch.charCodeAt(0)) : result
      } } })
      const source = await Clip.glxClipSource(scope, { files: {}, manifest: { media: [path] } } as Parameters<typeof glxClipSource>[1], path)
      try {
        const sample = await Clip.clipEvidence({ ...source, start: .2, end: .6, audio: true })
        const poster = await Clip.clipEvidence({ ...source, start: 0, end: 1, frames: 'current', currentTime: 0 })
        return { issues: sample.issues, frames: sample.frames.map(frame => +frame.time.toFixed(3)), url: source.url,
          audible: sample.audio?.bytes.subarray(44).some(n => n !== 0), poster: poster.frames[0]?.dataUrl.startsWith('data:image/jpeg;') }
      } finally { source.release() }
    }, { scope, path })
    expect(result).toEqual({ issues: [], frames: [.24, .4, .56], url: expect.stringMatching(/^glx-media:\/\/stream\//),
      audible: true, poster: true })
    expect(chunks.size).toBeGreaterThan(0)
    expect(chunks.size).toBeLessThan(Math.ceil(ref.size / ref.chunkSize))
    expect(h.session.revision).toBe(edited.revision)
    await h.history('undo')
    await expect(operateGlx(h.host, null!, { type: 'media-chunk', ...scope, path, index: 0 })).rejects.toThrow('工程已更新')
  } finally { await browser.close() }
}, 30000)
