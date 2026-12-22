// @vitest-environment node
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { connectExplicitMcp, readExplicitMcpConnection, requireCurrentProjectSave } from '../../scripts/mcpSdkClient'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { createBlankGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { residentMcpFixture } from '../helpers/residentMcpFixture'

describe('direct MCP SDK connection facts', () => {
  it('uses the CLI to inspect, edit and save an existing GLX on the resident loopback service', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'direct-glx-client-'))
    const host = new DocumentHostService(path.join(directory, 'documents'))
    host.tools.configureHostServices({ deliveries: new DocumentDeliveryService({
      documents: { read: id => host.registry.get(id).drain(), saveWithFact: (...args) => host.saveWithFact(...args),
        lookupSave: (...args) => host.lookupSave(...args),
        withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
      operations: new DocumentDeliveryOperationStore(path.join(directory, 'deliveries')),
      authorize: async ({ runId }) => { expect(host.tools.runFileAccess(runId)?.permission).toBe('workspace') },
      resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
      resolveExportDestination: async () => { throw new Error('Unexpected export') },
      writer: workbenchExportWriter,
    }) })
    let fixture: Awaited<ReturnType<typeof residentMcpFixture>> | undefined
    try {
      const filename = path.join(directory, '活动.glx'), request = path.join(directory, 'edit.json')
      await writeFile(filename, await createBlankGlxBytes('原稿'))
      await writeFile(request, JSON.stringify({ operationId: 'cli-update', expectedRevision: 0, operations: [
        { op: 'page.update', pageId: 'start', patch: { title: '课堂活动' } },
      ] }))
      fixture = await residentMcpFixture({ host, directory, workspaceRoot: directory, settings: { permission: 'workspace' } })
      const { endpoint } = await fixture.service.status()
      const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/connect-mcp.ts',
        '--endpoint', endpoint!, '--file', filename, '--apply', request, '--save'], { windowsHide: true, timeout: 15_000 })
        .catch(error => { throw new Error(error.message + '\n' + error.stdout.slice(-1100)) })
      expect(stdout.trim().split(/\r?\n/).map(line => JSON.parse(line).stage)).toEqual([
        'client.connect', 'file.read', 'file.list', 'tools.load', 'project.edit', 'file.save', 'client.detach',
      ])
      expect(modelToProjectData(await readGlxModel(filename)).deck.pages[0]).toMatchObject({ id: 'start', title: '课堂活动' })
      expect((await fixture.service.status()).state).toBe('running')
    } finally {
      await fixture?.close()
      await host.settleSaveObservations()
      await closeTestDocuments(host)
      await rm(directory, { recursive: true, force: true })
    }
  }, 25_000)

  it('calls the actual resident schema with flat arguments and detaches without stopping its owner', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'direct-mcp-sdk-example-'))
    const host = new DocumentHostService(path.join(directory, 'documents'))
    let fixture: Awaited<ReturnType<typeof residentMcpFixture>> | undefined
    let sdk: Awaited<ReturnType<typeof connectExplicitMcp>> | undefined
    try {
      const workspace = path.join(directory, 'workspace'); await mkdir(workspace)
      await writeFile(path.join(workspace, 'example.md'), 'Existing editable document')
      fixture = await residentMcpFixture({ host, directory, workspaceRoot: workspace })
      const connection = readExplicitMcpConnection({ endpoint: (await fixture.service.status()).endpoint })
      sdk = await connectExplicitMcp(connection)
      const opened = await sdk.call('file.open', { path: 'example.md' })
      expect(opened.isError).toBe(false)
      expect(opened.structuredContent).toMatchObject({ result: { kind: 'read', data: { target: expect.any(String), writable: true } } })
      await sdk.detach(); sdk = undefined
      expect((await fixture.service.status()).state).toBe('running')
      expect(fixture.service.server.listeningPort).toBeGreaterThan(0)
    } finally {
      await sdk?.detach(); await fixture?.close()
      await closeTestDocuments(host)
      await rm(directory, { recursive: true, force: true })
    }
  })
  it('uses explicit ready/configuration without credentials and retains the owner workspace', () => {
    expect(readExplicitMcpConnection({ endpoint: 'http://127.0.0.1:45888/mcp', workspaceId: 'existing-owner-space', pid: 123 }))
      .toEqual({ endpoint: 'http://127.0.0.1:45888/mcp', workspaceId: 'existing-owner-space' })
    expect(readExplicitMcpConnection({ endpoint: 'http://127.0.0.1:45888/mcp' })).not.toHaveProperty('token')
  })
  it('requires the actual absolute save target and a current clean saved revision', () => {
    const filename = path.resolve('lesson.glx')
    const data = { status: 'saved', path: filename, savedRevision: 4, currentRevision: 4, dirty: false }
    expect(() => requireCurrentProjectSave({ kind: 'read', data }, filename)).not.toThrow()
    expect(() => requireCurrentProjectSave({ kind: 'read', data: { ...data, savedRevision: 3, dirty: true } }, filename)).toThrow('尚未保存')
    expect(() => requireCurrentProjectSave({ kind: 'read', data }, path.resolve('other.glx'))).toThrow('保存目标不符')
    expect(() => requireCurrentProjectSave({ kind: 'document-operation', result: { status: 'applied' } }, filename)).toThrow('保存回执')
  })
})
