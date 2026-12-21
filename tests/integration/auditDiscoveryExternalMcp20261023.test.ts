// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { callTool, residentMcpFixture } from '../helpers/residentMcpFixture'

it('discovers and reads a GLX chart source over real loopback MCP without a separate asset service', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'discovery-external-mcp-'))
  let mcp: Awaited<ReturnType<typeof residentMcpFixture>> | undefined
  try {
    const host = new DocumentHostService(path.join(directory, 'documents'))
    const chart = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="21" height="80"/></svg>'
    const document = await host.createGlx(createGlxModel({ title: '图表', files: {
      'index.html': Buffer.from('<img src="图表/柱形图.svg">'), '图表/柱形图.svg': Buffer.from(chart),
    } }))
    mcp = await residentMcpFixture({ host, directory, workspaceRoot: directory,
      settings: { permission: 'read-only', port: 0 } })
    mcp.ui.state = { workspaceId: 'space', activeDocumentId: document.documentId }
    const client = await mcp.connect('discovery-loopback-client')
    expect(mcp.service.server.listeningPort).toBeGreaterThan(0)
    const listed = (await client.listTools()).tools
    expect(listed.find(tool => tool.name === 'file.list')).toMatchObject({ annotations: { readOnlyHint: true } })
    expect(listed.find(tool => tool.name === 'object.insert')).toBeUndefined()
    const { activeDocument } = (await callTool(client, 'workbench.state')).structuredContent.result.data
    expect(activeDocument).toMatchObject({ documentId: document.documentId, writable: false })
    const source = { source: 'project', project: activeDocument.target }
    const reply = await callTool(client, 'file.list', { ...source, query: '柱形图', limit: 1 })
    expect(reply.isError, JSON.stringify(reply.structuredContent.result)).toBe(false)
    expect(reply.structuredContent.result).toMatchObject({ kind: 'read', data: {
      files: [{ path: '图表/柱形图.svg', type: 'text' }], total: 1, hasMore: false,
    } })
    const { path: member } = reply.structuredContent.result.data.files[0]
    expect((await callTool(client, 'file.read', { ...source, path: member })).structuredContent.result)
      .toMatchObject({ kind: 'read', data: { path: member, complete: true, content: chart } })
    expect((await callTool(client, 'tools.load', { names: ['image.search'] })).structuredContent.result)
      .toMatchObject({ kind: 'read', data: { unavailable: [{ name: 'image.search', code: 'service-unavailable' }] } })
    expect(host.registry.get(document.documentId).read()).toMatchObject({ revision: document.revision, undoDepth: 0 })
    expect(mcp.approvals).toEqual([])
  } finally {
    await mcp?.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
})
