// @vitest-environment node
import { createGlxModel, createGlxBytes } from '../../src/core/drivers/GlxV2Driver'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { WorkspaceFilesAPI } from '../../src/shared/workbench/workspaceFiles'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe M10 fixture')
    await fs.rm(root, { recursive: true, force: true })
  }
})

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-m10-binding-'))
  roots.push(root)
  const workspace = path.join(root, 'workspace'), target = path.join(workspace, 'target')
  await fs.mkdir(target, { recursive: true })
  const host = new DocumentHostService(path.join(root, 'journal'))
  const tree = new WorkspaceFilesDesktopService(host.files)
  const registered = await tree.authorizeRoot(workspace)
  return { root, workspace, target, host, tree, registered }
}

async function moveFromTree(tree: WorkspaceFilesDesktopService, registered: Awaited<ReturnType<WorkspaceFilesDesktopService['authorizeRoot']>>,
  name: string, resourcePolicy?: 'copy') {
  const page = await tree.operate({ type: 'list', workspaceId: registered.workspaceId, directoryEntryId: registered.rootEntryId })
  const source = page.entries.find(entry => entry.status === 'accessible' && entry.name === name)
  const destination = page.entries.find(entry => entry.status === 'accessible' && entry.name === 'target')
  if (!source || source.status !== 'accessible' || !destination || destination.status !== 'accessible') throw new Error('Missing tree item')
  const request = { type: 'move' as const, workspaceId: registered.workspaceId, operationId: `move-${name}`,
    sourceEntryIds: [source.entryId], targetDirectoryId: destination.entryId, ...(resourcePolicy ? { resourcePolicy } : {}) }
  return tree.operate(request satisfies Parameters<WorkspaceFilesAPI>[0])
}

async function humanMarkdown(host: DocumentHostService, current: DocumentSnapshot, source: string) {
  return host.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
    operationId: 'human-before-move', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
}

it('M10-T02 keeps a dirty Markdown document and its frozen AI target on the new file binding', async () => {
  const { root, workspace, target, host, tree, registered } = await fixture()
  try {
    const original = path.join(workspace, 'draft.md'), moved = path.join(target, 'draft.md')
    await fs.mkdir(path.join(workspace, 'assets'))
    await fs.writeFile(path.join(workspace, 'assets', 'image.png'), new Uint8Array([1, 2, 3, 4]))
    await fs.writeFile(original, '# Start\n\nORIGINAL segment\n![image](assets/image.png)\n')
    const opened = await host.open(original)
    const human = '# Start\n\nHUMAN segment\n![image](assets/image.png)\n'
    await humanMarkdown(host, opened, human)
    const from = human.indexOf('HUMAN')
    await host.tools.beginRun({ runId: 'm10-md-ai', actor: 'agent', documents: [{ documentId: opened.documentId,
      writable: [{ kind: 'markdown-range', from, to: from + 5 }] }] })
    const handle = await host.tools.issueTarget('m10-md-ai', opened.documentId, { kind: 'markdown-range', from, to: from + 5 })

    expect(await moveFromTree(tree, registered, 'draft.md', 'copy')).toMatchObject({ status: 'success' })
    const rebound = await host.internalAPI.read(opened.documentId)
    expect(rebound).toMatchObject({ documentId: opened.documentId, dirty: true, undoDepth: 1,
      binding: { kind: 'file', path: moved, bindingVersion: 2 } })
    expect((await host.open(moved)).documentId).toBe(opened.documentId)
    const afterMove = await host.internalAPI.read(opened.documentId)
    if (afterMove.model.kind !== 'markdown') throw new Error('Moved Markdown changed kind')
    const manualAfterMove = `${human}After move manual\n`
    await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: afterMove.epoch, baseRevision: afterMove.revision,
      operationId: 'manual-after-move', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.splice',
        from: afterMove.model.source.length, to: afterMove.model.source.length, text: 'After move manual\n' } } })
    const ai = await host.tools.execute('m10-md-ai', 'replace-after-move', { name: 'text.replace', input: { target: handle, content: 'AI' } })
    expect(ai, JSON.stringify(ai)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(await host.internalAPI.read(opened.documentId)).toMatchObject({ undoDepth: 3,
      model: { source: '# Start\n\nAI segment\n![image](assets/image.png)\nAfter move manual\n' }, binding: { path: moved } })

    await host.saveToPath(opened.documentId)
    expect(await fs.readFile(moved, 'utf8')).toContain('AI segment')
    await expect(fs.access(original)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await fs.readFile(path.join(target, 'assets', 'image.png'))).toEqual(Buffer.from([1, 2, 3, 4]))
    expect(await fs.readFile(path.join(workspace, 'assets', 'image.png'))).toEqual(Buffer.from([1, 2, 3, 4]))
    const reopened = await new DocumentHostService(path.join(root, 'reopen')).open(moved)
    expect(reopened.model).toMatchObject({ kind: 'markdown', source: '# Start\n\nAI segment\n![image](assets/image.png)\nAfter move manual\n' })
    expect(reopened.model.resources.assets['assets/image.png']).toEqual(new Uint8Array([1, 2, 3, 4]))
    const saved = await host.internalAPI.read(opened.documentId)
    await host.internalAPI.dispatch({ documentId: saved.documentId, epoch: saved.epoch, baseRevision: saved.revision,
      operationId: 'undo-after-move', actor: 'human', mutation: { type: 'undo' } })
    expect(await host.internalAPI.read(opened.documentId)).toMatchObject({ model: { source: manualAfterMove }, binding: { path: moved } })
    await expect(fs.access(original)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { tree.dispose() }
})

