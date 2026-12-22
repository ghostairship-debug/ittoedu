// @vitest-environment node
import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AcpHtmlEntry } from '../../src/main/workbench/external/acp/AcpHtmlEntry'

it('refreshes a bound HTML preview and the native handoff after external writes, preserving human input', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'guoling-acp-html-'))
  const host = new DocumentHostService(path.join(root, 'recovery'))
  const file = path.join(root, 'index.html'), runId = 'native-html'
  const observe = (id: string) => host.tools.executeOrdinary(runId, id, { name: 'view.observe', input: { path: 'index.html' } })
  const receive = async () => {
    const entry = await AcpHtmlEntry.begin(root, false)
    entry.observe('write', { kind: 'edit', status: 'completed', locations: [{ path: file }] })
    return entry.receive(host, runId, () => true)
  }
  host.tools.configureHostServices({ htmlActions: {
    async execute(_, document) {
      const { model, revision } = await host.registry.get(document.documentId).drain()
      expect(revision).toBe(document.revision)
      return { model, revision }
    },
    readResource: async () => { throw new Error('No images') },
  } })
  try {
    await host.tools.beginRun({ runId, actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: root } })
    await writeFile(file, '<h1>first</h1>')
    expect(await observe('first')).toMatchObject({ kind: 'read', data: { model: { source: '<h1>first</h1>' } } })
    const session = host.registry.findOpenFile(file)!, { documentId, epoch, revision } = session.read()
    await writeFile(file, '<h1>second</h1>')
    expect(await observe('revised')).toMatchObject({ kind: 'read', data: { revision: revision + 1, model: { source: '<h1>second</h1>' } } })
    await writeFile(file, '<h1>final</h1>')
    expect(await receive()).toMatchObject({ status: 'ready', documentId, revision: revision + 2 })
    expect(session.read()).toMatchObject({ epoch, dirty: false, model: { source: '<h1>final</h1>' } })
    const source = '<h1>human input</h1>'
    await writeFile(file, '<h1>external</h1>')
    const draft = { kind: 'source' as const, projectId: documentId, documentId, epoch, key: 'source', payload: source }
    await host.writeAuthoringDrafts(documentId, { advanced: [draft] })
    expect(await receive()).toMatchObject({ status: 'partial', text: expect.stringContaining('手工输入') })
    expect(await host.readAuthoringDrafts(documentId)).toMatchObject({ advanced: [draft] })
    expect(session.read().revision).toBe(revision + 2)
    await host.clearAuthoringDrafts(documentId)
    host.setDocumentInputPreparer(async id => {
      host.setDocumentInputPreparer(undefined)
      expect(id).toBe(documentId)
      await session.execute({ documentId, epoch, baseRevision: revision + 2, operationId: 'typing', actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
    })
    expect(await observe('typing')).toMatchObject({ kind: 'read', data: { model: { source } } })
    expect(await receive()).toMatchObject({ status: 'ready', documentId, text: expect.stringContaining('未保存') })
    expect(session.read()).toMatchObject({ epoch, dirty: true, model: { source } })
    expect(await readFile(file, 'utf8')).toBe('<h1>external</h1>')
  } finally {
    await host.tools.stop(runId)
    for (const doc of host.registry.list()) await host.operate({ type: 'close', documentId: doc.documentId, discardDirty: true })
    await rm(root, { recursive: true, force: true })
  }
})

it('routes relative, canonical absolute and target HTML observations to the same granted document', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'guoling-html-path-'))
  const host = new DocumentHostService(path.join(root, 'recovery'))
  try {
    await mkdir(path.join(root, 'one')); await mkdir(path.join(root, 'two'))
    const first = path.join(root, 'one', 'lesson.html'), second = path.join(root, 'two', 'lesson.html')
    await writeFile(first, '<h1>first</h1>'); await writeFile(second, '<h1>second</h1>')
    const context = { runId: 'paths', workspaceRoot: root, permission: 'workspace' as const }
    const observed: string[] = []
    host.tools.configureHostServices({ htmlActions: {
      execute: async (_run, document) => {
        observed.push(document.documentId)
        const snapshot = await host.registry.get(document.documentId).drain()
        expect(snapshot.revision).toEqual(document.revision)
        return { documentId: document.documentId, model: snapshot.model }
      },
      readResource: async () => { throw new Error('No image requested by this routing test') },
    } })
    await host.tools.beginRun({ runId: 'paths', actor: 'agent', documents: [],
      fileAccess: { permission: 'workspace', workspaceRoot: root } })
    const read = (id: string) => host.agentFiles.execute(context, 'file.read', { path: first }, id)
    expect(await read('first-read')).toMatchObject({ data: { text: '<h1>first</h1>' } })
    expect(observed).toHaveLength(0)
    expect(await host.tools.executeOrdinary('paths', 'first', { name: 'view.observe', input: { path: 'one/../one/lesson.html' } }))
      .toMatchObject({ kind: 'read', data: { model: { source: '<h1>first</h1>' } } })
    const [a] = await host.tools.currentDocumentFacts('paths')
    const source = '<h1>unsaved</h1>', session = host.registry.get(a!.documentId), current = session.read()
    expect(await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      actor: 'human', operationId: 'hand-edit', mutation: { type: 'command', command: { type: 'markdown.replace', source } } }))
      .toMatchObject({ status: 'applied' })
    expect(await read('read-edit')).toMatchObject({ data: { text: source, dirty: true } })
    const [live] = await host.tools.currentDocumentFacts('paths')
    for (const [index, input] of [{ path: first }, { target: live!.target }].entries())
      expect(await host.tools.executeOrdinary('paths', `observe-${index}`, { name: 'view.observe', input }))
        .toMatchObject({ kind: 'read', data: { documentId: a!.documentId, model: { source } } })
    expect(await host.tools.executeOrdinary('paths', 'observe-same-name', { name: 'view.observe', input: { path: 'two/lesson.html' } }))
      .toMatchObject({ kind: 'read', data: { model: { source: '<h1>second</h1>' } } })
    const b = host.registry.findOpenFile(second)!
    expect(b.documentId).not.toBe(a!.documentId)
    expect(observed).toEqual([a!.documentId, a!.documentId, a!.documentId, b.documentId])
    expect(session.read()).toMatchObject({ dirty: true, model: { source } })
    const patch = { path: first, oldText: '</h1>', newText: '</h1><p>Added</p>' }
    expect(await host.agentFiles.execute(context, 'file.patch', patch, host.tools.operationIdentity('paths', 'edit-after-preview')))
      .toMatchObject({ data: { status: 'applied', saved: false } })
    expect(session.read()).toMatchObject({ dirty: true, model: { source: source + '<p>Added</p>' } })
    const outside = await mkdtemp(path.join(tmpdir(), 'guoling-html-outside-'))
    try {
      const hidden = path.join(outside, 'private.html'); await writeFile(hidden, '<h1>ungranted</h1>')
      expect(await host.tools.executeOrdinary('paths', 'observe-ungranted', { name: 'view.observe', input: { path: hidden } })).toMatchObject({ kind: 'error' })
      expect(observed).toHaveLength(4)
    } finally { await rm(outside, { recursive: true, force: true }) }
  } finally {
    await host.tools.stop('paths').catch(() => {})
    for (const document of host.registry.list()) await host.operate({ type: 'close', documentId: document.documentId, discardDirty: true })
    await rm(root, { recursive: true, force: true })
  }
})
