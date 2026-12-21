// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxPptImportDialog } from '../../src/renderer/glx/GlxPptImportDialog'
import { createCourseFromPptx } from '../../src/main/workbench/pptxImport/pptxCourseCreation'
import type { PptxImportBuildInput, PptxImportBuildResult } from '../../src/shared/workbench/pptxImport'
import { pptxImportFixture } from '../fixtures/pptxImport'
const originalDesktopAPI = window.desktopAPI
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.desktopAPI = originalDesktopAPI })
const bytes = pptxImportFixture()
const result = (): PptxImportBuildResult => ({ mode: 'course', course: createCourseFromPptx(bytes, 'lesson.pptx', { width: 1280, height: 720 }) })
function file() { return { name: 'lesson.pptx', arrayBuffer: async () => Uint8Array.from(bytes).buffer } }
it('validates the frozen package in isolation and commits only the confirmed original', async () => {
  const build = vi.fn(async (_input: PptxImportBuildInput) => result())
  window.desktopAPI = { buildPptxImport: build, cancelPptxImport: vi.fn(async () => true) } as unknown as Window['desktopAPI']
  const commit = vi.fn(async () => undefined), close = vi.fn()
  render(<GlxPptImportDialog onImport={commit} onClose={close} />)
  fireEvent.change(screen.getByLabelText('选择 PPTX'), { target: { files: [file()] } })
  await screen.findByRole('button', { name: '确认导入完整原件' })
  expect(build.mock.calls[0]![0]).toMatchObject({ mode: 'course', filename: 'lesson.pptx' })
  expect(commit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '确认导入完整原件' }))
  await waitFor(() => expect(commit).toHaveBeenCalledWith('lesson.pptx', bytes))
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
})
it('sends real request cancellation and ignores a late result after cancel or unmount', async () => {
  const pending: Array<(value: PptxImportBuildResult) => void> = []
  const build = vi.fn((_input: PptxImportBuildInput) => new Promise<PptxImportBuildResult>(resolve => pending.push(resolve))), cancel = vi.fn(async () => true), commit = vi.fn(async () => undefined)
  window.desktopAPI = { buildPptxImport: build, cancelPptxImport: cancel } as unknown as Window['desktopAPI']
  const view = render(<GlxPptImportDialog onImport={commit} onClose={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('选择 PPTX'), { target: { files: [file()] } })
  await screen.findByRole('button', { name: '取消读取' }); await waitFor(() => expect(build).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole('button', { name: '取消读取' }))
  expect(cancel).toHaveBeenCalledWith({ requestId: build.mock.calls[0]![0].requestId })
  await act(async () => pending[0]!(result()))
  expect(screen.queryByRole('button', { name: '确认导入完整原件' })).toBeNull(); expect(commit).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('选择 PPTX'), { target: { files: [file()] } })
  await waitFor(() => expect(build).toHaveBeenCalledTimes(2)); view.unmount()
  expect(cancel).toHaveBeenCalledWith({ requestId: build.mock.calls[1]![0].requestId })
  await act(async () => pending[1]!(result())); expect(commit).not.toHaveBeenCalled()
})
