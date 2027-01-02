// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { expect, it, onTestFinished } from 'vitest'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { captureHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { playbackShell } from '../../src/main/workbench/video/playbackShell'
import { checkInteraction } from '../../src/main/workbench/delivery/GlxReaderCheck'
import { wavFixture } from '../helpers/glxMediaResources'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('loads a sealed external module with a base and one copy of each repeated asset before film and playback ready', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'portable-media-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const filename = 'index.html'
  const a = Buffer.from(wavFixture()), b = Buffer.from(a)
  b.writeInt16LE(200, 44)
  const image = await sharp({ create: { width: 3, height: 4, channels: 3, background: 'red' } }).png().toBuffer()
  const single = await sharp(image).flop().resize(5, 5).png().toBuffer()
  const text = '<!doctype html><head><base href="./scene/"><style>body{background-image:url(pic.png)}</style></head><body>'
    + '<audio data-at="0" src="a.wav"></audio><audio data-at="0" src="b.wav"></audio>'.repeat(3)
    + '<img src="pic.png">'.repeat(3) + '<img src="single.png">'
    + '<script>document.body.dataset.immediate=[...document.querySelectorAll("audio,img")].every(e=>e.src.startsWith("data:"))</script>'
    + '<script type="module" src="./app.js"></script></body>'
  const code = 'import {film} from "guoling/film";import {voice} from "guoling/voice";import {REVISION} from "three";'
    + 'import {version} from "acorn";film(3,t=>{document.title=typeof voice+":"+REVISION+":"+version;'
    + 'document.body.dataset.first??=String([...document.querySelectorAll("audio,img")].every(e=>e.src.startsWith("data:")))})'
  const siblingFiles = new Map([['scene/app.js', Buffer.from(code)], ['scene/a.wav', a], ['scene/b.wav', b],
    ['scene/pic.png', image], ['scene/single.png', single]])
  const bytes = await preparePortableHtml({ filename, text, bytes: Buffer.from(text), siblingFiles })
  const html = new TextDecoder().decode(bytes)
  for (const asset of [a, b, image, single]) expect(html.split(asset.toString('base64'))).toHaveLength(2)
  expect(html).toContain('src="data:image/png;base64,' + single.toString('base64'))
  expect(html).not.toContain('cw-resource:')
  const browser = await launchTestChromium({ args: ['--autoplay-policy=no-user-gesture-required'] })
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  const open = async (source: string) => {
    const file = join(dir, filename)
    await writeFile(file, source)
    await page.goto(pathToFileURL(file).href)
    expect(await page.evaluate(checkInteraction)).toBe(true)
    expect(errors).toEqual([])
  }
  await open(html)
  await page.waitForFunction(() => document.body.dataset.first === 'true', undefined, { timeout: 3000 })
  expect(await page.title()).toMatch(/^function:\d+:\d+\./)
  expect(await page.locator('body').getAttribute('data-immediate')).toBe('true')
  expect(await page.evaluate(() => [...document.images].map(img => img.naturalWidth))).toEqual([3, 3, 3, 5])
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundImage)).toContain(image.toString('base64'))
  const played = await page.evaluate(async () => {
    const clips = [...document.querySelectorAll('audio')]
    await Promise.all(clips.map(clip => clip.play()))
    return clips.map(clip => [clip.src.split(',')[1], clip.duration, clip.paused])
  })
  expect(played).toEqual(Array.from({ length: 6 }, (_, i) => [(i % 2 ? b : a).toString('base64'), 1, false]))
  await open(playbackShell({ title: '片段', width: 640, height: 360, duration: 3, fps: 24, source: html, stage: '({})' }))
  expect(await page.evaluate(async () => {
    await Reflect.get(window, Symbol.for('guoling.playback.ready'))
    return document.querySelector('iframe')?.contentDocument?.body.dataset.first
  })).toBe('true')
}, 30000)

it('deduplicates repeated data URLs without local references and rejects unresolved bare imports', async () => {
  const data = Buffer.from(wavFixture()).toString('base64')
  const text = ('<audio src="data:audio/wav;base64,' + data + '"></audio>').repeat(3)
  const closure = await captureHtmlClosure({ html: text })
  const bytes = await preparePortableHtml({ filename: 'a.html', text, closure })
  expect(new TextDecoder().decode(bytes).split(data)).toHaveLength(2)
  const missing = '<script type="module">import "missing-library-test"</script>'
  await expect(preparePortableHtml({ filename: 'page.html', text: missing, bytes: Buffer.from(missing),
    siblingFiles: new Map() })).rejects.toThrow('missing-library-test')
})

it('keeps captured media when an external module adds a map to a reader without its original file table', async () => {
  const text = '<script type="module" src="app.js"></script>' + '<audio src="one.wav"></audio>'.repeat(2)
  const siblingFiles = new Map([['app.js', Buffer.from('import "guoling/film"')], ['one.wav', wavFixture()]])
  const closure = extractHtmlResources({ html: text, siblingFiles, portableData: true })
  const bytes = await preparePortableHtml({ filename: 'index.html', text, closure })
  const html = new TextDecoder().decode(bytes)
  expect(html).toContain('"guoling/film":"data:text/javascript;base64,')
  expect(html.split(Buffer.from(wavFixture()).toString('base64'))).toHaveLength(2)
})
