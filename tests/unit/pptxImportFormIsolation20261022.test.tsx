import { afterEach, expect, it, vi } from 'vitest'
import { preparePptxCourseOffThread } from '../../src/renderer/project/pptxImportClient'
import { createCourseFromPptx } from '../../src/main/workbench/pptxImport/pptxCourseCreation'
import type { PptxImportBuildInput, PptxImportBuildResult } from '../../src/shared/workbench/pptxImport'
import { pptxImportFixture } from '../fixtures/pptxImport'
afterEach(() => vi.unstubAllGlobals())
const bytes = pptxImportFixture()
const result = (): PptxImportBuildResult => ({ mode: 'course', course: createCourseFromPptx(bytes, 'lesson.pptx', { width: 1280, height: 720 }) })

it('sends the original package to the isolated converter and stops listening on completion', async () => {
  const prepared = result(), controller = new AbortController()
  const build = vi.fn(async (_input: PptxImportBuildInput) => prepared), cancel = vi.fn()
  vi.stubGlobal('desktopAPI', { buildPptxImport: build, cancelPptxImport: cancel })
  await expect(preparePptxCourseOffThread(bytes, 'lesson.pptx', controller.signal)).resolves.toBe(prepared.course)
  expect(build).toHaveBeenCalledExactlyOnceWith({ mode: 'course', filename: 'lesson.pptx', bytes, requestId: expect.any(String) })
  controller.abort()
  expect(cancel).not.toHaveBeenCalled()
})

it('cancels only its own conversion and never accepts its late result', async () => {
  const pending: Array<(value: PptxImportBuildResult) => void> = []
  const build = vi.fn((_input: PptxImportBuildInput) => new Promise<PptxImportBuildResult>(resolve => pending.push(resolve)))
  const cancel = vi.fn(async () => true)
  vi.stubGlobal('desktopAPI', { buildPptxImport: build, cancelPptxImport: cancel })
  const controller = new AbortController()
  const first = preparePptxCourseOffThread(bytes, 'lesson.pptx', controller.signal)
  const second = preparePptxCourseOffThread(bytes, 'lesson.pptx')
  controller.abort()
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ requestId: build.mock.calls[0]![0].requestId })
  expect(build.mock.calls[1]![0].requestId).not.toBe(build.mock.calls[0]![0].requestId)
  pending[0]!(result())
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  const prepared = result()
  pending[1]!(prepared)
  await expect(second).resolves.toBe(prepared.course)
})
