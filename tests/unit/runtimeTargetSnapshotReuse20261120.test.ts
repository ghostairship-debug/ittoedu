import { expect, it, vi } from 'vitest'
import { ComponentRuntimeWorld } from '../../src/player/components/ComponentRuntimeWorld'
import { createTestProjectFromLegacy } from '../helpers/glxWorkFixture'
import type { ComponentInstance, ComponentTarget, JsonValue } from '../../src/shared/contracts/component-platform'
import { restoreSerializedResourcePool } from '../../src/shared/serializedResourcePool'

it('shares one target projection per sync while isolating readers and invalidating author/resource changes', async () => {
  const font = 'A'.repeat(2048), originalHtml = `<p>Original 中文🌊</p><script>atob("${font}")</script>`
  const project = createTestProjectFromLegacy({ schemaVersion: 10, id: 'snapshot-reuse', title: 'Snapshot reuse', revision: 0,
    definitions: { web: { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } } },
    instances: { web: { id: 'web', definitionId: 'web', data: { html: originalHtml } } },
    surfaces: [{ id: 'page', title: 'Page', kind: 'slide', childIds: ['web'] }],
    assets: { image: { id: 'image', mimeType: 'image/png', path: 'image.png' } }, global: { underlay: [], overlay: [] } })
  const resources = { assets: { image: new Uint8Array([1]) }, components: {} }
  const create = vi.fn(() => `blob:target-snapshot/${create.mock.calls.length}`)
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: vi.fn() }))
  let world!: ComponentRuntimeWorld
  const read = vi.fn((instance: ComponentInstance): JsonValue => ({ ...instance.data as object, resource: world.assetUrl('image') ?? null }))
  world = new ComponentRuntimeWorld('snapshot-reuse', { mode: 'edit', readInstanceData: read })
  const webData = () => world.targetSnapshots().find(value => value.reference.kind === 'instance' && value.instanceId === 'web')!.value
  try {
    await world.sync(project, resources)
    const first = world.targetSnapshots(), calls = read.mock.calls.length
    const transport = world.targetSnapshotTransport('full'), packedBefore = JSON.stringify(transport)
    expect(transport.targetResourcePool?.content).toContain(font)
    expect(JSON.stringify(transport.targets)).not.toContain(font)
    expect(world.targetSnapshotTransport('full')).toBe(transport)
    expect(calls).toBeGreaterThan(0)
    const snapshotProject = first.find(value => value.reference.kind === 'project')!.value as any
    snapshotProject.instances.web.data.html = 'Reader mutation'
    first.find(value => value.reference.kind === 'instance' && value.instanceId === 'web')!.value = null
    expect(webData()).toEqual({ html: originalHtml, resource: 'blob:target-snapshot/1' })
    expect(read).toHaveBeenCalledTimes(calls)
    expect(project.instances.web.data).toEqual({ html: originalHtml })
    expect(JSON.stringify(transport)).toBe(packedBefore)

    // Existing runtime state remains a separate port from formal author data.
    world.setState('progress', { value: 1 })
    expect(world.stateSnapshot()).toEqual({ progress: { value: 1 } })
    expect(webData()).toEqual({ html: originalHtml, resource: 'blob:target-snapshot/1' })
    expect(read).toHaveBeenCalledTimes(calls)

    project.instances.web = { ...project.instances.web, data: { html: '<p>Changed</p>' } }
    await world.sync(project, resources)
    expect(world.targetSnapshotTransport('full')).not.toBe(transport)
    expect(world.targetSnapshotTransport('full').targetResourcePool).toBeUndefined()
    expect(webData()).toEqual({ html: '<p>Changed</p>', resource: 'blob:target-snapshot/1' })
    const afterAuthor = read.mock.calls.length
    expect(afterAuthor).toBeGreaterThan(calls)
    expect(webData()).toEqual({ html: '<p>Changed</p>', resource: 'blob:target-snapshot/1' })
    expect(read).toHaveBeenCalledTimes(afterAuthor)

    world.prepareResources(project, { assets: { image: new Uint8Array([2]) }, components: {} })
    expect(webData()).toEqual({ html: '<p>Changed</p>', resource: 'blob:target-snapshot/2' })
    expect(read.mock.calls.length).toBeGreaterThan(afterAuthor)
    await world.dispose()
    expect(world.targetSnapshots()).toEqual([])
  } finally { await world.dispose(); vi.unstubAllGlobals() }
})

