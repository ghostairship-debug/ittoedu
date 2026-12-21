// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import type { DurableDocumentState } from '../../src/shared/workbench/document'
import { createDocumentJournalCheckpoint } from '../../src/main/workbench/documentArchiveWorker'
import { DocumentJournalDecoder } from '../../src/main/workbench/documentJournalCodec'
import { JOURNAL_HEADER_SIZE } from '../../src/main/workbench/documentJournalRecord'

function checkpoint(bytes: Uint8Array): DurableDocumentState {
  return { schemaVersion: 3, disposition: 'active', documentId: 'worker', epoch: 'epoch',
    sequence: 0, revision: 0, savedRevision: null, binding: { kind: 'untitled', suggestedName: 'draft.glx' },
    model: createGlxModel({ title: 'Worker checkpoint', files: { 'assets/raw.bin': bytes } }),
    past: [], future: [], operations: [], stoppedRuns: [] }
}

describe('fixed input document journal worker', () => {
  it('encodes GLX source history outside Main and retains shared bytes', async () => {
    const bytes = new Uint8Array(512 * 1024).fill(7), input = checkpoint(bytes)
    let ticks = 0
    const timer = setInterval(() => { ticks++ }, 1)
    let record: Uint8Array
    try { record = await createDocumentJournalCheckpoint(input) } finally { clearInterval(timer) }
    expect(ticks).toBeGreaterThan(0)
    expect(bytes.byteLength).toBe(512 * 1024)
    const buffer = Buffer.from(record)
    const decoded = new DocumentJournalDecoder().decode(buffer.subarray(JOURNAL_HEADER_SIZE, JOURNAL_HEADER_SIZE + buffer.readUInt32BE(8)))
    if (decoded.type !== 'checkpoint') throw new Error('expected checkpoint')
    expect(decoded.value.model.source).toBe(input.model.source)
    expect(decoded.value.model.resources.glx).toEqual({ media: {} })
    expect(Buffer.from(decoded.value.model.resources.assets['assets/raw.bin']!).equals(bytes)).toBe(true)
  })

  it('cancels only its own checkpoint without detaching a shared input', async () => {
    const bytes = new Uint8Array(512 * 1024).fill(3)
    const controller = new AbortController()
    const work = createDocumentJournalCheckpoint(checkpoint(bytes), controller.signal)
    controller.abort()
    await expect(work).rejects.toMatchObject({ name: 'AbortError' })
    expect(bytes.byteLength).toBe(512 * 1024)
    expect(bytes[0]).toBe(3)
  })
})
