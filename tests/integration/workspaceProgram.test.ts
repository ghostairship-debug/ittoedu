// @vitest-environment node
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { WEB_DEFINITION, webDataSchema } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { ComponentInstance, JsonValue } from '../../src/shared/contracts/component-platform'

const bytes = (source: string) => new TextEncoder().encode(source)
const svg = (color: string) => bytes(`<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle cx="6" cy="6" r="6" fill="${color}"/></svg>`)
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

it('keeps an unplaced caption in the saved project without reapplying it from a portable entry', async () => {
  const project = createBlankCourseProjectV10()
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  const pending = { title: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'h1', index: 0 }],
    baseline: '上午' }, overrides: { text: '加场', style: { color: 'green' } } } } satisfies JsonValue
  const html = '<section><h1>下午</h1></section><h1>上午</h1>'
  const instance: ComponentInstance = { id: 'page', definitionId: WEB_DEFINITION.id, data: { html, css: '' } }
  project.instances.page = instance
  project.instances[project.rootIds[0]].childIds = [instance.id]
  const driver = new CourseV10Driver()
  const saved = driver.apply({ kind: 'course-v10', project, resources: { assets: {}, components: {} } },
    captureComponentOperation(project, [{ type: 'authoring.set', instanceId: instance.id, path: ['unplacedCaptions'],
      value: pending }]))
  const opened = driver.load(driver.serialize(saved))
  if (opened.kind !== 'course-v10') throw new Error('重开工程类型错误')
  const current = opened.project.instances.page
  expect(current.authoring?.unplacedCaptions).toEqual(pending)
  const entry = patchHtmlAuthoringRecords(html, current.authoring!.unplacedCaptions!)
  const rebuilt = await prepareWorkspaceProgram({ instance: current, html: entry, siblingFiles: new Map(), assetVersions: {} })
  expect(rebuilt.edits.some(edit => edit.type === 'authoring.set' && edit.path[0] === 'records')).toBe(false)
})

it('installs a captured program and refreshes same-name files on the same canvas instance through offline publication', async () => {
  const project = createBlankCourseProjectV10()
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  const instance = project.instances.card = {
    id: 'card', definitionId: WEB_DEFINITION.id, data: { html: '', css: 'h1{font-size:28px}' },
    frame: { width: 480, height: 320, transform: [1, 0, 0, 1, 33, 42] },
  } satisfies ComponentInstance
  project.instances[project.rootIds[0]].childIds = [instance.id]
  const html = '<!doctype html><link rel="stylesheet" href="theme.css"><h1>结果</h1><img src="marker.svg"><script type="module" src="app.js"></script>'
  const siblingFiles = new Map([['marker.svg', svg('red')], ['theme.css', bytes('h1{color:navy}')],
    ['app.js', bytes('import {n} from "./value.js";document.querySelector("h1").textContent = n;')], ['value.js', bytes('export const n = 42')]])
  const first = await prepareWorkspaceProgram({ html, siblingFiles, instance, assetVersions: {} })
  const driver = new CourseV10Driver()
  const model = driver.apply({ kind: 'course-v10', project, resources: { assets: {}, components: {} } },
    captureComponentOperation(project, first.edits))
  if (model.kind !== 'course-v10') throw new Error('工程类型错误')
  expect(model.project.instances.card.data).toEqual(first.data)
  const before = webDataSchema.parse(first.data)
  expect(before.html).toContain('color:navy')
  expect(before.modules?.['value.js']).toContain('42')
  const assetVersions = Object.fromEntries(Object.entries(model.resources.assets).map(([id, value]) => [id, sha(value)]))
  const update = () => prepareWorkspaceProgram({ html, siblingFiles, instance: model.project.instances.card, assetVersions })
  // A manual copy with identical pixels must not change the existing source identity.
  assetVersions['another-copy'] = sha(svg('red'))
  expect((await update()).edits).toEqual([])
  siblingFiles.set('marker.svg', svg('blue'))
  siblingFiles.set('app.js', bytes('document.querySelector("h1").textContent = "已更新";fetch("table.json")'))
  siblingFiles.set('table.json', bytes('{"count": 27}'))
  siblingFiles.delete('value.js')
  const refreshed = await update()
  const applied = driver.apply(model, captureComponentOperation(model.project, refreshed.edits))
  const restored = driver.load(driver.serialize(applied))
  if (restored.kind !== 'course-v10') throw new Error('重开工程类型错误')
  expect(restored.project.instances.card.frame).toEqual(instance.frame)
  expect(restored.project.instances.card.data).toEqual(refreshed.data)
  const after = webDataSchema.parse(refreshed.data)
  expect(after.css).toBe(instance.data.css)
  expect(Object.keys(after.modules!)).toEqual(['app.js'])
  expect(after.modules?.['app.js']).toContain('cw-resource:' + sha(siblingFiles.get('table.json')!))
  expect(after.html).toContain('cw-resource:' + sha(svg('blue')))
  const result = await buildPublishedCourseV4({ project: restored.project, assetBytes: restored.resources.assets },
    { compilation: new InMemoryComponentCompilation(createEsbuildComponentCompiler()) })
  expect(result.diagnostics).toEqual([])
  expect(Object.keys(result.payload.assets).sort()).toEqual(Object.values(after.resourceBindings!).sort())
  expect(Object.keys(result.payload.assets)).not.toContain(Object.values(before.resourceBindings!)[0])
})

