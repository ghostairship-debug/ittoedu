// @vitest-environment node
import { expect, it } from 'vitest'
import { ReaderSources } from '../../src/core/delivery/html'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { fileResourceMime } from '../../src/shared/document/fileResourceMime'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'

function sources(path: string, bytes: Uint8Array) {
  return new ReaderSources(modelToProjectData(createGlxModel({ title: 'Font', files: {
    'index.html': Buffer.from('<p>Test</p>'), [path]: bytes,
  } })))
}

it.each(['woff2', 'woff', 'ttf', 'otf'])('keeps %s MIME consistent across HTML capture and GLX delivery', extension => {
  const path = 'Lesson.' + extension.toUpperCase()
  const bytes = Uint8Array.of(1, 2, 3)
  const html = '<style>@font-face{font-family:Example;src:url(' + path + ')}</style>'
  const closure = extractHtmlResources({ html, siblingFiles: new Map([[path, bytes]]) })
  const mime = 'font/' + extension
  expect(fileResourceMime(path)).toBe(mime)
  expect(closure.resources).toMatchObject([{ mediaType: mime, bytes }])
  expect(sources(path, bytes).asset(path)).toBe('data:' + mime + ';base64,AQID')
})

it('keeps unknown files and renamed ZIP containers out of a font data URL', () => {
  expect(fileResourceMime('font.other')).toBe('application/octet-stream')
  expect(() => sources('font.other', Uint8Array.of(1)).asset('font.other')).toThrow(/font\.other/)
  expect(() => sources('font.woff2', Uint8Array.of(80, 75, 3, 4)).asset('font.woff2')).toThrow(/压缩包/)
})
