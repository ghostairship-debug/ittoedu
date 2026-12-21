// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { compileHtml, ReaderSources } from '../../src/core/delivery/html'
import { createGlxModel, createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'

const svg = (color: string) => '<svg xmlns="http://www.w3.org/2000/svg"><circle fill="' + color + '" r="5"/></svg>'
const uri = (data: string) => 'data:image/svg+xml;base64,' + Buffer.from(data).toString('base64')

it('retains independently replaceable paths for equal resources through a GLX archive and later versions', async () => {
  const original = svg('red'), replacement = svg('blue')
  const html = '<img src="first.svg"><img src="second.svg"><img src="second.svg#symbol">'
  const model = createGlxModel({ title: '图片版本', files: {
    'index.html': Buffer.from(html), 'first.svg': Buffer.from(original), 'second.svg': Buffer.from(original),
  } })
  const project = modelToProjectData(await readGlxModel(await createGlxBytes(model)))
  const output = () => compileHtml(html, 'index.html', new ReaderSources(project))
  const urls = (source: string) => {
    const { window } = new JSDOM(source)
    try { return Array.from(window.document.images, image => image.getAttribute('src')) }
    finally { window.close() }
  }
  const first = await output()
  project.files['second.svg'] = replacement
  const second = await output()
  expect(urls(second)).toEqual([uri(original), uri(replacement), uri(replacement) + '#symbol'])
  expect(urls(first)).toEqual([uri(original), uri(original), uri(original) + '#symbol'])
  project.files['second.svg'] = original
  expect(urls(await output())).toEqual(urls(first))
  expect(project.files['index.html']).toBe(html)
})

it('loads only addressed assets, preserving external URLs, existing Blob handles and authored scripts', async () => {
  const external = 'https://example.test/image.webp', handle = 'blob:existing'
  const script = '<script type="application/json">{"example":"unused-8.svg"}</script>'
  const html = '<img src="' + external + '"><img src="' + handle + '">' +
    '<img srcset="used.svg 1x, ' + external + ' 2x"><i style="background:url(used.svg)"></i>' + script
  const project = modelToProjectData(createGlxModel({ title: '局部资源', files: {
    'index.html': Buffer.from(html), 'used.svg': Buffer.from(svg('blue')),
  } }))
  for (let index = 0; index < 100; index++) Object.defineProperty(project.files, 'unused-' + index + '.svg', {
    enumerable: true, get() { throw new Error('Unreferenced asset read') },
  })
  const sources = new ReaderSources(project)
  const result = await compileHtml(html, 'index.html', sources)
  expect(result).toContain('<img src="' + external + '"><img src="' + handle + '">')
  expect(result).toContain('srcset="' + uri(svg('blue')) + ' 1x, ' + external + ' 2x"')
  expect(result).toContain('background:url(&quot;' + uri(svg('blue')) + '&quot;)')
  expect(result).toContain(script)
  expect([...sources.externalHosts]).toEqual(['example.test'])
})
