// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import { connectExplicitMcp, readExplicitMcpConnection } from '../../../../scripts/mcpSdkClient'
import { residentMcpFixture } from '../../../helpers/residentMcpFixture'

it('same workspace/settings retain GLX targets and closing one document or detaching one client preserves the other document client and owner', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T04-resident-'))
  let fixture: Awaited<ReturnType<typeof residentMcpFixture>> | undefined
  const clients: Awaited<ReturnType<typeof connectExplicitMcp>>[] = []
  try {
    const workspace = path.join(directory, 'workspace'); await fs.mkdir(workspace)
    const host = new DocumentHostService(path.join(directory, 'documents'))
    const doc = await host.createGlx(createGlxModel({ title: 'Teacher lesson' }))
    await host.saveToPath(doc.documentId, path.join(workspace, 'lesson.glx'))
    const second = await host.createGlx(createGlxModel({ title: 'Second teacher lesson' }))
    await host.saveToPath(second.documentId, path.join(workspace, 'second.glx'))
    fixture = await residentMcpFixture({ host, directory, workspaceRoot: workspace })
    const connection = readExplicitMcpConnection({ endpoint: (await fixture.service.status()).endpoint })
    const a = await connectExplicitMcp(connection, 'client-a'); clients.push(a)
    const b = await connectExplicitMcp(connection, 'client-b'); clients.push(b)
    const opened = await b.call('file.open', { path: 'lesson.glx' })
    expect(opened.isError).toBe(false)
    const result = opened.structuredContent?.result as { kind: string; data: { target: string } }
    expect(result.kind).toBe('read')
    expect(host.registry.get(doc.documentId).read().model.resources.glx).toBeDefined()
    await fixture.service.configure(fixture.settings())
    expect((await b.call('workspace.switch', { workspaceId: 'space' })).isError).toBe(false)
    expect((await b.call('listChildren', { target: result.data.target })).isError).toBe(false)
    const openedSecond = await b.call('file.open', { path: 'second.glx' })
    expect(openedSecond.isError).toBe(false)
    const secondResult = openedSecond.structuredContent?.result as { data: { target: string } }
    await fixture.service.stopForDocument(doc.documentId)
    await host.operate({ type: 'close', documentId: doc.documentId })
    expect((await b.call('listChildren', { target: result.data.target })).isError).toBe(true)
    expect((await b.call('listChildren', { target: secondResult.data.target })).isError).toBe(false)
    expect(fixture.service.activity()).toEqual([])
    expect((await fixture.service.status()).sessions).toHaveLength(2)
    await Promise.all([a.detach(), a.detach()])
    await expect.poll(async () => (await fixture!.service.status()).sessions.length).toBe(1)
    expect((await b.call('listChildren', { target: secondResult.data.target })).isError).toBe(false)
    expect((await fixture.service.status()).state).toBe('running')
    expect(fixture.service.server.listeningPort).toBeGreaterThan(0)
    await b.detach()
    await expect.poll(async () => (await fixture!.service.status()).sessions.length).toBe(0)
    expect((await fixture.service.status()).state).toBe('running')
  } finally {
    await Promise.allSettled(clients.map(client => client.detach()))
    await fixture?.close()
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe fixture cleanup')
    await fs.rm(directory, { recursive: true, force: true })
  }
})
