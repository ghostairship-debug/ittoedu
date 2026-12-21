// @vitest-environment node
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { block } from '../helpers/glxProgramSession'
import type { ObservationServicePort } from '../../src/shared/workbench/toolPorts'

it('observes the current formal page through its listed HTML path after inserting an image', async () => {
  const png = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#347d68' } }).png().toBuffer()
  const html = '<h1>原内容</h1>'
  const h = await glxOfficeSession({ 'page.html': html, 'ready.png': png })
  // Check the identity supplied to the rendering port. Pixel tests run separately.
  const observe = vi.fn<ObservationServicePort['observe']>(async input => ({ source: 'isolated-published',
    identity: { documentId: input.documentId, epoch: input.epoch, revision: input.revision, locationId: input.locationId, stateId: input.stateId },
    coverage: { width: 1, height: 1 }, structure: [], diagnostics: [],
    image: { resourceId: 'controlled-observation', mimeType: 'image/png', width: 1, height: 1, byteLength: 0 } }))
  h.host.tools.configureHostServices({ observations: { observe, readResource: async () => { throw new Error('Unused image read') } } })
  const { tool } = await h.gateway()
  const list = async () => {
    const result = await tool('file.list', { source: 'project' })
    if (result.kind !== 'read') throw new Error(JSON.stringify(result))
    return (result.data as { files: { path: string; type: string }[] }).files
  }
  const pagePath = (await list()).find(file => file.type === 'text')!.path
  expect(pagePath).toBe('page.html')
  expect(await tool('project.edit', { operationId: 'insert', expectedRevision: h.initial.revision,
    operations: [{ op: 'block.place', block: block('image', 'ready.png') }] })).toMatchObject({ kind: 'read' })
  const current = h.owner.read()
  expect(h.snapshot().files[pagePath]).toBe(html)
  expect(h.snapshot().canvas.blocks).toMatchObject([{ id: 'image', path: 'ready.png', pageId: 'start' }])
  expect(await list()).toEqual([{ path: pagePath, type: 'text' }, { path: 'ready.png', type: 'binary' }])
  for (const project of [undefined, current.documentId]) {
    expect(await tool('view.observe', { path: pagePath, ...(project ? { project } : {}) }))
      .toMatchObject({ kind: 'read', data: { identity: { documentId: current.documentId, epoch: current.epoch,
        revision: current.revision, locationId: 'start' } } })
  }
  expect(observe).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: h.snapshot().manifest.projectId, stateId: null }))
  expect(await tool('view.observe', { path: 'missing.html', project: h.documentId })).toMatchObject({ kind: 'error' })
  expect(observe).toHaveBeenCalledTimes(2)
  expect(h.owner.read().revision).toBe(current.revision)
})
