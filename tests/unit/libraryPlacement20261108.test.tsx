import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createCourseDocumentHost, type CourseDocumentTestHost } from '../helpers/courseDocumentHost'
import { createCourseProjectContent } from '../../src/renderer/store/slices/courseLifecycleSlice'
import { createEditorStoreKernel } from '../../src/renderer/store/editorStoreKernel'
import { insertComponentPackagesAtTarget } from '../../src/renderer/components/insertComponentPackages'
import { useComponentLibrary, type ComponentLibraryPorts } from '../../src/renderer/app/useComponentLibrary'
import type { ComponentLibraryEntry } from '../../src/shared/contracts/component-platform/library'

const hosts: CourseDocumentTestHost[] = []
afterEach(() => { cleanup(); hosts.splice(0).forEach(host => host.dispose()) })
async function harness() {
  const host = await createCourseDocumentHost(); hosts.push(host)
  const content = createCourseProjectContent('flow'), page = content.project.rootIds[0]
  content.project.definitions.owner = { id: 'owner', role: 'content', implementation: { kind: 'source', language: 'javascript', source: 'export default {}' } }
  content.project.instances.owner = { id: 'owner', definitionId: 'owner', data: { title: 'Manual' }, childIds: [] }
  content.project.instances[page].childIds!.push('owner')
  await host.bridge.create({ kind: 'course-v10', ...content })
  const documentId = host.bridge.read().activeDocumentId!, session = host.registry.get(documentId)
  host.bridge.selectSurface(documentId, page)
  const kernel = createEditorStoreKernel({ bridge: host.bridge, commit: vi.fn() })
  const project = () => { const model = session.read().model; if (model.kind !== 'course-v10') throw new Error('Expected course'); return model.project }
  return { host, kernel, session, page, documentId, project }
}
const asset = (): ComponentLibraryEntry => ({ schemaVersion: 2, id: 'asset', title: 'Asset', kind: 'page',
  definitions: { container: { id: 'container', role: 'content', implementation: { kind: 'builtin', key: 'guoling.container.spatial' } } },
  example: { instances: { copied: { id: 'copied', definitionId: 'container', data: { title: 'old' }, childIds: [], container: { kind: 'spatial' } } }, rootIds: ['copied'] },
  inputs: [{ instanceId: 'copied', path: ['title'], role: 'title' }], assets: {}, resources: { assets: {}, components: {} } })

it('uses the actual selected child owner for explicit local UI insertion and applies declared inputs in one Session history step', async () => {
  const h = await harness()
  h.kernel.selectInstances(['owner'], h.page, h.documentId)
  const before = structuredClone(h.project().instances.owner)
  const result = await insertComponentPackagesAtTarget(h.kernel, h.kernel.captureTarget(), [asset()], { placement: 'local', inputs: { title: 'New title' } })
  expect(result.ok).toBe(true)
  expect(h.project().rootIds).toEqual([h.page])
  expect(h.project().instances.owner).toMatchObject({ data: before.data, childIds: result.layerItemIds })
  expect(h.project().instances[result.layerItemIds![0]].data).toEqual({ title: 'New title' })
  expect(h.session.read().undoDepth).toBe(1)
  await h.host.bridge.undo(h.documentId)
  expect(h.project().instances.owner).toEqual(before)
})

it('preserves Flow background underlay and root placement through the manual catalog adapter', async () => {
  const h = await harness(), reportError = vi.fn()
  const ports: ComponentLibraryPorts = { kernel: h.kernel, desktopAvailable: () => false, loadCatalog: async () => ({ sources: [], packages: [], issues: [] }),
    selectComponentPackage: async () => null, selectComponentPackages: async () => null, readCatalogPackage: vi.fn(),
    capturePlacement: () => ({ destination: 'paper' }), runBusy: operation => operation(), commitStatus: vi.fn(), reportError }
  const hook = renderHook(() => useComponentLibrary(ports))
  await act(async () => expect(await hook.result.current.addCatalogPackages([], { builtInAssetIds: ['guoling.work.background.ambient'], placement: 'local' })).toBe(true))
  const backgroundId = h.project().instances[h.page].childIds!.find(id => id !== 'owner')!
  expect(h.project().instances[backgroundId].flowPlacement).toEqual({ space: 'paper', plane: 'underlay' })
  await act(async () => expect(await hook.result.current.addCatalogPackages([], { builtInAssetIds: ['guoling.work.camera'], placement: 'root' })).toBe(true))
  expect(h.project().rootIds).toHaveLength(2)
  expect(h.project().instances[h.project().rootIds[1]].flowPlacement).toBeUndefined()
  expect(reportError).not.toHaveBeenCalled()
})
