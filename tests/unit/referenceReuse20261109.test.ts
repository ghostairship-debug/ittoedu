import { expect, it, vi } from 'vitest'
import { BUILTIN_DISCOVERY_ENTRIES, createCatalogDiscoveryEntry, searchDiscoveryEntries } from '../../src/shared/componentDiscovery'
import type { AvailableComponentCatalogPackage, ComponentCatalogSnapshot } from '../../src/shared/componentCatalog'
import type { ComponentLibraryEntry } from '../../src/shared/contracts/component-platform/library'
import { HostToolCoordinator, type HostToolServices } from '../../src/core/tools/HostToolServices'
import type { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { searchComponentLibrary } from '../../src/main/workbench/assetSources/componentLibrarySearch'

const pkg = (overrides: Partial<AvailableComponentCatalogPackage> = {}): AvailableComponentCatalogPackage => ({
  packageId: 'test.city.story', version: '1.0.0', name: '旧站测试模板', description: '老建筑空间中的叙事、场景与图片',
  subject: ['城市'], schoolStage: [], tags: ['叙事', '空间'], category: '模板', packagePath: 'test.h5component', thumbnailPath: '', sha256: 'a'.repeat(64),
  componentSchemaVersion: 2, runtimeApiVersion: 5, renderMode: 'dom', supportedScopes: ['scene'], quality: 'experimental',
  maintainer: 'fixture', verifiedCases: [], sourceId: 'local:test', sourceLabel: 'test', sourceTrust: 'trusted',
  library: { kind: 'structure', inputs: [], counts: { objects: 20, definitions: 4, assets: 0, sourceFiles: 0 } }, ...overrides,
})
const data = (value: Awaited<ReturnType<HostToolCoordinator['assetSearch']>>): any => { if (value.kind !== 'read') throw new Error(JSON.stringify(value)); return value.data }
async function host(services: HostToolServices = {}) {
  const coordinator = new HostToolCoordinator(services, {} as DocumentRegistry, { projectDiscovery: async () => [], active() {}, ownsDocument: () => true,
    resolveImage: async () => { throw new Error('unused') }, provideImage: async () => { throw new Error('unused') }, readImage: async () => { throw new Error('unused') } })
  await coordinator.beginRun({ runId: 'run', actor: 'agent', documents: [], fileAccess: { workspaceRoot: 'D:/test', permission: 'read-only' } })
  return coordinator
}

it('finds direct general mechanisms in natural sentences without treating every media description as an image match', async () => {
  const h = await host()
  for (const [query, id] of [['把图片放在左边，右边写解释', 'layout_group'], ['让观众每点击一次看到下一层信息', 'reveal'],
    ['左边是图片，右边是解释文字，能分别编辑', 'layout_group'], ['把图片放在左侧，说明文字放在右侧，两部分保持在同一行并能分别修改。', 'layout_group'],
    ['每次点击展示下一条提示', 'reveal'], ['滑杆 联动', 'variable'],
    ['请用趋势图显示每个月的销售数据', 'chart:line'], ['用趋势图显示数据', 'chart:line'], ['我想用饼图显示不同类别的数据占比', 'chart:pie']]) {
    const result = data(await h.assetSearch('run', { query }))
    expect(result.entries.map((entry: any) => entry.id), query).toEqual([id])
    expect(result.entries[0].aliases).toBeUndefined()
  }
  expect(searchDiscoveryEntries(BUILTIN_DISCOVERY_ENTRIES, '图片').map(entry => entry.id)).not.toContain('video')
  const narrow = createCatalogDiscoveryEntry(pkg({ name: '同轴读数器', category: '互动', subject: ['通用'],
    description: '两组数据的通用渲染与差值', tags: ['差值'], library: { kind: 'objects', inputs: [], counts: { objects: 1, definitions: 1, assets: 0, sourceFiles: 0 } } }))
  expect(searchDiscoveryEntries([narrow], '通用', 3, { precise: true })).toEqual([])
})

it('returns no template for an explicit original composition, with no second candidates stream escaping the filter', async () => {
  const template = createCatalogDiscoveryEntry(pkg({ thumbnailDataUrl: 'data:image/png;base64,' + 'A'.repeat(50000) }))
  const h = await host({ assetLibrary: { search: async () => ({ entries: [template], candidates: [{ packageId: template.id, version: '1.0.0', sourceId: 'local:test', removable: true, description: 'Long'.repeat(1000) }] }),
    read: async () => ({ status: 'rejected', reason: 'unused' }), save: async () => ({}), import: async () => ({}), delete: async () => ({}) } })
  for (const query of ['老建筑空间叙事，自由构图，不要模板', '空间', '城市', '叙事', '老建筑空间叙事，不想用模板', '老建筑空间叙事，请勿使用模板']) {
    const noTemplate = data(await h.assetSearch('run', { query }))
    expect(noTemplate.entries.some((entry: any) => entry.id === template.id), query).toBe(false)
    expect(noTemplate.candidates, query).toEqual([])
  }
  const exact = data(await h.assetSearch('run', { query: template.title }))
  expect(exact.entries[0]).toMatchObject({ id: template.id, evidence: { quality: 'experimental', verifiedCases: [] }, library: { inputs: [] } })
  expect(exact.entries[0].preview).toBeUndefined()
  expect(exact.candidates).toEqual([{ packageId: template.id, version: '1.0.0', sourceId: 'local:test', removable: true }])
})

it('makes an absent capability a cheap empty result rather than asking for repeated searches', async () => {
  const h = await host()
  const result = data(await h.assetSearch('run', { query: '多人实时视频会议' }))
  expect(result.entries).toEqual([])
  expect(result.candidates).toEqual([])
  expect(result.hint).toContain('原创')
  const original = data(await h.assetSearch('run', { query: '制作黑底金色的不规则放射状城市海报，只需独立文字和形状，不要整页模板或互动' }))
  expect(original.entries.every((entry: any) => ['text', 'shape'].includes(entry.id))).toBe(true)
})

it('keeps full example values available on demand without paying for them before adoption', async () => {
  const value = { html: '<div>long real content</div>'.repeat(5000), chart: { values: [1, 3, 5] } }
  const entry: ComponentLibraryEntry = { schemaVersion: 2, id: 'test.example', title: '可改机制', definitions: {},
    example: { rootIds: ['a'], instances: { a: { id: 'a', name: '读数器', definitionId: 'program', data: value } } }, assets: {}, resources: { assets: {}, components: {} } }
  const read = vi.fn(async () => ({ status: 'ready' as const, packageId: entry.id, name: entry.title, version: '1.0.0', entry }))
  const h = await host({ assetLibrary: { read, search: async () => ({}), save: async () => ({}), import: async () => ({}), delete: async () => ({}) } })
  const summary = data(await h.assetSearch('run', { packageId: entry.id }))
  const full = data(await h.assetSearch('run', { packageId: entry.id, detail: 'full' }))
  expect(summary).toMatchObject({ rootIds: ['a'], inputs: [], objects: [{ id: 'a', title: '读数器', definitionId: 'program' }] })
  expect(summary.objects[0].data).toBeUndefined()
  expect(full.objects[0].data).toEqual(value)
  expect(JSON.stringify(summary).length).toBeLessThan(JSON.stringify(full).length / 50)
  expect(entry.example.instances.a.data).toEqual(value)
})

it('keeps an available trusted version discoverable when an unconfirmed source has a newer version', () => {
  const trusted = pkg({ version: '1.2.0' }), unconfirmed = pkg({ version: '2.0.0', sourceId: 'external:test', sourceTrust: 'prompt' })
  const snapshot: ComponentCatalogSnapshot = { sources: [], packages: [unconfirmed, trusted], issues: [] }
  expect(searchComponentLibrary(snapshot, '旧站测试模板', 5).candidates[0]).toMatchObject({ version: '1.2.0', trust: 'trusted' })
})
