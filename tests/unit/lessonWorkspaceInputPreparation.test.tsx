import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LessonWorkspaceHost } from '../../src/renderer/app/LessonWorkspaceHost'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'

vi.mock('../../src/renderer/lessonWorkspace/LessonWorkspaceShell', () => ({ LessonWorkspaceShell: () => null }))
vi.mock('../../src/renderer/lessonMaterials/LessonMaterialBrowser', () => ({ LessonMaterialBrowser: () => null }))
vi.mock('../../src/renderer/workbench/ExecutionAssistant', () => ({ ExecutionAssistant: () => null }))
vi.mock('../../src/renderer/workbench/WorkspaceRecoveryPanel', () => ({ WorkspaceRecoveryPanel: () => null }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('prepares only Renderer-owned GLX input before reading, and directly reads a new Main-only session', async () => {
  const document = (documentId: string): DocumentSnapshot => ({ documentId, epoch: 'epoch', revision: 0,
    model: createGlxModel({ title: documentId }), binding: { kind: 'untitled', suggestedName: documentId },
    dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 })
  const mounted = document('mounted'), created = document('created')
  const read = vi.fn(async (id: string) => {
    if (id === mounted.documentId) return mounted
    if (id === created.documentId) return created
    throw new Error('文档已关闭')
  })
  vi.stubGlobal('desktopAPI', { documents: { read, subscribe: () => () => {} } })
  let acknowledge!: () => void
  const pending = new Promise<void>(resolve => { acknowledge = resolve })
  const prepare = vi.fn(async (ids?: readonly string[]) => {
    if (!ids?.every(id => id === mounted.documentId)) throw new Error('保全输入时文档已关闭')
    await pending
    mounted.revision = 1
  })
  render(<LessonWorkspaceHost />)
  const flush = () => prepare([mounted.documentId])
  const detach = workbenchSelection.register(mounted.documentId, async () => { await flush(); return read(mounted.documentId) }, flush)
  const prepared = workbenchSelection.prepare(mounted.documentId)
  expect(prepare).toHaveBeenCalledWith([mounted.documentId])
  expect(read).not.toHaveBeenCalled()
  await expect(workbenchSelection.prepare(created.documentId)).resolves.toBe(created)
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(read).not.toHaveBeenCalledWith(mounted.documentId)
  acknowledge()
  await expect(prepared).resolves.toMatchObject({ documentId: mounted.documentId, revision: 1 })
  read.mockClear()
  await workbenchSelection.flushInput(mounted.documentId)
  expect(prepare).toHaveBeenCalledTimes(2)
  expect(read).not.toHaveBeenCalled()

  // After its tab unmounts the host owns the latest snapshot directly.
  detach()
  await expect(workbenchSelection.prepare(mounted.documentId)).resolves.toBe(mounted)
  expect(prepare).toHaveBeenCalledTimes(2)
  const unregister = workbenchSelection.register(created.documentId, async () => { throw new Error('输入尚未提交') })
  read.mockClear()
  await expect(workbenchSelection.prepare(created.documentId)).rejects.toThrow('输入尚未提交')
  await expect(workbenchSelection.flushInput(created.documentId)).rejects.toThrow('输入尚未提交')
  expect(read).not.toHaveBeenCalled()
  unregister()
  await expect(workbenchSelection.prepare('closed')).rejects.toThrow('文档已关闭')
})
