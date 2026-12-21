// @vitest-environment node
import { promises as fs } from 'node:fs'
import { expect, it } from 'vitest'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { lessonFont } from '../fixtures/projectFontDelivery'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('captures the current standalone stylesheet and its relative font without a renderer registration', async () => {
  const html = '<link rel="stylesheet" href="styles/lesson.css"><p>Lesson</p>'
  const css = '@font-face{font-family:Lesson;src:url("../lesson.woff2")}p{font-family:Lesson}'
  const f = await htmlGlxFixture(html)
  await fs.mkdir(f.file('styles'))
  await fs.writeFile(f.file('styles/lesson.css'), 'p{color:red}')
  const bytes = await lessonFont()
  await fs.writeFile(f.file('lesson.woff2'), bytes)
  const { documentId, epoch, revision, binding } = await f.host.open(f.sourcePath)
  if (binding.kind !== 'file') throw new Error('Expected an HTML file')
  const sheet = await f.host.open(f.file('styles/lesson.css'))
  expect(await f.host.internalAPI.dispatch({
    documentId: sheet.documentId, epoch: sheet.epoch, actor: 'human', operationId: 'add-face', baseRevision: sheet.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: css } },
  })).toMatchObject({ status: 'applied' })
  const capture = () => f.host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision, bindingVersion: binding.bindingVersion })
  const captured = await capture()
  expect(captured.closure.resources.map(resource => resource.mediaType)).toContain('font/woff2')
  await fs.unlink(f.file('lesson.woff2'))
  for (const readerProfile of ['safe', 'uncompressed'] as const) {
    const exported = await preparePortableHtml(captured, [], { readerProfile })
    const result = new TextDecoder().decode(exported)
    expect(result).toContain('data:font/woff2;base64,' + bytes.toString('base64'))
    expect(result).not.toMatch(/cw-resource:|lesson\.woff2/)
  }
  await expect(preparePortableHtml(await capture())).rejects.toThrow(/lesson\.woff2/)
  expect(await fs.readFile(f.file('styles/lesson.css'), 'utf8')).toBe('p{color:red}')
  expect(await fs.readFile(f.sourcePath, 'utf8')).toBe(html)
})
