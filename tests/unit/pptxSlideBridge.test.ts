import { afterEach, expect, it, vi } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { openEditor } from '@web-ppt/editor'
import { queryElementLink } from '@web-ppt/edit-core'
import { componentSurfaces } from '../../src/shared/contracts/component-platform/project'
import { interactionRules } from '../../src/shared/componentInteractionData'
import { textComponentDataSchema } from '../../src/components/text/data'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { buildComponentPptx } from '../../src/renderer/export/componentPlatform/pptx'
import { createCourseFromPptx, pptxCourseArchive } from '../../src/renderer/project/pptxCourseCreation'
import { parsePptxImport } from '../../src/renderer/project/pptxImport'
import { openPptxPackage } from '../../src/renderer/project/pptxPackage'
import * as assets from '../../src/renderer/project/assetManager'
import { pptxImportFixture } from '../fixtures/pptxImport'

afterEach(() => { vi.restoreAllMocks() })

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
  const imported = await createCourseFromPptx(zipSync(files), '变换')
  expect(imported.issues).toEqual([])
  const { project } = openCourseProjectV10Archive(pptxCourseArchive(imported))
  const [page] = componentSurfaces(project)
  expect(page.childIds).toHaveLength(1)
  const outer = project.instances[page.childIds[0]], inner = project.instances[outer.childIds![0]]
  expect(outer.name).toBe('组合4')
  expect(inner.childIds).toHaveLength(2)
  expect(inner.frame?.transform[1]).toBeCloseTo(Math.sin(Math.PI / 3))
  expect(inner.frame?.transform[3]).toBeCloseTo(-0.5)
  const saved = await buildComponentPptx(project)
  expect(saved.diagnostics.filter(d => d.severity === 'error')).toEqual([])
  const output = strFromU8(unzipSync(saved.bytes)['ppt/slides/slide1.xml'])
  expect(output).not.toMatch(/:(surface|project)-color/)
  expect(output.match(/<p:grpSp>/g)).toHaveLength(2)
  const second = await createCourseFromPptx(saved.bytes, '往返')
  expect(second.issues.filter(issue => issue.message.startsWith('已跳过'))).toEqual([])
  for (const original of [outer, inner]) {
    const current = Object.values(second.project.instances).find(node => node.name === original.name)!
    expect(current.childIds).toHaveLength(original.childIds!.length)
    current.frame!.transform.forEach((value, i) => expect(value).toBeCloseTo(original.frame!.transform[i], 4))
  }
})

it('maps slide jumps by part identity, follows selected output order, and preserves run-local web links and emoji', async () => {
  const imported = await createCourseFromPptx(zipSync(linkedSlides()), '链接')
  expect(imported.issues).toEqual([])
  const { project } = openCourseProjectV10Archive(pptxCourseArchive(imported))
  const [page, target] = componentSurfaces(project)
  const [text, shape, behavior] = page.childIds.map(id => project.instances[id])
  expect(textComponentDataSchema.parse(text.data).content.inlines).toMatchObject([
    { text: '知识 😀', link: { href: 'https://example.org/article?a=3&b=2', title: '详情' } }, { text: '普通文字' },
  ])
  expect(interactionRules(behavior)).toMatchObject([{ trigger: { type: 'node.click', nodeId: shape.id },
    actions: [{ action: { type: 'scene.go', sceneId: target.id } }] }])
  const result = await buildComponentPptx(project, { pageIds: [target.id, page.id] })
  expect(result.diagnostics.filter(d => d.severity === 'error' || d.code === 'behavior-omitted')).toEqual([])
  const deck = await openEditor(result.bytes)
  try {
    const doc = deck.editor.doc
    const [destination, source] = doc.slideOrder
    expect(doc.slides[source].children.some(id => {
      const link = queryElementLink(doc, [id]).value
      return link?.kind === 'slide' && link.slideId === destination
    })).toBe(true)
  } finally { deck.dispose() }
  const draft = await parsePptxImport(result.bytes)
  expect(draft.issues.filter(issue => issue.type === '超链接')).toEqual([])
  expect(Object.values(draft.textLinks ?? {}).flat()).toMatchObject([{ start: 0, end: 4, href: 'https://example.org/article?a=3&b=2' }])
  const limited = await buildComponentPptx(project, { pageIds: [page.id] })
  expect(limited.diagnostics.map(d => d.code)).toContain('page-link-omitted')
  const damaged = linkedSlides()
  delete damaged['ppt/slides/slide2.xml']
  const partial = await createCourseFromPptx(zipSync(damaged), '跳过坏页')
  expect(partial.issues.some(d => d.type === '超链接' && d.message.includes('目标页未导入'))).toBe(true)
})

