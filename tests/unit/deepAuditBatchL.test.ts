import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import { HtmlActionService } from '../../src/main/workbench/observation/HtmlActionService'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ViewObservationSnapshot } from '../../src/shared/workbench/viewObservation'

vi.mock('../../src/main/workbench/localProjectProcess', () => ({
  startProjectProcess: vi.fn(),
}))

const PNG_1X1 = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10,
  0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
  0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 240, 31, 0, 5, 0, 1, 255, 137, 153, 61, 29,
  0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
])

function glxSnapshot(): ViewObservationSnapshot {
  const model = createGlxModel({ title: 'Batch L' })
  return {
    documentId: 'doc-l',
    epoch: 'epoch-1',
    revision: 1,
    dirty: false,
    binding: { kind: 'untitled', suggestedName: 'batch-l.glx' },
    model,
    history: { undoDepth: 0, redoDepth: 0 },
  } as unknown as ViewObservationSnapshot
}

describe('deepAuditBatchL', () => {
  it('discards unreturned raw image in ViewObservationService.observe when assertCurrent fails after images.put', async () => {
    const snap = glxSnapshot()
    const project = modelToProjectData(snap.model)
    const locationId = project.deck.pages[0]!.id
    const images = new ObservationImageStore()
    const discard = vi.spyOn(images, 'discard')
    let checks = 0
    const service = new ViewObservationService({
      snapshot: async () => snap as DocumentSnapshot,
      currentIdentity: async () => {
        checks++
        return {
          documentId: snap.documentId,
          epoch: snap.epoch,
          revision: checks === 1 ? snap.revision : snap.revision + 1,
          kind: 'text' as const,
        }
      },
      captureIsolated: async ({ identity }) => ({
        identity,
        png: PNG_1X1,
        width: 1,
        height: 1,
        structure: [],
        diagnostics: [],
      }),
      images,
    })
    try {
      await expect(service.observe({
        runId: 'run-l-1',
        requestId: 'req-l-1',
        documentId: snap.documentId,
        epoch: snap.epoch,
        revision: snap.revision,
        projectId: JSON.parse(snap.model.source).projectId,
        locationId,
      })).rejects.toThrow('观察目标已改变')
      expect(discard).toHaveBeenCalledTimes(1)
      expect(discard.mock.calls[0]![0]).toBe('run-l-1')
    } finally {
      await images.clearRun('run-l-1')
    }
  })

  it('releases published context if validation, frameToken, or onDiagnostic fails before session registration', async () => {
    const snap = glxSnapshot()
    const project = modelToProjectData(snap.model)
    const identity = {
      documentId: snap.documentId,
      epoch: snap.epoch,
      revision: snap.revision,
      projectId: JSON.parse(snap.model.source).projectId,
      locationId: project.deck.pages[0]!.id,
      stateId: null,
    }
    const releaseContext = vi.fn()
    const badContext = {
      runId: 'wrong-run',
      identity,
      webContentsId: 1,
    } as never
    const goodContext = {
      runId: 'run-l-2',
      identity,
      webContentsId: 1,
    } as never
    const images = new ObservationImageStore()
    let step = 0
    const actions = new HtmlActionService({
      images,
      preview: {
        automationContext: async () => { throw new Error('unused') },
        automationContextForDocument: async () => { throw new Error('unused') },
      },
      published: {
        contextForTarget: async () => {
          step++
          return step === 1 ? badContext : goodContext
        },
        currentContext: async ctx => ctx,
        readState: async () => { throw new Error('unused') },
        releaseContext,
      },
      frames: {
        frameToken: async () => {
          if (step === 2) throw new Error('frameToken failed')
          return 'frame-1'
        },
        onDiagnostic: () => { throw new Error('onDiagnostic failed') },
        readPage: async () => { throw new Error('unused') },
        act: async () => { throw new Error('unused') },
        capture: async () => { throw new Error('unused') },
        inspect: async () => { throw new Error('unused') },
      } as never,
    })
    try {
      await expect(actions.observePublished('run-l-2', { identity, snapshot: snap })).rejects.toThrow('不符')
      await expect(actions.observePublished('run-l-2', { identity, snapshot: snap })).rejects.toThrow('frameToken failed')
      await expect(actions.observePublished('run-l-2', { identity, snapshot: snap })).rejects.toThrow('onDiagnostic failed')
      expect(releaseContext).toHaveBeenCalledTimes(3)
      expect(releaseContext).toHaveBeenNthCalledWith(1, badContext)
      expect(releaseContext).toHaveBeenNthCalledWith(2, goodContext)
      expect(releaseContext).toHaveBeenNthCalledWith(3, goodContext)
    } finally {
      actions.dispose()
      await images.clearRun('run-l-2')
    }
  })

  it('removes abort listener when Vite process fails to spawn', async () => {
    const { startProjectProcess } = await import('../../src/main/workbench/localProjectProcess')
    const { runViteBuild } = await import('../../src/main/workbench/htmlImport/localViteBuild')
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    })
    vi.mocked(startProjectProcess).mockReturnValue({ child: child as never, closed: Promise.resolve(), stop: async () => {} })
    const controller = new AbortController()
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener')
    const promise = runViteBuild('D:/nonexistent', 'D:/out', controller.signal, true)
    child.emit('error', new Error('ENOENT'))
    await expect(promise).rejects.toThrow('无法启动 node')
    expect(removeSpy).toHaveBeenCalledTimes(1)
  })
})
