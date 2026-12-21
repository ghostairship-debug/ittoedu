// @vitest-environment node
import { expect, it, vi } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { workbenchServiceRegistrations } from '../../src/core/tools/WorkbenchServiceTools'
import type { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { assetSourceRegistrations } from '../../src/core/tools/AssetSourceTools'

it('keeps the connected local tool across preparation failure and recovery without granting permission', async () => {
  const prepareLocal = vi.fn(async () => ({ executable: 'offline.exe', args: [], cwd: '/fixture',
    stdinByteLength: 0, sources: [], outputs: [] })).mockRejectedValueOnce(new Error('Unavailable sandbox'))
  const services: HostToolServices = { delegation: {
    availability: () => ({ ready: false, reason: 'No external model configured' }),
    prepareLocal,
    startNative: async () => { throw new Error('Discovery cannot start a child') },
    startManaged: async () => { throw new Error('Not invoked') },
    readArtifact: async () => { throw new Error('Not invoked') },
    cancel: async () => { throw new Error('Not invoked') }, cancelRun: async () => undefined,
  } }
  const gateway = new DocumentToolGateway({} as DocumentRegistry, [], () => 'id')
  expect(gateway.ordinaryTools().map(tool => tool.name)).not.toContain('local.run')
  gateway.configureHostServices(services)
  const connected = gateway.ordinaryTools()
  expect(connected.map(tool => tool.name)).toContain('local.run')
  const begin = (runId: string, permission: 'full' | 'read-only') => gateway.beginRun({
    runId, actor: 'agent', documents: [], fileAccess: { permission, workspaceRoot: '/fixture' } })
  await begin('first', 'full')
  expect(prepareLocal).not.toHaveBeenCalled()
  const command = { command: 'offline.exe' }
  await expect(gateway.prepareLocalRun('first', 'first', command)).rejects.toThrow('Unavailable sandbox')
  await begin('review', 'read-only')
  await expect(gateway.prepareLocalRun('review', 'blocked', command)).rejects.toThrow('只读')
  expect(gateway.ordinaryTools()).toEqual(connected)
  await begin('next', 'full')
  await expect(gateway.prepareLocalRun('next', 'second', command)).resolves.toMatchObject({ executable: command.command })
  expect(prepareLocal).toHaveBeenCalledTimes(2)
  expect(gateway.ordinaryTools()).toEqual(connected)
})

it('keeps native delegation and asset discovery independent of local commands', () => {
  expect(workbenchServiceRegistrations.find(tool => tool.name === 'delegate.agent')!.supports({
    workbenchServices: true, delegation: true, nativeDelegation: true, localTools: false })).toBe(true)
  const resourcesOnly = { workbenchServices: true, delegation: true, images: false, openImages: false }
  expect(assetSourceRegistrations.find(tool => tool.name === 'image.preview')!.supports(resourcesOnly)).toBe(true)
  expect(assetSourceRegistrations.find(tool => tool.name === 'image.search')!.supports(resourcesOnly)).toBe(false)
  const unavailable = { workbenchServices: true, delegation: false, compute: false, images: false, openImages: false,
    materials: false, observations: false }
  const imagePreview = assetSourceRegistrations.find(tool => tool.name === 'image.preview')!
  expect(imagePreview.supports(unavailable)).toBe(false)
  expect(imagePreview.supports({ ...unavailable, materials: true })).toBe(true)
  expect(imagePreview.supports({ ...unavailable, observations: true })).toBe(true)
  expect(imagePreview.supports({ ...unavailable, materials: true, workbenchServices: false })).toBe(false)
})