it('M10-T02 keeps a dirty GLX project, embedded resources and History through tree move and later AI edit', async () => {
  const { root, workspace, target, host, tree, registered } = await fixture()
  try {
    const original = path.join(workspace, 'course.glx'), moved = path.join(target, 'course.glx')
    await fs.writeFile(original, await createGlxBytes(createGlxModel({ title: '文件移动', entry: 'index.html', files: {
      'index.html': Buffer.from('<h1>原页面标题</h1><script src="note.js"></script>'),
      'note.js': Buffer.from('document.title = "保持此脚本"'),
    } })))
    const opened = await host.open(original)
    const human = createGlxProjectSession(host.registry.get(opened.documentId), { actor: 'human' })
    const draft = human.snapshot()
    draft.manifest.title = '人工修改的课件名'
    await human.commit(draft, human.revision)
    const runId = 'm10-course-ai'
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }] })
    const input = { source: 'project', path: 'index.html' }
    expect(await host.tools.execute(runId, 'before-move', { name: 'file.read', input }))
      .toMatchObject({ kind: 'read', data: { content: expect.stringContaining('原页面标题') } })
    expect(await moveFromTree(tree, registered, 'course.glx')).toMatchObject({ status: 'success' })
    expect(await host.internalAPI.read(opened.documentId)).toMatchObject({ documentId: opened.documentId, dirty: true,
      undoDepth: 1, binding: { kind: 'file', path: moved, bindingVersion: 2 } })
    const ai = await host.tools.execute(runId, 'after-move',
      { name: 'file.patch', input: { ...input, oldText: '原页面标题', newText: 'AI 更新的页面标题' } })
    expect(ai).toMatchObject({ kind: 'read', data: { status: 'applied' } })
    const changed = await host.internalAPI.read(opened.documentId)
    expect(changed.undoDepth).toBe(2)
    const edited = { ...draft, files: { ...draft.files, 'index.html': '<h1>AI 更新的页面标题</h1><script src="note.js"></script>' } }
    expect(modelToProjectData(changed.model)).toEqual(edited)
    await host.saveToPath(opened.documentId)
    await expect(fs.access(original)).rejects.toMatchObject({ code: 'ENOENT' })
    const cold = new DocumentHostService(path.join(root, 'reopen'))
    try { expect(modelToProjectData((await cold.open(moved)).model)).toEqual(edited) }
    finally { await closeTestDocuments(cold) }
    const saved = await host.internalAPI.read(opened.documentId)
    await host.internalAPI.dispatch({ documentId: saved.documentId, epoch: saved.epoch, baseRevision: saved.revision,
      operationId: 'undo-course-after-move', actor: 'human', mutation: { type: 'undo' } })
    const undone = await host.internalAPI.read(opened.documentId)
    expect(undone).toMatchObject({ undoDepth: 1, binding: { path: moved } })
    expect(modelToProjectData(undone.model)).toEqual(draft)
    await expect(fs.access(original)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { tree.dispose(); await closeTestDocuments(host) }
})
