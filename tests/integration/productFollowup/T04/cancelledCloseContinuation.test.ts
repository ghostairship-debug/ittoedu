// @vitest-environment node
import { promises as fs } from 'node:fs'
import { teacherEdit } from '../glxFixture'
import { modelToProjectData } from '../../../../src/core/v2/glxDocumentModel'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import { closeDocumentFlow } from '../../../../src/main/workbench/documentCloseFlow'
import { connectExplicitMcp, readExplicitMcpConnection } from '../../../../scripts/mcpSdkClient'
import { residentMcpFixture } from '../../../helpers/residentMcpFixture'

it('closing tab A leaves both existing external document handles usable', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T04-close-cancel-'))
  let fixture: Awaited<ReturnType<typeof residentMcpFixture>> | undefined
  let client: Awaited<ReturnType<typeof connectExplicitMcp>> | undefined
  try {
    const workspace = path.join(directory, 'workspace'); await fs.mkdir(workspace)
    const host = new DocumentHostService(path.join(directory, 'documents'))
    const make = async (name: string) => {
      const snapshot = await host.createGlx(createGlxModel({ title: name, files: { 'index.html': Buffer.from('<p>' + name + '</p>') } }))
      await host.saveToPath(snapshot.documentId, path.join(workspace, `${name}.glx`))
      return { snapshot }
    }
    const a = await make('A'), b = await make('B')
    await teacherEdit(host, a.snapshot, project => { project.manifest.title = 'A dirty teacher content' })
    fixture = await residentMcpFixture({ host, directory, workspaceRoot: workspace })
    client = await connectExplicitMcp(readExplicitMcpConnection({ endpoint: (await fixture.service.status()).endpoint }))
    const openedA = await client.call('file.open', { path: 'A.glx' })
    const openedB = await client.call('file.open', { path: 'B.glx' })
    expect(openedA.isError).toBe(false); expect(openedB.isError).toBe(false)
    const targetA = (openedA.structuredContent?.result as { data: { target: string } }).data.target
    const targetB = (openedB.structuredContent?.result as { data: { target: string } }).data.target
    const observePath = async (project: string) => {
      const listed = await client!.call('file.list', { source: 'project', project })
      expect(listed.isError, JSON.stringify(listed)).toBe(false)
      const files = (listed.structuredContent?.result as { data: { files: Array<{ path: string }> } }).data.files
      const filename = files.find(file => file.path.endsWith('.html'))?.path
      if (!filename) throw new Error('Public catalog did not expose the text data file')
      const read = await client!.call('file.read', { source: 'project', project, path: filename })
      expect(read.isError, JSON.stringify(read)).toBe(false)
      expect((read.structuredContent?.result as { data: { content: string } }).data.content).toBeTruthy()
      return filename
    }
    const pathA = await observePath(targetA)
    const pathB = await observePath(targetB)
    let closes = 0
    expect(await closeDocumentFlow({ read: () => host.internalAPI.read(a.snapshot.documentId),
      hasTaskReferences: () => host.tools.hasDocumentRunReference(a.snapshot.documentId),
      chooseDirty: async () => 'cancel', save: () => host.saveToPath(a.snapshot.documentId),
      closeIfIdle: async () => { closes++; return false },
    })).toBe(true)
    expect(closes).toBe(0)
    for (const [project, path, value] of [[targetA, pathA, 'A'], [targetB, pathB, 'B']]) {
      const edited = await client.call('file.patch', { source: 'project', project, path, oldText: value, newText: value + ' changed' })
      expect(edited.structuredContent, JSON.stringify(edited)).toMatchObject({ result: { kind: 'read', data: { status: 'applied' } } })
    }
    const reopened = await host.open(path.join(workspace, 'A.glx'))
    expect(reopened).toMatchObject({ documentId: a.snapshot.documentId, epoch: a.snapshot.epoch })
    expect(modelToProjectData(reopened.model)).toMatchObject({ manifest: { title: 'A dirty teacher content' }, files: { 'index.html': '<p>A changed</p>' } })
    expect(modelToProjectData((await host.internalAPI.read(b.snapshot.documentId)).model).files['index.html']).toBe('<p>B changed</p>')
  } finally {
    await client?.detach(); await fixture?.close()
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe fixture cleanup')
    await fs.rm(directory, { recursive: true, force: true })
  }
})
