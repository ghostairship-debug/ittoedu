// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { unzipSync } from 'fflate'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { exportGlxReader } from '../../src/main/workbench/glx/GlxDelivery'
import { importGlxMedia } from '../../src/main/workbench/glx/GlxInsert'
import { lessonFont } from '../fixtures/projectFontDelivery'
import { wavFixture } from '../helpers/glxMediaResources'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('delivers a runnable HTML page and ZIP with the same local module, image, font and relative audio', async () => {
  const html = '<link rel="stylesheet" href="./styles/main.css"><img src="./icon.svg"><button>Start</button>'
    + '<script type="module" src="./js/start.ts"></script>'
  const f = await htmlGlxFixture(html)
  const current = await f.host.createGlx(createGlxModel({ title: 'Lesson', files: {
    'index.html': Buffer.from(html),
    'styles/main.css': Buffer.from('@font-face{font-family:Lesson;src:url(../lesson.woff2)}button{font:24px Lesson}'),
    'lesson.woff2': await lessonFont(),
    'icon.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30"/></svg>'),
    'js/start.ts': Buffer.from('import {value} from "./value.ts";const b=document.querySelector("button")!;b.onclick=()=>b.textContent=String(value);'),
    'js/value.ts': Buffer.from('export const value: number = 42'),
    'notes.txt': Buffer.from('private draft'),
  } }))
  const session = f.host.registry.get(current.documentId)
  const audio = f.file('讲解.wav')
  await fs.writeFile(audio, wavFixture())
  const edited = await importGlxMedia(session, audio, { pageId: 'start', epoch: current.epoch, baseRevision: current.revision })
  const standalone = path.join(f.root, 'reader.html')
  await expect(exportGlxReader(session, current, standalone, {})).rejects.toThrow(/已变化/)
  await expect(fs.access(standalone)).rejects.toMatchObject({ code: 'ENOENT' })
  const published = await exportGlxReader(session, edited, standalone, {})
  expect(published.mediaPaths).toHaveLength(1)
  expect(published.warnings).toEqual([expect.stringContaining('媒体文件夹')])
  const archive = path.join(f.root, 'reader.zip')
  const zipped = await exportGlxReader(session, edited, archive, {})
  expect(zipped.warnings).toEqual([])
  expect(zipped.mediaPaths).toEqual([])
  const entries = unzipSync(await fs.readFile(archive))
  const media = Object.keys(entries).find(name => name.endsWith('.wav'))!
  expect(media).toMatch(/^media-[\da-f-]+\/1\.wav$/)
  expect(Object.keys(entries).sort()).toEqual(['index.html', media])
  const extracted = path.join(f.root, 'moved', 'index.html')
  const movedAudio = path.join(f.root, 'moved', media)
  await fs.mkdir(path.dirname(movedAudio), { recursive: true })
  await fs.writeFile(extracted, entries['index.html'])
  await fs.writeFile(movedAudio, entries[media])
  await fs.unlink(audio)
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  await page.context().setOffline(true)
  page.setDefaultTimeout(5000)
  for (const filename of [standalone, extracted]) {
    const reader = await fs.readFile(filename, 'utf8')
    expect(reader).not.toMatch(/private draft|\.guoling|course-data|\.glx\b/)
    await page.goto(pathToFileURL(filename).href)
    const frame = page.frameLocator('iframe')
    expect(await frame.locator('img').evaluate(i => (i as HTMLImageElement).naturalWidth)).toBe(40)
    const button = frame.getByRole('button')
    await button.click()
    expect(await button.textContent()).toBe('42')
    expect(await button.evaluate(async b => (await b.ownerDocument.fonts.load('24px Lesson', '42')).map(x => x.status))).toEqual(['loaded'])
    const player = page.locator('audio')
    expect(await player.getAttribute('src')).toMatch(/^media-[\da-f-]+\/1\.wav$/)
    await expect.poll(() => player.evaluate(a => (a as HTMLAudioElement).duration)).toBeCloseTo(1)
  }
})
