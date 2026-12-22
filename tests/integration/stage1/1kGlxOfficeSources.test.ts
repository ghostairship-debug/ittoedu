// @vitest-environment node
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { computeArtifactSource } from '../../../src/core/tools/HostArtifactTools'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { testDocumentHosts } from '../../helpers/closeTestDocuments'

it('creates Office originals and copies an authorized workbook into the editable project history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'glx-originals-')), workspaceRoot = join(root, 'workspace')
  const hosts = testDocumentHosts()
  const host = hosts.track(new DocumentHostService(join(root, 'documents')))
  const runId = 'create-originals'
  onTestFinished(async () => {
    await host.tools.stop(runId)
    await hosts.close()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(workspaceRoot)
  const { bytes } = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '库存', rows: [[37]] }] })
  host.tools.configureHostServices({ compute: {
    async start() { throw new Error('unexpected job start') },
    async cancel() { throw new Error('unexpected job cancel') },
    async cancelRun() {},
    async readArtifact(run, job, name) {
      if (run !== runId || job !== 'compute-stock' || name !== '库存.xlsx') throw new Error('unauthorized job')
      return { artifact: { name, byteLength: bytes.byteLength, digest: 'fixture', mimeType: 'application/octet-stream' }, bytes }
    },
  } })
  await writeFile(join(workspaceRoot, 'data.xlsx'), bytes)
  await writeFile(join(root, 'outside.xlsx'), bytes)
  const { documentId, epoch } = await host.createGlx(createGlxModel({ title: '新稿' }))
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { workspaceRoot, permission: 'workspace' } })
  let i = 0
  const run = (name: string, input: object) => host.tools.execute(runId, 'call-' + ++i, { name, input })
  const add = (path: string, from?: string) => run('file.write', { source: 'project', path, mode: 'create', ...(from && { from }) })
  const session = host.registry.get(documentId)
  expect(await add('data.xlsx', '../outside.xlsx')).toMatchObject({ kind: 'error' })
  expect(session.readIdentity().revision).toBe(0)
  for (const format of ['xlsx', 'docx', 'pptx']) {
    const path = 'files/blank.' + format
    expect(await add(path)).toMatchObject({ kind: 'read', data: { path, documentId, status: 'applied' } })
    expect(await run('office.inspect', { path: 'project:' + path })).toMatchObject({ kind: 'read', data: { inspection: { format } } })
  }
  const path = 'tables/data.xlsx'
  expect(await add(path, 'data.xlsx')).toMatchObject({ kind: 'read', data: { revision: 4 } })
  expect(await add(path)).toMatchObject({ kind: 'error', code: 'already-exists' })
  await unlink(join(workspaceRoot, 'data.xlsx'))
  const check = { kind: 'read', data: { inspection: { sheets: [{ name: '库存', cells: [{ cell: 'A1', value: 37 }] }] } } }
  expect(await run('office.inspect', { path: 'project:' + path })).toMatchObject(check)
  const history = (type: 'undo' | 'redo') => session.execute({ documentId, epoch, baseRevision: session.readIdentity().revision,
    operationId: type, actor: 'human', mutation: { type } })
  await history('undo')
  expect(modelToProjectData(session.read().model).files[path]).toBeUndefined()
  await history('redo')
  const computed = 'tables/computed.xlsx'
  expect(await add(computed, computeArtifactSource('compute-other', '库存.xlsx'))).toMatchObject({ kind: 'error' })
  expect(await add(computed, computeArtifactSource('compute-stock', '库存.xlsx'))).toMatchObject({ kind: 'read' })
  expect(await run('office.inspect', { path: 'project:' + computed })).toMatchObject(check)
  const filename = join(workspaceRoot, 'complete.glx')
  await host.saveGlx(documentId, filename)
  const cold = hosts.track(new DocumentHostService(join(root, 'cold')))
  const opened = await cold.open(filename)
  expect(Object.keys(modelToProjectData(opened.model).files)).toEqual(expect.arrayContaining([
    'files/blank.xlsx', 'files/blank.docx', 'files/blank.pptx', path, computed,
  ]))
  await cold.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }] })
  try { expect(await cold.tools.execute(runId, 'read', { name: 'office.inspect', input: { path: 'project:' + path } })).toMatchObject(check) }
  finally { await cold.tools.stop(runId) }
})
