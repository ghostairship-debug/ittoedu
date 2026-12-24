// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { mediaDeliveries } from '../helpers/glxMediaResources'

const run = 'assembly-owner'
const call = { name: 'file.save', input: { source: 'delegate-plan@report.md', destination: 'out/document.pdf' } }
const text = JSON.stringify({ detail: '全文'.repeat(11000), marker: 'sealed-plan' })
const output = Buffer.from('%PDF-1.7\nprivate-assembly-output')

async function fixture(permission: 'ask' | 'workspace' | 'read-only' = 'workspace') {
  const root = await mkdtemp(join(tmpdir(), 'workflow-assembly-'))
  const host = new DocumentHostService(join(root, 'documents'))
  const tools = host.tools
  onTestFinished(async () => {
    await tools.stop(run)
    await rm(root, { recursive: true, force: true })
  })
  const readArtifact = vi.fn(async (runId: string, job: string, name: string) => {
    if (runId !== run || job !== 'delegate-plan' || name !== 'report.md') throw new Error('unauthorized artifact')
    const bytes = Buffer.from(text)
    return { bytes, artifact: { name, byteLength: bytes.byteLength, digest: 'fixture' }, candidateComplete: true }
  })
  const deliver = vi.spyOn(host.artifactDeliveries, 'deliver')
  tools.configureHostServices({
    delegation: { availability: () => ({ ready: false, reason: 'offline' }), readArtifact,
      startManaged: async () => { throw new Error('unexpected job') },
      cancel: async () => { throw new Error('unexpected job') }, cancelRun: async () => {} },
    artifacts: { ...mediaDeliveries(host)!,
      save: ({ grant, operationId, source, bytes, prepareParent, approvedPaths, assertActive }) =>
        host.artifactDeliveries.deliver({ runId: grant.runId, operationId, workspaceRoot: root, permission,
          destination: source.destination, ...artifactDeliverySource(source), bytes, prepareParent,
          approvedTargetPath: approvedPaths?.[0], assertActive }) },
  })
  await tools.beginRun({ runId: run, actor: 'agent', documents: [], fileAccess: { permission, workspaceRoot: root } })
  return { tools, readArtifact, deliver, target: join(root, call.input.destination) }
}

it('assembles the complete sealed text once and returns only the existing approved file receipt', async () => {
  const { tools, readArtifact, deliver, target } = await fixture('ask')
  const scope = await tools.preflightArtifactSave(run, call.input)
  expect(scope).toMatchObject({ path: target, approvalRequired: true })
  expect(readArtifact).not.toHaveBeenCalled()
  tools.authorizeOperationPaths(run, 'publish', [scope.path])
  const assemble = vi.fn(async (plan: string) => {
    expect(JSON.parse(plan).marker).toBe('sealed-plan')
    return output
  })
  const save = () => tools.executeWorkflowAssemblySave(run, 'publish', call, assemble)
  const [result, concurrent] = await Promise.all([save(), save()])
  expect(result).toMatchObject({ kind: 'read', data: { status: 'written', sourceId: call.input.source,
    sourceKind: 'delegation', path: target, byteLength: output.byteLength } })
  expect(JSON.stringify(result)).not.toMatch(/sealed-plan|private-assembly-output|"bytes"/)
  expect(concurrent).toEqual(result)
  expect(await save()).toEqual(result)
  expect(readArtifact).toHaveBeenCalledOnce()
  expect(assemble).toHaveBeenCalledOnce()
  expect(deliver).toHaveBeenCalledOnce()
  expect(await readFile(target)).toEqual(output)
})

it('rejects public injection, unauthorized sources, partial plans and failed assembly without writing raw text', async () => {
  const { tools, readArtifact, deliver } = await fixture()
  const assemble = vi.fn(async () => output)
  const input = call.input
  expect(await tools.execute(run, 'inject', { ...call, input: { ...input, assemble: true } })).toMatchObject({ kind: 'error' })
  for (const source of ['compute-other@report.md', 'delegate-other@report.md'])
    expect(await tools.executeWorkflowAssemblySave(run, source, { ...call, input: { ...input, source } }, assemble))
      .toMatchObject({ kind: 'error' })
  readArtifact.mockResolvedValueOnce({ bytes: Buffer.from('{}'), candidateComplete: false,
    artifact: { name: 'report.md', byteLength: 2, digest: 'fixture' } })
  expect(await tools.executeWorkflowAssemblySave(run, 'partial', call, assemble)).toMatchObject({ kind: 'error' })
  expect(assemble).not.toHaveBeenCalled()
  expect(await tools.executeWorkflowAssemblySave(run, 'invalid', call, async () => { throw new Error('invalid plan') }))
    .toMatchObject({ kind: 'error' })
  expect(deliver).not.toHaveBeenCalled()
})

it('does not read a plan on a read-only run', async () => {
  const { tools, readArtifact } = await fixture('read-only')
  expect(await tools.executeWorkflowAssemblySave(run, 'readonly', call, async () => output)).toMatchObject({ kind: 'error' })
  expect(readArtifact).not.toHaveBeenCalled()
})

it('honors missing approval and cancellation during assembly', async () => {
  const { tools, target } = await fixture('ask')
  expect(await tools.executeWorkflowAssemblySave(run, 'unapproved', call, async () => output)).toMatchObject({ kind: 'error' })
  tools.authorizeOperationPaths(run, 'cancel', [target])
  expect(await tools.executeWorkflowAssemblySave(run, 'cancel', call, async () => {
    await tools.stop(run)
    return output
  })).toMatchObject({ kind: 'error' })
  await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
})