it('preserves unchanged compiled carriers and publishes complete values for actual projection changes', async () => {
  const project = createTestProjectFromLegacy({ schemaVersion: 10, id: 'compiled-projection', title: 'Compiled projection', revision: 0,
    definitions: { web: { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } } },
    instances: { web: { id: 'web', definitionId: 'web', data: { html: '<p>Before</p>' } } },
    surfaces: [{ id: 'page', title: 'Page', kind: 'slide', childIds: ['web'] }], assets: {}, global: { underlay: [], overlay: [] } })
  const resources = { assets: {}, components: {} }
  const read = vi.fn((instance: ComponentInstance) => instance.data)
  const world = new ComponentRuntimeWorld('compiled-projection', { mode: 'play', authoring: false, readInstanceData: read })
  try {
    await world.sync(project, resources)
    const initial = world.targetSnapshotTransport('full')
    const calls = read.mock.calls.length

    const sameProjection = { ...project }
    await world.sync(sameProjection, resources, { instanceIds: new Set(['page']), targetSnapshotChanged: false })
    expect(world.targetSnapshotTransport('full')).toBe(initial)
    expect(read).toHaveBeenCalledTimes(calls)

    const changed = { ...sameProjection, instances: { ...project.instances, web: { ...project.instances.web, data: { html: '<p>After</p>' } } } }
    await world.sync(changed, resources, { instanceIds: new Set(['web']), targetSnapshotChanged: true })
    expect(world.targetSnapshotTransport('full')).not.toBe(initial)
    const snapshots = world.targetSnapshots('full')
    expect(snapshots.some(snapshot => snapshot.reference.kind === 'surface')).toBe(true)
    expect(snapshots.find(snapshot => snapshot.reference.kind === 'instance' && snapshot.instanceId === 'web')?.value).toEqual({ html: '<p>After</p>' })
  } finally { await world.dispose() }
})

