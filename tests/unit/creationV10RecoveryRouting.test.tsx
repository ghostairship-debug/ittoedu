import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { applyProjectEditToSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import type { RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import { useDocumentTabsController, type DocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { WorkspaceRecoveryPanel } from '../../src/renderer/workbench/WorkspaceRecoveryPanel'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'

it('opens a durable GLX recovery in the document tabs and preserves its saved file and undo history', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'creation-glx-recovery-'))
  vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer.prototype).constructor)
  const journal = path.join(directory, 'journal')
  const original = createMarkdownTestHost(journal), restarted = createMarkdownTestHost(journal)
  try {
    const draft = await original.host.createGlx(createGlxModel({ title: '磁盘原稿' }))
    const filename = path.join(directory, '恢复课件.glx')
    const saved = await original.host.saveGlx(draft.documentId, filename)
    expect(saved).toMatchObject({ revision: 0, dirty: false })
    const session = original.host.registry.get(draft.documentId)
    await applyProjectEditToSession(session, { operationId: 'unsaved-page-title', expectedRevision: 0,
      operations: [{ op: 'page.update', pageId: 'start', patch: { title: '恢复后的正式内容' } }],
    }, { actor: 'human' })
    expect(session.read()).toMatchObject({ revision: 1, undoDepth: 1, dirty: true })
    await session.glx!.close(false)
    const restore = vi.spyOn(restarted.documents, 'restore')
    const save = vi.spyOn(restarted.documents, 'save')
    const unavailable = async (): Promise<never> => { throw new Error('The course must not enter the legacy document file editor') }
    const port: RecoverableDocumentFilePort = { documents: restarted.documents,
      openDocument: unavailable, saveDocument: unavailable, watchDocument: () => () => {} }
    let tabs!: DocumentTabsController
    function RecoveryWorkspace() {
      tabs = useDocumentTabsController({ documentPort: port })
      return <WorkspaceRecoveryPanel api={restarted.documents} onRestored={tabs.focusDocument} />
    }
    render(<RecoveryWorkspace />)
    fireEvent.click(await screen.findByRole('button', { name: '恢复稿（1）' }))
    const row = (await screen.findByText('恢复课件.glx')).closest('li')!
    expect(within(row).getByText('果铃工程 · 尚未恢复')).toBeTruthy()
    fireEvent.click(within(row).getByRole('button', { name: '恢复并打开' }))
    await waitFor(() => {
      expect(tabs.activeTab).toBe(draft.documentId)
      expect(tabs.tabs.find(tab => tab.id === tabs.activeTab)?.glx).toBe(true)
    })
    expect(restore).toHaveBeenCalledExactlyOnceWith(draft.documentId)
    expect(tabs.tabs.filter(tab => tab.documentId === draft.documentId)).toEqual([
      expect.objectContaining({ kind: 'document', glx: true, path: filename, dirty: true }),
    ])
    const restored = restarted.host.registry.get(draft.documentId)
    const title = () => modelToProjectData(restored.read().model).deck.pages[0].title
    expect(restored.read()).toMatchObject({ revision: 1, undoDepth: 1, dirty: true })
    expect(title()).toBe('恢复后的正式内容')
    await act(async () => {
      await restored.execute({ documentId: draft.documentId, epoch: restored.readIdentity().epoch, baseRevision: 1,
        operationId: 'undo', actor: 'human', mutation: { type: 'undo' } })
    })
    expect(title()).toBe('磁盘原稿')
    expect(save).not.toHaveBeenCalled()
    expect(modelToProjectData(await readGlxModel(filename)).deck.pages[0].title).toBe('磁盘原稿')
  } finally {
    cleanup()
    await closeTestDocuments(restarted.host)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await rm(directory, { recursive: true, force: true })
  }
})
