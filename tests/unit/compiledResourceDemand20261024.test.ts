import { expect, it } from 'vitest'
import { compileHtml, ReaderSources } from '../../src/core/delivery/html'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { installHtmlFrameAuthoring } from '../../src/shared/html/htmlFrameAuthoring'

it('delivers used images without reading unused media or requesting a file-backed resource for an inline image', async () => {
  const html = '<img src="used.png"><p>image</p>'
  const project = modelToProjectData(createGlxModel({ title: '资源', files: {
    'index.html': Buffer.from(html), 'used.png': new Uint8Array([1, 2, 3]),
  } }))
  Object.defineProperty(project.files, 'unused.png', { enumerable: true, get() { throw new Error('Unused media read') } })
  const sources = new ReaderSources(project, () => { throw new Error('Unexpected external asset') })
  const source = await compileHtml(html, 'index.html', sources)
  const parsed = new DOMParser().parseFromString(source, 'text/html')
  expect(parsed.querySelector('img')!.src).toBe('data:image/png;base64,AQID')
  expect(parsed.querySelector('p')!.textContent).toBe('image')
})

it('HTML author aliases wait for packed bootstrap and read its decoded v2 payload without copying the JSON DOM', () => {
  const uri = 'data:image/png;base64,CQgH'
  const element = document.createElement('script'); element.id = 'course-data'; element.type = 'application/json'
  element.textContent = JSON.stringify({ format: 'compiled-course-v2', course: { assets: { image: { url: 'data:image/png;base64,' } } } })
  const pool = document.createElement('script'); pool.id = 'course-resource-pool'; pool.type = 'application/json'; pool.textContent = '{}'
  document.body.append(element, pool)
  const bridge = installHtmlFrameAuthoring(createDomAuthoring, document)
  try {
    expect(bridge.resourceReference(uri)).toBeUndefined()
    ;(element as typeof element & { __courseDecodedPayload: unknown }).__courseDecodedPayload = { format: 'compiled-course-v2', course: { assets: { image: { url: uri } } } }
    expect(bridge.resourceReference(uri)).toBe('cw-resource:image')
    expect(bridge.resolveResource('cw-resource:image')).toBe(uri)
    expect(element.textContent).not.toContain(uri)
  } finally { bridge.dispose(); element.remove(); pool.remove() }
})
