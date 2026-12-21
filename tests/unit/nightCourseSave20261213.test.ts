// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { projectionRecoveryFixture } from '../helpers/projectionRecoveryFixture'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { saveDocumentWithDialog } from '../../src/main/workbench/documentSaveDialog'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() }, dialog: {} }))

it('saves pending input and never replaces later edits with a delayed save reply', async () => {
  const { host, projection, snapshot, filename } = await projectionRecoveryFixture()
  const update = projection.edit({ type: 'markdown.replace', source: '已保存' })
  await projection.drain()
  const saved = await host.saveToPath(snapshot.documentId)
  await update
  await projection.edit({ type: 'markdown.replace', source: '继续编辑' })
  projection.acceptSaveResult(saved)
  expect(await fs.readFile(filename, 'utf8')).toBe('已保存')
  expect(projection.read().committed).toMatchObject({ model: { source: '继续编辑' }, revision: saved.revision + 1, dirty: true })
})

it('does not reattach a closed view when its successful save reply arrives late', async () => {
  const { host, projection, snapshot, api } = await projectionRecoveryFixture()
  const saved = await host.saveToPath(snapshot.documentId)
  await api.close(snapshot.documentId, false)
  const subscribe = vi.spyOn(api, 'subscribe')
  projection.acceptSaveResult(saved)
  expect(projection.read().connected).toBe(false)
  expect(subscribe).not.toHaveBeenCalled()
})

it('reads only the document identity for an existing save path and reports the captured project', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-save-head-'))
  try {
    const host = new DocumentHostService(path.join(dir, 'journal'))
    const project = createGlxModel({ title: '随堂练习' })
    const first = await host.createGlx(project)
    const filename = path.join(dir, '练习.glx')
    await host.saveToPath(first.documentId, filename)
    const session = host.registry.get(first.documentId)
    const reads = vi.spyOn(session, 'read')
    const events = vi.fn()
    const unsubscribe = host.subscribeSaves(events)
    try {
      const result = await saveDocumentWithDialog({} as BrowserWindow, host, first.documentId)
      expect(result?.dirty).toBe(false)
      expect(events).toHaveBeenCalledWith(expect.objectContaining({ status: 'saved',
        savedBinding: expect.objectContaining({ projectId: JSON.parse(project.source).projectId, savedRevision: first.revision }) }))
      // One snapshot for serialization and one for the caller. The path lookup
      // and synchronous progress observer need neither model nor asset bytes.
      expect(reads.mock.calls.length).toBeLessThanOrEqual(2)
    } finally { unsubscribe() }
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})