it('rebases changed text and picture without losing local edits or displacing the separate workbook binding', async () => {
  const instance: ComponentInstance = {
    id: 'program', definitionId: 'guoling.html-program',
    data: { html: '<h1 id="name">甲</h1><img id="picture" src="cw-resource:old">', resourceBindings: { 'cw-resource:old': 'a' } },
    authoring: {
      workbookProgram: { assetId: 'book', sheet: '名单', range: 'A1', input: 'B1', read: [], values: '{}' },
      resourceBindings: { 'cw-resource:chosen': 'b' },
      records: {
        name: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'h1', index: 0, attributes: { id: 'name' } }], baseline: '甲' },
          overrides: { text: '本班', style: { color: 'green' }, geometry: { translateX: 8 } } },
        image: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'img', index: 1, attributes: { id: 'picture' } }], baseline: 'cw-resource:old' },
          overrides: { src: 'cw-resource:chosen', geometry: { width: 50 } } },
      },
    },
  }
  const siblingFiles = new Map([['marker.svg', svg('blue')]])
  const html = '<h1 id="name">乙</h1><img id="picture" src="marker.svg">'
  const prepare = (overwrite?: boolean) => prepareWorkspaceProgram({ html, siblingFiles, instance, overwrite,
    assetVersions: { a: sha(svg('red')), b: sha(svg('green')) } })
  const kept = await prepare()
  expect(kept.notices.join('')).toContain('2 处')
  expect(kept.edits.filter(edit => edit.type === 'authoring.set')).toEqual([{
    type: 'authoring.set', instanceId: 'program', path: ['records'], value: {
      name: { ...instance.authoring!.records!.name, binding: { ...instance.authoring!.records!.name.binding, baseline: '乙' } },
      image: { ...instance.authoring!.records!.image, binding: { ...instance.authoring!.records!.image.binding, baseline: 'cw-resource:' + sha(svg('blue')) } },
    },
  }])
  const adopted = await prepare(true)
  expect(adopted.edits.find(edit => edit.type === 'authoring.set')).toMatchObject({ value: {
    name: { overrides: { style: { color: 'green' }, geometry: { translateX: 8 } } },
    image: { overrides: { geometry: { width: 50 } } },
  } })
  const record = adopted.edits.find(edit => edit.type === 'authoring.set')!
  expect(record.value).not.toHaveProperty('name.overrides.text')
  expect(record.value).not.toHaveProperty('image.overrides.src')
  expect(instance.authoring!.records!.name.binding.baseline).toBe('甲')
  const sourced = patchHtmlAuthoringRecords('<h1 id="name">甲</h1>', {
    name: { ...instance.authoring!.records!.name, overrides: { text: '外部改字' } },
  })
  const external = await prepareWorkspaceProgram({ instance, html: sourced, siblingFiles: new Map(), assetVersions: {} })
  expect(external.edits.some(edit => edit.type === 'authoring.set')).toBe(false)
  expect(external.notices.join('')).toContain('手改')
  const wrapped = await prepareWorkspaceProgram({ instance, html: '<section><h1 id="name">丙</h1></section>', siblingFiles: new Map(), assetVersions: {} })
  expect(wrapped.edits.find(edit => edit.type === 'authoring.set')).toMatchObject({ value: { name: {
    binding: { baseline: '丙', path: [{ tag: 'section' }, { tag: 'h1' }] },
    overrides: { text: '本班', geometry: { translateX: 8 } },
  } } })
})
