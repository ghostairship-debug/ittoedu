// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import type { ViewObservationCapture, ViewObservationSnapshot } from '../../src/shared/workbench/viewObservation'

it('stops every in-flight frozen capture and waits for its retirement without consulting or selecting the active preview', async () => {
  const project = createBlankCourseProjectV10('停止候选观察')
  const snapshot: ViewObservationSnapshot = { documentId: 'frozen-document', epoch: 'epoch', revision: 3,
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'frozen' }, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const signals: AbortSignal[] = [], retired: string[] = []
  const forbidden = vi.fn(async (): Promise<never> => { throw new Error('Frozen capture touched active document or preview') })
  const service = new ViewObservationService({ snapshot: forbidden, currentIdentity: forbidden,
    captureLive: forbidden, observeInteractive: forbidden, images: new ObservationImageStore(),
    captureIsolated: input => new Promise<ViewObservationCapture>((_resolve, reject) => {
      signals.push(input.signal!)
      input.signal!.addEventListener('abort', () => {
        retired.push(input.identity.locationId); reject(new Error('carrier stopped'))
      }, { once: true })
    }) })
  const locationId = project.rootIds[0]!
  const results = ['first', 'second'].map(requestId => service.observeFrozen({ runId: 'run', requestId, snapshot, locationId })
    .then(() => 'unexpected success', error => error.message as string))
  expect(signals).toHaveLength(2)
  await service.stopRun('run')
  expect(await Promise.all(results)).toEqual(['carrier stopped', 'carrier stopped'])
  expect(signals.every(signal => signal.aborted)).toBe(true)
  expect(retired).toEqual([locationId, locationId]); expect(forbidden).not.toHaveBeenCalled()
  await expect(service.observeFrozen({ runId: 'run', requestId: 'late', snapshot, locationId })).rejects.toThrow('观察已取消')
})