it.each([false, true])('retains detached public target semantics and every page when pooling is %s', async pooled => {
  const font = 'B'.repeat(2048), prefix = '<p>作者中文🌊</p><script>atob("', between = '");/* 第二段🐟 */atob("', suffix = '")</script>'
  const html = pooled ? `${prefix}${font}${between}${font}${suffix}` : '<p>作者中文🌊</p>'
  const project = createTestProjectFromLegacy({ schemaVersion: 10, id: 'target-detachment', title: 'All pages', revision: 0,
    definitions: { web: { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } } },
    instances: {
      web: { id: 'web', definitionId: 'web', data: { html, nested: { label: 'Original' },
        content: { inlines: [{ type: 'text', text: '标记中文🌊', rangeIds: ['note'] }] } }, frame: { transform: [1, 0, 0, 1, 10, 20], width: 320, height: 180 } },
      unvisited: { id: 'unvisited', definitionId: 'web', data: { html: '<p>Unvisited</p>', nested: { label: 'Unvisited original' } },
        frame: { transform: [1, 0, 0, 1, 30, 40], width: 640, height: 360 } },
    },
    surfaces: [{ id: 'page', title: 'Page', kind: 'slide', childIds: ['web'] },
      { id: 'unvisited-page', title: 'Unvisited page', kind: 'slide', childIds: ['unvisited'] }],
    assets: {}, global: { underlay: [], overlay: [] } })
  const data = project.instances.web.data as any, unvisited = project.instances.unvisited.data as any
  // Optional runtime fields can be present with undefined. Project/range reads
  // use JSON normalization, while instance reads retain structured-clone values.
  data.optional = undefined
  data.nested.optional = undefined
  data.content.inlines[0].style = undefined
  const world = new ComponentRuntimeWorld('target-detachment', { mode: 'edit' })
  // This default detached reader is the same one exposed by the runtime's
  // public target capability; the optimized transport uses the other path.
  const targets = world as unknown as { target(reference: ComponentTarget): { read(): JsonValue } | null }
  try {
    await world.sync(project, { assets: {}, components: {} })
    const references = world.targetSnapshots('references')
    const expected = references.map(item => ({ ...item, value: targets.target(item.reference)!.read() }))
    const transport = world.targetSnapshotTransport('full'), snapshot = world.targetSnapshots('full')
    expect(snapshot).toStrictEqual(expected)
    expect(restoreSerializedResourcePool(structuredClone(transport.targets), transport.targetResourcePool)).toStrictEqual(expected)
    expect(snapshot.map(item => item.reference)).toStrictEqual(references.map(item => item.reference))
    expect(references).toContainEqual({ reference: { kind: 'surface', surfaceId: 'unvisited-page' }, instanceId: 'unvisited-page' })
    expect(references).toContainEqual({ reference: { kind: 'instance', instanceId: 'unvisited' }, instanceId: 'unvisited' })

    const projectValue = snapshot.find(item => item.reference.kind === 'project')!.value as any
    const instanceValue = snapshot.find(item => item.reference.kind === 'instance' && item.instanceId === 'web')!.value as any
    const rangeValue = snapshot.find(item => item.reference.kind === 'text-range')!.value as any
    expect(Object.hasOwn(projectValue.instances.web.data, 'optional')).toBe(false)
    expect(Object.hasOwn(projectValue.instances.web.data.nested, 'optional')).toBe(false)
    expect(Object.hasOwn(instanceValue, 'optional')).toBe(true)
    expect(Object.hasOwn(instanceValue.nested, 'optional')).toBe(true)
    expect(instanceValue.optional).toBeUndefined()
    expect(Object.hasOwn(rangeValue.inlines[0], 'style')).toBe(false)
    expect(Object.hasOwn(instanceValue.content.inlines[0], 'style')).toBe(true)
    expect(projectValue.rootIds).toStrictEqual(['page', 'unvisited-page'])
    expect(projectValue.instances.web.frame).toStrictEqual(project.instances.web.frame)
    expect(projectValue.instances.unvisited.frame).toStrictEqual(project.instances.unvisited.frame)
    if (pooled) {
      const pool = transport.targetResourcePool!, index = pool.content.indexOf(font)
      const webIndex = transport.targets.findIndex(item => item.reference.kind === 'instance' && item.instanceId === 'web')
      expect(index).toBeGreaterThanOrEqual(0)
      expect(pool.strings.find(item => JSON.stringify(item.path) === JSON.stringify([webIndex, 'value', 'html']))?.insertions)
        .toStrictEqual([[prefix.length, index], [prefix.length + between.length, index]])
      expect(instanceValue.html).toBe(html)
      expect(JSON.stringify(transport.targets)).not.toContain(font)
    } else expect(transport.targetResourcePool).toBeUndefined()

    // Mutate the original nested author data and page geometry without a sync.
    // Both packed and non-packed caches must remain independent snapshots.
    data.nested.label = 'Author mutation'
    data.content.inlines[0].text = 'Changed range'
    unvisited.nested.label = 'Changed unvisited'
    project.instances.web.frame!.transform[4] = 999
    project.instances['unvisited-page'].childIds!.push('web')
    expect((targets.target({ kind: 'instance', instanceId: 'web' })!.read() as any).nested.label).toBe('Author mutation')
    expect(world.targetSnapshotTransport('full')).toBe(transport)
    expect(world.targetSnapshots('full')).toStrictEqual(expected)
    expect(restoreSerializedResourcePool(structuredClone(transport.targets), transport.targetResourcePool)).toStrictEqual(expected)
  } finally { await world.dispose() }
})
