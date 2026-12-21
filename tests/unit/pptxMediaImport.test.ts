// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { inspectPptxCourse } from '../../src/renderer/project/pptxCourseCreation'
import { openPptxPackage, xmlAll, xmlFirst, pptxRelationshipId } from '../../src/renderer/project/pptxPackage'
import { pptxGlx } from '../helpers/pptxGlx'
import { readMediaMetadata } from '@/renderer/project/mediaMetadata'
import { pptxMediaFixture } from '../fixtures/pptxMedia'
import { pptxImportFixture } from '../fixtures/pptxImport'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

vi.mock('@/renderer/project/mediaMetadata', async importOriginal => ({
  ...await importOriginal<typeof import('@/renderer/project/mediaMetadata')>(),
  readMediaMetadata: vi.fn(),
}))
beforeEach(() => { vi.mocked(readMediaMetadata).mockReset().mockResolvedValue({ duration: 2, width: 640, height: 360 }) })


const path = 'ppt/slides/slide1.xml'

it.each(['audio', 'video'] as const)('retains %s bytes and original play targets, decoding repeated parts just once', async kind => {
  const bytes = await pptxGlx(pptxMediaFixture({ kind, duplicate: true }))
  const { issues } = await inspectPptxCourse(bytes)
  expect(issues).toEqual([])
  expect(readMediaMetadata).toHaveBeenCalledTimes(1)
  const pkg = openPptxPackage(bytes)
  const links = xmlAll(pkg.xml(path), kind + 'File').map(node => pptxRelationshipId(node, 'link'))
  expect(links).toEqual(['video', 'video'])
  const rel = pkg.relationships(path).find(r => r.id === 'video')!
  expect(rel.type).toContain('/' + kind)
  expect(pkg.files[rel.target]).toEqual(new Uint8Array([1, 2, 3]))
  expect(Object.keys(pkg.files).filter(name => name.startsWith('ppt/media/'))).toEqual([rel.target])
})

it.each([{ external: true }, { missing: true }, { extension: 'avi' }])('reports unsupported media with page and object while retaining other editable content: %j', async options => {
  const bytes = await pptxGlx(pptxMediaFixture(options))
  const { issues } = await inspectPptxCourse(bytes)
  expect(xmlAll(openPptxPackage(bytes).xml(path), 'sp')).toHaveLength(2)
  expect(issues.some(issue => issue.page === 1 && issue.message.includes('内嵌视频 50'))).toBe(true)
  expect(readMediaMetadata).not.toHaveBeenCalled()
})

it('reports undecodable embedded video while preserving the source for repair', async () => {
  vi.mocked(readMediaMetadata).mockRejectedValue(new Error('decode failed'))
  const bytes = await pptxGlx(pptxMediaFixture())
  expect((await inspectPptxCourse(bytes)).issues).toMatchObject([{ page: 1, type: '媒体编码' }])
  expect(unzipSync(bytes)['ppt/media/video.mp4']).toEqual(new Uint8Array([1, 2, 3]))
})

function visibilityFixture(value: 'visible' | 'hidden', complex = false) {
  const files = unzipSync(pptxImportFixture())
  const timing = `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite"><p:childTnLst><p:set><p:cBhvr><p:cTn id="2" dur="1" fill="hold"><p:stCondLst><p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cond></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="3"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="${value}"/></p:to></p:set>${complex ? '<p:animMotion/>' : ''}</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`
  files['ppt/slides/slide1.xml'] = strToU8(strFromU8(files['ppt/slides/slide1.xml']!).replace('</p:sld>', `${timing}</p:sld>`))
  return zipSync(files)
}


it.each(['visible', 'hidden'] as const)('preserves independent object-click %s in the native timing tree', async value => {
  const slide = openPptxPackage(await pptxGlx(visibilityFixture(value))).xml(path)
  expect(xmlAll(slide, 'spTgt').map(target => target.getAttribute('spid'))).toEqual(['2', '3'])
  expect(xmlFirst(slide, 'cond')?.getAttribute('evt')).toBe('onClick')
  expect(xmlFirst(slide, 'strVal')?.getAttribute('val')).toBe(value)
})

it('retains all shapes and the whole timing tree when another effect is unsupported', async () => {
  const slide = openPptxPackage(await pptxGlx(visibilityFixture('visible', true))).xml(path)
  expect(xmlAll(slide, 'sp')).toHaveLength(2)
  expect(xmlFirst(slide, 'animMotion')).toBeDefined()
  expect(xmlFirst(slide, 'set')).toBeDefined()
})
