// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { expect, it } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { inspectProjectFont } from '../../src/shared/fonts/projectFontFile'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'
import { lessonFont } from '../fixtures/projectFontDelivery'

it('undoes and redoes the whole page import, then reopens the font without the external files', async () => {
  const html = '<link rel="stylesheet" href="theme/layout.css"><p>Lesson</p>'
  const css = '@font-face{font-family:Lesson;src:url("../lesson.woff2")}p{font-family:Lesson}'
  const f = await htmlGlxFixture(html)
  await fs.mkdir(f.file('theme'))
  await fs.writeFile(f.file('theme/layout.css'), css)
  const bytes = await lessonFont()
  await fs.writeFile(f.file('lesson.woff2'), bytes)
  const initial = await f.desktop()
  const session = f.host.registry.get(initial.documentId)
  const entry = modelToProjectData(initial.model).manifest.entry
  const base = entry.slice(0, -'entry.html'.length)
  const history = (type: 'undo' | 'redo') => session.execute({
    documentId: initial.documentId, epoch: initial.epoch, baseRevision: session.read().revision,
    operationId: randomUUID(), actor: 'human', mutation: { type },
  })
  expect(initial.undoDepth).toBe(1)
  expect(await history('undo')).toMatchObject({ status: 'applied' })
  const undone = modelToProjectData(session.read().model)
  expect(undone.files[base + 'lesson.woff2']).toBeUndefined()
  expect(undone.files[base + 'theme/layout.css']).toBeUndefined()
  await fs.unlink(f.file('lesson.woff2'))
  await fs.unlink(f.file('theme/layout.css'))
  expect(await history('redo')).toMatchObject({ status: 'applied' })
  const project = await f.reopen(initial.documentId)
  expect(project.files[entry]).toBe(html)
  expect(project.files[base + 'theme/layout.css']).toBe(css)
  const reopened = project.files[base + 'lesson.woff2']
  expect(reopened).toBeInstanceOf(Uint8Array)
  expect(inspectProjectFont(reopened as Uint8Array)).toEqual({ mimeType: 'font/woff2', extension: 'woff2' })
  expect(Buffer.from(reopened!)).toEqual(bytes)
  const page = await f.offline(project)
  expect(await page.evaluate(async () => (await document.fonts.load('18px Lesson', 'Lesson')).map(x => x.status))).toEqual(['loaded'])
})

it('identifies invalid and truncated font containers from their contents', async () => {
  const font = await lessonFont()
  expect(() => inspectProjectFont(new Uint8Array(32))).toThrow('仅支持')
  expect(() => inspectProjectFont(font.subarray(0, 80))).toThrow('文件长度')
})
