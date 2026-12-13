import { waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { courseAuthorData } from '../../src/core/course/courseElementInsertion'
import { TEXT_DEFINITION, createTextData } from '../../src/components/text'
import { createCrossSurfaceCommands } from '../../src/renderer/composition/crossSurfaceCommands'
import { createCourseStructureSlice } from '../../src/renderer/store/slices/courseStructureSlice'
import { createCourseLifecycleSlice } from '../../src/renderer/store/slices/courseLifecycleSlice'

async function overlappingLayers(video?: Uint8Array) {
  const project = createBlankCourseProjectV10('重叠图层'), page = project.rootIds[0]!
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  for (const [id, x] of [['A', 20], ['B', 100]] as const) {
    project.instances[id] = { id, definitionId: TEXT_DEFINITION.id, data: courseAuthorData(createTextData(id)),
      frame: { width: 200, height: 80, transform: [1, 0, 0, 1, x, 20] } }
    project.instances[page].childIds!.push(id)
  }
  if (video) project.assets.clip = { id: 'clip', kind: 'video', filename: 'clip.mp4', path: 'assets/clip.mp4',
    mimeType: 'video/mp4', width: 640, height: 480, byteLength: video.length }
  const host = await createV10StoreHost(project, video ? { assets: { clip: video }, components: {} } : undefined)
  const { kernel, bridge } = host
  const commands = createCrossSurfaceCommands({ kernel, slide: {}, flow: {}, spatial: {},
    shell: { read: () => ({ canvasMode: 'edit', editingTextNodeId: null }), patch() {} },
    structure: createCourseStructureSlice(kernel, { readActiveLocationId: () => kernel.readView().surfaceId }),
    lifecycle: createCourseLifecycleSlice(kernel, { bridge, read: () => ({ projectPath: null, dirty: host.first.read().dirty }), patch() {} }) })
  commands.selectNode('B')
  commands.selectNode('A', true)
  return { ...host, commands, page }
}

it.each(['duplicate', 'copy/paste'])('preserves paint order and one-step undo on %s when the front layer was selected first', async action => {
  const h = await overlappingLayers()
  try {
    const before = h.model().project
    expect(h.kernel.readView().selectedInstanceIds).toEqual(['B', 'A'])
    if (action === 'duplicate') h.commands.duplicateSelectedNodes()
    else {
      const values = new Map<string, string>()
      const data = { clearData: () => values.clear(), setData: (key: string, value: string) => values.set(key, value),
        getData: (key: string) => values.get(key) ?? '' } as unknown as DataTransfer
      expect(h.commands.copyCourseClipboard(data)).toBe(true)
      expect(h.commands.pasteCourseClipboard(data)).toBe(true)
    }
    await waitFor(() => expect(h.first.read().undoDepth).toBe(1))
    const after = h.model().project, ids = after.instances[h.page].childIds!
    expect(ids.slice(0, 2)).toEqual(['A', 'B'])
    expect(ids.slice(2).map(id => after.instances[id].frame!.transform[4])).toEqual([40, 120])
    expect(h.kernel.readView().selectedInstanceIds).toEqual([ids[3], ids[2]])
    expect(await h.commands.undo()).toBe(true)
    expect(h.first.read().undoDepth).toBe(0)
    expect(h.model().project.instances).toEqual(before.instances)
  } finally { h.bridge.dispose() }
})

it('retains the other selected layer when removing only one member', async () => {
  const h = await overlappingLayers()
  try {
    h.commands.deleteNode('A')
    await waitFor(() => expect(h.kernel.readView().selectedInstanceIds).toEqual(['B']))
    expect(h.model().project.instances[h.page].childIds).toEqual(['B'])
  } finally { h.bridge.dispose() }
})

it('copies text without cloning unrelated media and retains the source revision for paste', async () => {
  const h = await overlappingLayers(new Uint8Array(8 * 1024 * 1024))
  const values = new Map<string, string>()
  const clipboard = { clearData: () => values.clear(), setData: (key: string, value: string) => values.set(key, value),
    getData: (key: string) => values.get(key) ?? '' } as unknown as DataTransfer
  try {
    const clone = vi.spyOn(globalThis, 'structuredClone')
    let mediaCopies: number
    try {
      const started = performance.now()
      const copied = h.commands.copyCourseClipboard(clipboard)
      mediaCopies = clone.mock.calls.filter(([input]) => ArrayBuffer.isView((input as { assets?: { clip?: Uint8Array } })?.assets?.clip)).length
      console.info('Text copy with 8 MiB of unrelated media', { mediaCopies, ms: performance.now() - started })
      expect(copied).toBe(true)
    } finally { clone.mockRestore() }
    const frame = h.model().project.instances.A.frame!
    frame.transform[4] = 350
    await h.bridge.edit([{ type: 'frame.set', instanceId: 'A', frame }])
    expect(h.commands.pasteCourseClipboard(clipboard)).toBe(true)
    await waitFor(() => expect(h.first.readIdentity().revision).toBe(2))
    const after = h.model().project
    expect(after.instances[h.page].childIds!.map(id => after.instances[id].frame!.transform[4])).toEqual([350, 100, 40, 120])
    expect(mediaCopies).toBe(0)
  } finally { h.bridge.dispose() }
})
