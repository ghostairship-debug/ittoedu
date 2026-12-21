// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxModel, createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { patchHtmlAuthoringRecords, UnresolvedHtmlAuthoringEdit } from '../../src/shared/html/htmlAuthoringRecords'
import type { ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'

const binding = (tag: string, index: number, id: string, baseline: string) => ({
  kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag, index, attributes: { id } }], baseline,
})
const title: ComponentAuthorRecord = {
  kind: 'text', binding: { ...binding('p', 0, 'title', '标题'), textIndex: 0 }, overrides: { text: '新标题' },
}
const image: ComponentAuthorRecord = {
  kind: 'image', binding: binding('img', 1, 'hero', 'old.svg'), overrides: { src: 'new.svg' },
}
const caption = '<p id="title">标题</p>'
const layout = 'style="width:240px;height:160px;object-fit:cover;object-position:61% 50%;filter:brightness(1.2);margin:7px"'
const picture = '<img id="hero" src="old.svg" srcset="old.svg 1x, other.svg 2x" alt="保留题注" ' + layout + '>'
const peer = '<img id="peer" src="old.svg">'
const svg = (color: string) => '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1" fill="' + color + '"/></svg>'

it.each([7, ['原业务', 2], { title: '严格业务' }].map(data => ({ data })))(
  'keeps unrelated JSON $data, image styles and original assets on an archive round trip', async ({ data }) => {
    const json = '<script id="business" type="application/json">' + JSON.stringify(data) + '</script>'
    const source = '<body>' + caption + picture + peer + json + '</body>'
    const edited = patchHtmlAuthoringRecords(source, { title, image })
    const model = createGlxModel({ title: '原件编辑', files: {
      'index.html': Buffer.from(edited), 'old.svg': Buffer.from(svg('red')), 'new.svg': Buffer.from(svg('blue')),
      'other.svg': Buffer.from(svg('teal')),
    } })
    const { files } = modelToProjectData(await readGlxModel(await createGlxBytes(model)))
    const html = files['index.html'] as string
    expect(html).toContain('<p id="title">新标题</p>')
    expect(html).toContain('src="new.svg"')
    expect(html).not.toContain('srcset=')
    expect(html).toContain(layout)
    expect(html).toContain('alt="保留题注"')
    expect(html).toContain(peer + json)
    expect(files['old.svg']).toBe(svg('red'))
    expect(files['new.svg']).toBe(svg('blue'))
    expect(files['other.svg']).toBe(svg('teal'))
    expect(replayScriptBytes(html)).toBe(0)
  })

it('keeps a previous move and color while applying just the new source text', () => {
  const moved = patchHtmlAuthoringRecords(caption, {
    title: { ...title, overrides: { geometry: { translateX: 20 }, style: { color: 'red' } } },
  })
  const updated = patchHtmlAuthoringRecords(moved, { title })
  expect(updated).toMatch(/translate:\s*20px 0px/)
  expect(updated).toMatch(/color:\s*red/)
  expect(updated).toBe(moved.replace('标题', '新标题'))
  expect(replayScriptBytes(updated)).toBe(0)
})

it('revalidates image and text targets when a URL, identity or HTML context changed', () => {
  for (const source of [caption + picture.replace('old.svg', 'manual.svg'), caption + picture.replace('hero', 'other')])
    expect(() => patchHtmlAuthoringRecords(source, { image })).toThrow(UnresolvedHtmlAuthoringEdit)
  const text = { ...title, binding: { ...title.binding, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }] } }
  const before = '<p>     标题</p>'
  expect(patchHtmlAuthoringRecords(before, { title: { ...text, binding: { ...text.binding, baseline: '     标题' } } }))
    .toBe('<p>新标题</p>')
  expect(() => patchHtmlAuthoringRecords('<script>标题</script>', { title: text })).toThrow(UnresolvedHtmlAuthoringEdit)
  expect(() => patchHtmlAuthoringRecords(caption.replace('title', 'other'), { title })).toThrow(UnresolvedHtmlAuthoringEdit)
})
