// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { openEditor } from '@web-ppt/editor'
import { parse } from '@web-ppt/core'
import { queryElementLink } from '@web-ppt/edit-core'
import { inspectPptxCourse } from '../../src/renderer/project/pptxCourseCreation'
import { openPptxPackage, xmlAll, xmlFirst } from '../../src/renderer/project/pptxPackage'
import { buildEmbeddedOfficeHtml } from '../../src/renderer/composition/officePreview'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { pptxImportFixture } from '../fixtures/pptxImport'
import { pptxGlx } from '../helpers/pptxGlx'

function linkedSlides() {
  const files = unzipSync(pptxImportFixture())
  const url = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
  const xml = strFromU8(files['ppt/slides/slide1.xml'])
  files['ppt/slides/slide2.xml'] = strToU8(xml.replace('知识 😀', '目标页'))
  files['ppt/presentation.xml'] = strToU8(strFromU8(files['ppt/presentation.xml']).replace('</p:sldIdLst>', '<p:sldId id="257" r:id="other"/></p:sldIdLst>'))
  files['ppt/_rels/presentation.xml.rels'] = strToU8(strFromU8(files['ppt/_rels/presentation.xml.rels'])
    .replace('</Relationships>', `<Relationship Id="other" Type="${url}slide" Target="slides/slide2.xml"/></Relationships>`))
  files['ppt/slides/_rels/slide1.xml.rels'] = strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="jump" Type="${url}slide" Target="slide2.xml"/>
      <Relationship Id="web" Type="${url}hyperlink" Target="https://example.org/article?a=3&amp;b=2" TargetMode="External"/>
    </Relationships>`)
  files['ppt/slides/slide1.xml'] = strToU8(xml
    .replace('name="基础图形"/>', 'name="基础图形"><a:hlinkClick r:id="jump" action="ppaction://hlinksldjump"/></p:cNvPr>')
    .replace('</a:rPr>', '<a:hlinkClick r:id="web" tooltip="详情"/></a:rPr>')
    .replace('</a:p>', '<a:r><a:rPr sz="3200"/><a:t>普通文字</a:t></a:r></a:p>'))
  return files
}

it('keeps editable nested groups and local transforms through PPTX → GLX → PPTX', async () => {
  const files = unzipSync(pptxImportFixture())
  const group = (id: number, angle: number, body: string) => `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="组合${id}"/></p:nvGrpSpPr><p:grpSpPr>
      <a:xfrm rot="${angle * 60000}" flipV="1"><a:off x="952500" y="952500"/><a:ext cx="9525000" cy="4762500"/>
      <a:chOff x="0" y="0"/><a:chExt cx="9525000" cy="4762500"/></a:xfrm></p:grpSpPr>${body}</p:grpSp>`
  files['ppt/slides/slide1.xml'] = strToU8(strFromU8(files['ppt/slides/slide1.xml'])
    .replace(/<p:sp>[\s\S]*<\/p:sp>/, items => group(4, 30, group(5, 60, items))))

  const original = await pptxGlx(zipSync(files), '变换')
  const editor = await openEditor(original)
  let saved: Uint8Array
  try { saved = await editor.editor.save() } finally { editor.dispose() }
  const reopened = await pptxGlx(saved, '往返')
  for (const bytes of [original, reopened]) {
    const deck = await parse(bytes, { edit: true })
    try {
      const outer = deck.slides[0].elements[0]
      if (outer.kind !== 'group') throw new Error('需要保留外层分组')
      expect(outer).toMatchObject({ name: '组合4', rot: 30, flipV: true })
      const inner = outer.children[0]
      if (inner.kind !== 'group') throw new Error('需要保留嵌套分组')
      expect(inner.children).toHaveLength(2)
      expect(inner).toMatchObject({ name: '组合5', rot: 60, flipV: true })
      expect(Math.sin(inner.rot * Math.PI / 180)).toBeCloseTo(Math.sin(Math.PI / 3))
      expect(-Math.cos(inner.rot * Math.PI / 180)).toBeCloseTo(-0.5)
    } finally { deck.dispose?.() }
  }
  expect(strFromU8(unzipSync(reopened)['ppt/slides/slide1.xml'])).not.toMatch(/:(surface|project)-color/)
})

it('maps slide jumps by part identity, follows selected output order, and preserves run-local web links and emoji', async () => {
  const original = await pptxGlx(zipSync(linkedSlides()), '链接')
  const first = await openEditor(original)
  let saved: Uint8Array
  try {
    const editor = first.editor
    editor.exec({ type: 'MoveSlide', id: editor.doc.slideOrder[1], at: { after: null } })
    saved = await editor.save()
  } finally { first.dispose() }
  const bytes = await pptxGlx(saved)
  const deck = await openEditor(bytes)
  try {
    const doc = deck.editor.doc
    const [destination, source] = doc.slideOrder
    expect(doc.slides[source].children.some(id => {
      const link = queryElementLink(doc, [id]).value
      return link?.kind === 'slide' && link.slideId === destination
    })).toBe(true)
  } finally { deck.dispose() }

  const presentation = await parse(bytes, { edit: true })
  try {
    const shape = presentation.slides[1].elements[0]
    if (!('text' in shape) || !shape.text) throw new Error('需要可编辑文字')
    expect(shape.text.paragraphs[0].runs).toMatchObject([{ text: '知识 😀', link: 'https://example.org/article?a=3&b=2' }, { text: '普通文字' }])
  } finally { presentation.dispose?.() }
  const snapshot = await projectEmbeddedOffice({ format: 'pptx', id: 'slides', bytes })
  const view = { format: 'pptx', assetId: 'slides', slidePart: 'ppt/slides/slide1.xml' } as const
  const full = await buildEmbeddedOfficeHtml(snapshot, { ...view, linkedDeck: true })
  expect(full).toContain('data-slide="1"')
  expect(full).toContain('glxSlide')
  expect(await buildEmbeddedOfficeHtml(snapshot, view)).not.toContain('data-slide=')
  const damaged = linkedSlides()
  delete damaged['ppt/slides/slide2.xml']
  const partial = await inspectPptxCourse(zipSync(damaged))
  expect(partial.issues.some(d => d.type === '超链接' && d.message.includes('目标页'))).toBe(true)
})

it('shares decoded media between background and picture, and keeps image bytes on a background-only page', async () => {
  const files = unzipSync(pptxImportFixture({ image: true }))
  const page = 'ppt/slides/slide1.xml'
  files[page] = strToU8(strFromU8(files[page]).replace(/<p:bgPr>[\s\S]*?<\/p:bgPr>/,
    '<p:bgPr><a:blipFill><a:blip r:embed="image"/><a:stretch><a:fillRect/></a:stretch></a:blipFill></p:bgPr>'))
  const pkg = openPptxPackage(zipSync(files))
  expect(pkg.relationships(page)).toBe(pkg.relationships(page))

  expect(xmlAll(pkg.xml(page), 'blip').map(el => el.getAttribute('r:embed'))).toEqual(['image', 'image'])
  expect(Object.keys(pkg.files).filter(p => p.startsWith('ppt/media/'))).toHaveLength(1)
  files[page] = strToU8(strFromU8(files[page]).replace(/<p:pic>[\s\S]*?<\/p:pic>/, ''))
  const reopened = openPptxPackage(await pptxGlx(zipSync(files)))
  expect(reopened.files['ppt/media/image.png']).toEqual(files['ppt/media/image.png'])
  expect(xmlFirst(reopened.xml(page), 'blip')?.getAttribute('r:embed')).toBe('image')
  expect(xmlFirst(reopened.xml(page), 'stretch')).toBeDefined()
})

it('keeps backgrounds behind the master and reports speaker notes and hidden pages before conversion', async () => {
  const { pptxInheritanceFixture } = await import('../fixtures/pptxImport')
  const files = unzipSync(await pptxInheritanceFixture())
  const first = 'ppt/slides/slide1.xml', notes = 'ppt/notesSlides/notesSlide1.xml'
  files[first] = strToU8(strFromU8(files[first]).replace('<p:sld ', '<p:sld show="0" ')
    .replace('<p:spTree>', '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="EEEEEE"/></a:solidFill></p:bgPr></p:bg><p:spTree>'))
  files[notes] = strToU8('<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sp><p:ph type="body"/><p:t>备注</p:t></p:sp></p:notes>')

  const bytes = await pptxGlx(zipSync(files))
  const { issues } = await inspectPptxCourse(bytes)
  const pkg = openPptxPackage(bytes)
  expect(xmlFirst(pkg.xml(first), 'srgbClr')?.getAttribute('val')).toBe('EEEEEE')
  expect(Object.keys(pkg.files).some(path => /^ppt\/slideMasters\/.*\.xml$/.test(path))).toBe(true)
  expect(issues.filter(i => i.type === '隐藏页' || i.type === '演讲者备注')).toMatchObject([
    { page: 1, type: '隐藏页' }, { page: 1, type: '演讲者备注' },
  ])
})
