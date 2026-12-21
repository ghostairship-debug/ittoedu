// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { sourceFileKind } from '../../src/shared/workbench/sourceFileKind'
import { launchFileArguments } from '../../src/main/launchFileArguments'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) {
  if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('fixture outside temp')
  await fs.rm(root, { recursive: true, force: true })
} })

it('creates .glx through the actual file service, saves resources, cold opens both filenames and keeps workspace authorization', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-glx-')); roots.push(root)
  const workspace = path.join(root, 'workspace'); await fs.mkdir(workspace)
  const host = new DocumentHostService(path.join(root, 'journal'))
  const context = { runId: 'native-glx', workspaceRoot: workspace, permission: 'workspace' as const }
  const cold = new DocumentHostService(path.join(root, 'cold-journal'))
  try {
    const created = await host.agentFiles.execute(context, 'file.write',
      { mode: 'create', kind: 'glx-v2', name: '真实工程.glx', content: '' }, 'create-glx')
    expect(created.opened, JSON.stringify(created.data)).toBeDefined()
    const snapshot = await host.internalAPI.read(created.opened!.documentId)
    const filename = path.join(workspace, '真实工程.glx')
    expect(snapshot.binding).toMatchObject({ kind: 'file', path: filename })
    await host.tools.beginRun({ runId: context.runId, actor: 'agent',
      documents: [{ documentId: snapshot.documentId, writable: [{ kind: 'document' }] }] })
    const source = '<svg><text>保留原件</text></svg>'
    const result = await host.tools.execute(context.runId, 'resource', { name: 'file.write',
      input: { source: 'project', path: 'assets/retained.svg', mode: 'create', content: source } })
    expect(result).toMatchObject({ kind: 'read', data: { status: 'applied' } })
    await host.tools.stop(context.runId)
    const saved = await host.saveToPath(snapshot.documentId)
    expect(saved.dirty).toBe(false)
    expect(saved.revision).toBe(snapshot.revision + 1)
    await fs.copyFile(filename, path.join(workspace, '现有工程.h5lesson'))
    for (const name of ['真实工程.glx', '现有工程.h5lesson']) {
      expect(sourceFileKind(name)).toBe('glx-v2')
      const result = await cold.agentFiles.execute(context, 'file.read', { path: name }, 'open-' + name)
      const opened = await cold.internalAPI.read(result.opened!.documentId)
      expect(opened.dirty).toBe(false)
      const project = modelToProjectData(opened.model)
      expect(project.files['assets/retained.svg']).toBe(source)
      expect(project.manifest.title).toBe('真实工程')
    }
    expect(await launchFileArguments(['guoling-workbench.exe', filename], workspace, true)).toEqual([filename])
    const outside = path.join(root, 'outside.glx')
    await fs.copyFile(filename, outside)
    await expect(cold.agentFiles.execute(context, 'file.read', { path: outside }, 'outside')).rejects.toThrow('工作空间外')
    await fs.writeFile(path.join(workspace, '损坏.glx'), 'not an archive')
    await expect(cold.open(path.join(workspace, '损坏.glx'))).rejects.toThrow()
  } finally {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
  }
})
