// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { strFromU8, unzipSync } from 'fflate'
import { createTestProjectFromLegacy } from '../helpers/glxWorkFixture'
import { createImageData, IMAGE_DEFINITION } from '../../src/components/image'
import * as references from '../../src/core/components/library/references'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { buildComponentWebPackage } from '../../src/renderer/export/componentPlatform/buildHtml'
import type { PublishedCourseV4 } from '../../src/shared/contracts/component-platform/published'
import type { ComponentAsset } from '../../src/shared/contracts/component-platform/project'
import type { ImageDerivativeDemand } from '../../src/shared/imageDerivative'
import * as resourceContent from '../../src/shared/resourceContent'

vi.mock('../../src/core/publish/componentPlatform/compileCoursePlayback', () => ({
  compileCoursePlayback: async (course: PublishedCourseV4) => ({
    course, title: course.title, staticViews: {}, webPrograms: {}, diagnostics: [], sourceStyles: {},
    html: '<img src="data:image/svg+xml,%3Csvg%2F%3E#left"><img src="data:image/svg+xml,%3Csvg%2F%3E#right">',
  }),
}))
vi.mock('../../src/renderer/export/loadCompiledPlayerBundle', () => ({ loadCompiledPlayerBundle: () => 'void 0' }))

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('scans each shared instance once and uses both ancestor scaling and state-only image references', async () => {
  const frame = { width: 200, height: 100, transform: [1, 0, 0, 1, 0, 0] }
  const project = createTestProjectFromLegacy({
    schemaVersion: 10, id: 'demand', title: 'States', revision: 0,
    definitions: { image: { ...IMAGE_DEFINITION, id: 'image' }, group: { id: 'group', role: 'content', implementation: { kind: 'builtin', key: 'guoling.group' } } },
    instances: {
      group: { id: 'group', definitionId: 'group', data: {}, childIds: ['picture'], frame },
      picture: { id: 'picture', definitionId: 'image', data: { ...createImageData('one'), originalAssetId: 'original' }, frame },
    },
    assets: Object.fromEntries(['one', 'two', 'original'].map(id => [id, { id, path: 'assets/' + id + '.png', mimeType: 'image/png', kind: 'image', width: 4000, height: 2000 }])),
    global: { underlay: [], overlay: [] },
    surfaces: [{ id: 'slide', title: 'Slide', kind: 'slide', childIds: ['group'], designSize: { width: 1280, height: 720 } }],
  })
  project.instances.slide.container!.presentation = { states: [
    { id: 'zoom', title: 'Zoom', overrides: { group: { frame: { ...frame, transform: [2, 0, 0, 2, 0, 0] } } } },
    { id: 'switch', title: 'Switch', overrides: { picture: { data: { ...createImageData('two'), originalAssetId: 'original' } } } },
  ] }
  const capture = references.createComponentReferenceCapture
  const scans: string[] = []
  vi.spyOn(references, 'createComponentReferenceCapture').mockImplementation((...args) => {
    const source = capture(...args)
    return { ...source, componentAssetIds(...input) { scans.push(input[0].id); return source.componentAssetIds(...input) } }
  })
  const encode = vi.fn(async (_asset: Readonly<ComponentAsset>, _bytes: Uint8Array, _demand?: ImageDerivativeDemand) => undefined)
  const result = await buildPublishedCourseV4({ project, assetBytes: { one: new Uint8Array([1]), two: new Uint8Array([2]) } }, { deliveryAsset: encode })
  expect(Object.keys(result.payload.assets).sort()).toEqual(['one', 'two'])
  expect(encode.mock.calls.find(([asset]) => asset.id === 'one')?.[2]).toMatchObject({ width: 800, height: 400 })
  expect(result.diagnostics).toEqual([])
  // Three base objects, plus a projected slide and one override in each state.
  expect(scans.sort()).toEqual(['group', 'group', 'picture', 'picture', 'slide', 'slide', 'slide'])
})

it('uses the same content digest for inline media identification and package writing', async () => {
  const dom = new JSDOM()
  vi.stubGlobal('document', dom.window.document)
  const index = resourceContent.createResourceContentIndex()
  const add = vi.spyOn(index, 'add')
  vi.spyOn(resourceContent, 'createResourceContentIndex').mockReturnValue(index)
  const result = await buildComponentWebPackage({
    documentId: 'svg', epoch: 'epoch', revision: 0, model: { kind: 'course-v10', project: createBlankCourseProjectV10(), resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'SVG' }, dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0,
  }, async () => { throw new Error('Unexpected compilation') }).finally(() => dom.window.close())
  const files = unzipSync(result.bytes)
  const paths = Object.keys(files).filter(path => path.startsWith('assets/'))
  expect(paths).toHaveLength(1)
  expect(strFromU8(files[paths[0]!]!)).toBe('<svg/>')
  expect(strFromU8(files['course-assets.js']!)).toContain(btoa('<svg/>'))
  expect(add).toHaveBeenCalledOnce()
})
