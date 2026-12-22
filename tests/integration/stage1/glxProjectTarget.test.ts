// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'

const runId = 'multi-glx'
async function openPair(files: Record<string, Uint8Array> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'multi-glx-'))
  const host = new DocumentHostService(join(root, 'history'))
  onTestFinished(async () => {
    await host.tools.stop(runId)
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true })
  })
  const fileAccess = { workspaceRoot: root, permission: 'workspace' as const }
  await host.tools.beginRun({ runId, actor: 'agent', documents: [], fileAccess })
  async function open(title: string) {
    const path = join(root, title + '.glx')
    await writeFile(path, await createGlxBytes(createGlxModel({ title, files })))
    const { opened } = await host.agentFiles.execute({ runId, ...fileAccess }, 'file.read', { path }, 'open-' + title)
    const { target } = await host.tools.completeOpenedDocument(runId, opened!)
    return { path, target, documentId: opened!.documentId }
  }
  const a = await open('A'), b = await open('B')
  let i = 0
  return { a, b, tools: host.tools, execute: (name: string, input: object) =>
    host.tools.execute(runId, String(++i), { name, input }) }
}

it('does not edit or implicitly save B after reading A at the same page and revision', async () => {
  const { tools, execute, a, b } = await openPair()
  const read = (project: string) => execute('file.read', { source: 'project', section: 'deck', project })
  const deck = (title: string, revision: number) => ({ kind: 'read', data: { revision, content: { pages: [{ id: 'start', title }] } } })
  expect(await read(a.path)).toMatchObject(deck('A', 0))
  const edit = { operationId: 'title', expectedRevision: 0,
    operations: [{ op: 'page.update', pageId: 'start', patch: { title: '改 A' } }] }
  expect(await execute('project.edit', edit)).toMatchObject({ kind: 'error', code: 'target-required' })
  const call = { name: 'project.edit', input: { ...edit, project: a.target } }
  expect(await tools.effectTargets(runId, call)).toMatchObject([{ documentId: a.documentId }])
  const receipt = await execute(call.name, call.input)
  expect(receipt).toMatchObject({ kind: 'read', data: { status: 'applied', documentId: a.documentId, revision: 1 } })
  expect(await execute(call.name, call.input)).toEqual(receipt)
  expect(await execute(call.name, { ...edit, project: b.target })).toMatchObject({ code: 'operation-payload-mismatch' })
  expect(await read(a.documentId)).toMatchObject(deck('改 A', 1))
  expect(await read(b.target)).toMatchObject(deck('B', 0))
  await expect(tools.currentDeliveryDocument(runId)).rejects.toMatchObject({ code: 'target-required' })
  expect(await tools.currentDeliveryDocument(runId, a.target)).toMatchObject({ documentId: a.documentId, revision: 1 })
})

it('respects an explicit workflow binding and read-only handles even when another GLX is current', async () => {
  const { tools, a, b, execute } = await openPair()
  const { epoch, revision } = await tools.currentDeliveryDocument(runId, a.target)
  const expected = { documentId: a.documentId, epoch, revision }
  const readOnly = await tools.issueTarget(runId, a.documentId, { kind: 'document' }, { readOnly: true })
  const name = 'project.edit', input = { operationId: 'workflow', expectedRevision: revision,
    operations: [{ op: 'page.update', pageId: 'start', patch: { title: '改 A' } }] }
  expect(await execute(name, { ...input, project: readOnly })).toMatchObject({ code: 'not-authorized' })
  expect(await tools.execute(runId, 'wrong', { name, input: { ...input, project: b.target } }, expected))
    .toMatchObject({ code: 'stale-revision' })
  expect(await tools.effectTargets(runId, { name, input }, expected)).toMatchObject([{ documentId: a.documentId }])
  expect(await tools.execute(runId, 'right', { name, input }, expected))
    .toMatchObject({ kind: 'read', data: { status: 'applied', documentId: a.documentId } })
})

it('selects the owner of two equally named embedded workbooks for inspection and editing', async () => {
  const sheet = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '登记', rows: [[23]] }] })
  const { tools, a, b, execute } = await openPair({ 'book.xlsx': sheet.bytes })
  const path = 'project:book.xlsx'
  const inspect = (project: string) => execute('office.inspect', { path, project })
  const book = (value: number) => ({ kind: 'read', data: { inspection: { sheets: [{ cells: [{ cell: 'A1', value }] }] } } })
  expect(await execute('office.inspect', { path })).toMatchObject({ kind: 'error', code: 'target-required' })
  expect(await inspect(a.target)).toMatchObject(book(23))
  const content = { format: 'xlsx', edits: [{ sheet: '登记', cell: 'A1', value: 26 }] }
  const input = { project: a.target, path, content }
  expect(await tools.effectTargets(runId, { name: 'office.edit', input })).toMatchObject([{ documentId: a.documentId }])
  expect(await execute('office.edit', input)).toMatchObject({ kind: 'read', data: { documentId: a.documentId } })
  expect(await inspect(a.target)).toMatchObject(book(26))
  expect(await inspect(b.target)).toMatchObject(book(23))
})
