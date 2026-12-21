// @vitest-environment node
import { expect, it } from 'vitest'
import { compileHtml, ReaderSources } from '../../src/core/delivery/html'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { decorateHtmlFrameAuthoring, neededHtmlFrameSources, type HtmlFrameSources } from '../../src/shared/html/htmlFrameAuthoring'
import { scanHtmlSource } from '../../src/shared/html/htmlSourceScanner'

const entry = '<iframe src="nested/page.html"></iframe>'
const child = '<img src="icons/picture.svg" alt="示例">'
const path = 'nested/icons/picture.svg'
const svg = (width: number) => '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="10"></svg>'
const uri = (width: number) => 'data:image/svg+xml;base64,' + Buffer.from(svg(width)).toString('base64')

function attr(html: string, tag: string, key: string) {
  const value = scanHtmlSource(html).tokens.find(t => t.kind === 'start-tag' && t.name === tag)
    ?.attributes?.find(a => a.name === key)?.decodedValue
  if (!value) throw new Error('Missing ' + tag + '[' + key + ']')
  return value
}

function unused(files: object, suffix: string) {
  for (let index = 0; index < 100; index++) {
    Object.defineProperty(files, 'unrelated/' + index + suffix, {
      enumerable: true, get() { throw new Error('Unused resource was materialized') },
    })
  }
}

it('indexes a project without reading unused media and follows the referenced child resource on every delivery', async () => {
  const project = modelToProjectData(createGlxModel({ title: '子页资源', files: {
    'index.html': Buffer.from(entry), 'nested/page.html': Buffer.from(child), [path]: Buffer.from(svg(20)),
  } }))
  unused(project.files, '.png')
  for (const width of [20, 40, 20]) {
    project.files[path] = Buffer.from(svg(width))
    const sources = new ReaderSources(project)
    expect(sources.path('nested/page.html', 'icons/picture.svg')).toBe(path)
    const delivered = await compileHtml(sources.text('index.html'), 'index.html', sources)
    const inner = attr(delivered, 'iframe', 'srcdoc')
    expect(attr(inner, 'img', 'src')).toBe(uri(width))
    expect(attr(inner, 'img', 'alt')).toBe('示例')
    expect(sources.text('index.html')).toBe(entry)
    expect(sources.text('nested/page.html')).toBe(child)
  }
})

it('resolves only selected ancestors and their used URLs, including removal and restoration of resource bindings', () => {
  const resources: Record<string, string> = { [path]: uri(20) }
  unused(resources, '.png')
  const frames: HtmlFrameSources = { 'nested/page.html': { html: child, base: 'nested/page.html', resources } }
  unused(frames, '.html')
  const scope = { 'html:sources': JSON.stringify(['nested/page.html']) }
  const sources = neededHtmlFrameSources(scope, frames)
  expect(Object.keys(sources)).toEqual(['nested/page.html'])
  expect(neededHtmlFrameSources({}, frames)).toEqual({})
  const preview = () => attr(decorateHtmlFrameAuthoring(entry, 'window.editing = true', { sources }), 'iframe', 'srcdoc')
  expect(attr(preview(), 'img', 'src')).toBe(uri(20))
  delete resources[path]
  expect(attr(preview(), 'img', 'src')).toBe('icons/picture.svg')
  resources[path] = uri(40)
  expect(attr(preview(), 'img', 'src')).toBe(uri(40))
  expect(sources['nested/page.html']!.html).toBe(child)
})
