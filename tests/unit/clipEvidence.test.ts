// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { path as ffmpeg } from '@seankit/ffmpeg'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import type { clipEvidence } from '../../src/renderer/workbench/studio/clipEvidence'

it('按原片选段取得画面、封面和真实音轨，无音轨时只返回画面并可取消', async () => {
  const source = 'tests/fixtures/r18CommonTasks/materials/motion.webm'
  const movie = execFileSync(ffmpeg!, ['-loglevel', 'error', '-i', source,
    '-f', 'lavfi', '-i', 'sine=frequency=350:duration=1', '-c:v', 'copy', '-c:a', 'libopus', '-f', 'webm', 'pipe:1'])
  const bundle = await build({ entryPoints: ['src/renderer/workbench/studio/clipEvidence.ts'],
    bundle: true, write: false, format: 'iife', globalName: 'Clip' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }))
    await page.goto('http://localhost/')
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    const result = await page.evaluate(async ([media, silent]) => {
      const capture = (window as unknown as { Clip: { clipEvidence: typeof clipEvidence } }).Clip.clipEvidence
      const input = { source: Uint8Array.from(media), mimeType: 'video/webm', start: .2, end: .6 }
      const clip = await capture({ ...input, audio: true })
      const partial = await capture({ ...input, audio: true, frames: 'none', end: 2 })
      const cover = await capture({ ...input, frames: 'current', currentTime: .41 })
      const absent = await capture({ ...input, source: new Blob([Uint8Array.from(silent)], { type: input.mimeType }), audio: true })
      const abort = new AbortController()
      const pending = capture({ ...input, signal: abort.signal })
      abort.abort()
      const cancelled = await pending.then(() => false, error => error.name === 'AbortError')
      const wav = clip.audio?.bytes
      return { times: clip.frames.map(f => +f.time.toFixed(3)), jpeg: clip.frames.every(f => f.dataUrl.startsWith('data:image/jpeg;base64,')),
        errors: clip.issues, rate: wav && new DataView(wav.buffer).getUint32(24, true),
        length: wav?.length, audible: wav?.subarray(44).some(v => v !== 0), complete: [clip.audio?.complete, partial.audio?.complete],
        cover: cover.frames.map(f => f.time), absent: [absent.frames.length, !!absent.audio, absent.issues.length], cancelled }
    }, [Array.from(movie), Array.from(readFileSync(source))])
    expect(result).toEqual({ times: [.24, .4, .56], jpeg: true, errors: [], rate: 16000,
      length: 44 + 6400 * 2, audible: true, complete: [true, false], cover: [.41], absent: [3, false, 1], cancelled: true })
  } finally { await browser.close() }
}, 20000)
