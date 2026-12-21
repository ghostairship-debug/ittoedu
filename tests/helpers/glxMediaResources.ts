import { randomUUID } from 'node:crypto'
import { expect } from 'vitest'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { insertGlxFile } from '../../src/main/workbench/glx/GlxInsert'
import { requireWorkspaceRoot } from './workspaceGrant'

/** Fixed one-second mono PCM fixture. This is test audio, never claimed as generated speech. */
export function wavFixture(): Uint8Array {
  const bytes = Buffer.alloc(44 + 16_000)
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8_000, 24); bytes.writeUInt32LE(16_000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(16_000, 40)
  for (let index = 0; index < 8_000; index++) bytes.writeInt16LE(Math.round(Math.sin(index * Math.PI * 2 * 440 / 8_000) * 2_000), 44 + index * 2)
  return new Uint8Array(bytes)
}

export function mediaDeliveries(host: DocumentHostService): HostToolServices['artifacts'] {
  return {
    lookup: (runId, operationId) => host.artifactDeliveries.lookup(operationId, runId),
    preflight: ({ grant, destination, prepareParent }) => host.artifactDeliveries.preflight({
      workspaceRoot: requireWorkspaceRoot(grant.fileAccess), permission: grant.fileAccess!.permission, destination, prepareParent,
    }),
    save: ({ grant, operationId, source, bytes, prepareParent, assertActive }) => host.artifactDeliveries.deliver({
      runId: grant.runId, operationId, workspaceRoot: requireWorkspaceRoot(grant.fileAccess), permission: grant.fileAccess!.permission,
      destination: source.destination, ...artifactDeliverySource(source), bytes, prepareParent, assertActive,
    }),
  }
}

// Exercise the two public actions separately. Saving a resource never authorizes a document edit.
export async function saveAndInsertImage(host: DocumentHostService, runId: string, documentId: string, source: string, destination: string) {
  const session = host.registry.get(documentId)
  const initial = session.read()
  const receipt = await host.tools.execute(runId, randomUUID(), { name: 'file.save', input: { source, destination } })
  expect(receipt).toMatchObject({ kind: 'read', data: { status: 'written', sourceKind: 'image', sourceId: source } })
  expect(session.read()).toEqual(initial)
  if (receipt.kind !== 'read') throw new Error('Expected a file delivery')
  const { path } = receipt.data as { path: string }
  const snapshot = await insertGlxFile(session, path, {
    epoch: initial.epoch, baseRevision: initial.revision, pageId: modelToProjectData(initial.model).deck.pages[0]!.id,
  })
  expect(snapshot.undoDepth).toBe(initial.undoDepth + 1)
  return snapshot
}