it('shares decoded media between background and picture, and keeps image bytes on a background-only page', async () => {
  const files = unzipSync(pptxImportFixture({ image: true }))
  const spy = vi.spyOn(assets, 'readImageDimensions').mockResolvedValue({ width: 1, height: 1 })
  const page = 'ppt/slides/slide1.xml'
  files[page] = strToU8(strFromU8(files[page]).replace(/<p:bgPr>[\s\S]*?<\/p:bgPr>/,
    '<p:bgPr><a:blipFill><a:blip r:embed="image"/><a:stretch><a:fillRect/></a:stretch></a:blipFill></p:bgPr>'))
  const pkg = openPptxPackage(zipSync(files))
  expect(pkg.relationships(page)).toBe(pkg.relationships(page))
  const draft = await parsePptxImport(zipSync(files))
  expect(draft.issues).toEqual([])
  expect(draft.assets).toHaveLength(1)
  expect(spy).toHaveBeenCalledOnce()
  expect(draft.slides[0].backgroundAssetId).toBe(draft.assets[0].meta.id)
  files[page] = strToU8(strFromU8(files[page]).replace(/<p:pic>[\s\S]*?<\/p:pic>/, ''))
  const imported = await createCourseFromPptx(zipSync(files), '图片背景')
  const { project, resources } = openCourseProjectV10Archive(pptxCourseArchive(imported))
  const background = componentSurfaces(project)[0].background
  expect(background?.fit).toBe('fill')
  expect(resources.assets[background!.assetId!]).toEqual(files['ppt/media/image.png'])
  const { bytes } = await buildComponentPptx(project, {
    resolveAsset: id => 'data:image/png;base64,' + Buffer.from(resources.assets[id]).toString('base64'),
  })
  const roundtrip = await parsePptxImport(bytes)
  expect(roundtrip.slides[0].backgroundAssetId).toBeTruthy()
})

it('keeps backgrounds behind the master and reports speaker notes and hidden pages before conversion', async () => {
  const { pptxInheritanceFixture } = await import('../fixtures/pptxImport')
  const files = unzipSync(await pptxInheritanceFixture())
  const first = 'ppt/slides/slide1.xml', notes = 'ppt/notesSlides/notesSlide1.xml'
  files[first] = strToU8(strFromU8(files[first]).replace('<p:sld ', '<p:sld show="0" ')
    .replace('<p:spTree>', '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="EEEEEE"/></a:solidFill></p:bgPr></p:bg><p:spTree>'))
  files[notes] = strToU8('<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sp><p:ph type="body"/><p:t>备注</p:t></p:sp></p:notes>')
  const { project, issues } = await createCourseFromPptx(zipSync(files), '母版底色')
  const [page] = componentSurfaces(project)
  expect(page.background?.mode).toBe('inherit')
  expect(project.instances[project.global.underlay[0]]).toMatchObject({ name: '母版底色', visibility: { surfaceIds: [page.id] } })
  expect(issues.filter(i => i.type === '隐藏页' || i.type === '演讲者备注')).toMatchObject([
    { page: 1, type: '隐藏页' }, { page: 1, type: '演讲者备注' },
  ])
})
