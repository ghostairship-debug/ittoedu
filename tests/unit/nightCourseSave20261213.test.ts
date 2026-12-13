// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createV10StoreHost, deferred } from '../helpers/courseV10StoreHost'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { saveDocumentWithDialog } from '../../src/main/workbench/documentSaveDialog'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() }, dialog: {} }))

it('saves pending input and never replaces later edits with a delayed save reply', async () => {
  const project = createBlankCourseProjectV10('原稿')
  const bytes = new Uint8Array(1024 * 1024)
  bytes[0] = 7
  project.assets.clip = { id: 'clip', kind: 'video', filename: 'clip.mp4', mimeType: 'video/mp4',
    path: 'assets/clip.mp4', byteLength: bytes.length, width: 640, height: 480 }
  const h = await createV10StoreHost(project, { assets: { clip: bytes }, components: {} })
  const held = deferred(), written = deferred()
  const save = h.api.saveWithDialog.bind(h.api)
  h.api.saveWithDialog = async (...args) => {
    const snapshot = await save(...args)
    written.resolve()
    await held.promise
    return snapshot
  }
  try {
    const reads = vi.spyOn(h.api, 'read')
    const updating = h.bridge.edit([{ type: 'project.title.set', title: '已保存' }])
    const saving = h.bridge.save()
    await updating
    await written.promise
    await h.bridge.edit([{ type: 'project.title.set', title: '继续编辑' }])
    held.resolve()
    expect(await saving).toBe(true)
    const disk = h.driver.load(h.disk.get('saved.glx')!)
    expect(disk).toMatchObject({ kind: 'course-v10', project: { title: '已保存' } })
    expect(disk.resources.assets.clip[0]).toBe(7)
    expect(h.bridge.read().project?.title).toBe('继续编辑')
    expect(h.bridge.read().documents[0].dirty).toBe(true)
    expect(reads).not.toHaveBeenCalled()
  } finally { held.resolve(); h.bridge.dispose() }
})

it('does not subscribe to a closed course when its successful save reply arrives late', async () => {
  const h = await createV10StoreHost(createBlankCourseProjectV10('保存后关页'))
  const listen = vi.spyOn(h.api, 'subscribe')
  const save = h.api.saveWithDialog.bind(h.api)
  h.api.saveWithDialog = async (...args) => {
    const snapshot = await save(...args)
    await h.api.close(h.first.documentId, false)
    return snapshot
  }
  try {
    expect(await h.bridge.save()).toBe(true)
    expect(h.bridge.read().documents).toHaveLength(0)
    expect(listen).not.toHaveBeenCalled()
  } finally { h.bridge.dispose() }
})

it('reads only the document identity for an existing save path and reports the captured project', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-save-head-'))
  try {
    const host = new DocumentHostService(path.join(dir, 'journal'))
    const project = createBlankCourseProjectV10('随堂练习')
    const first = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, '练习.glx')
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
        savedBinding: expect.objectContaining({ projectId: project.id, savedRevision: first.revision }) }))
      // One snapshot for serialization and one for the caller. The path lookup
      // and synchronous progress observer need neither model nor asset bytes.
      expect(reads.mock.calls.length).toBeLessThanOrEqual(2)
    } finally { unsubscribe() }
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})
