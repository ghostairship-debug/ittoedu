import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ImageGeneration, type ImageGenerationProps } from '../../src/renderer/editing/media/ImageGeneration'
import type { ImageEditorRequest } from '../../src/shared/workbench/imageResultsDesktop'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const candidate = { bytes: Uint8Array.of(9), mimeType: 'image/png' }
const result = { runId: 'run', job: { jobId: 'job', stopped: false,
  resources: [{ resourceId: 'resource', width: 140, height: 70 }] } }
function setup() {
  const image = Uint8Array.of(1), mask = Uint8Array.of(2)
  const snapshot = vi.fn(async () => ({ image, mask, width: 100, height: 50 }))
  const props: ImageGenerationProps = { documentId: 'doc', label: '插图', version: 'revision-1',
    snapshot, onApply: vi.fn(), onReady: vi.fn(), context: '课堂探究' }
  const role = { connectionId: 'route', model: 'fixture' }
  const fromEditor = vi.fn(async (_: ImageEditorRequest) => result), exportBinary = vi.fn()
  vi.stubGlobal('URL', class extends URL { static createObjectURL = vi.fn(() => 'blob:image'); static revokeObjectURL = vi.fn() })
  vi.stubGlobal('desktopAPI', {
    executionSettings: { read: async () => ({
      profile: { roles: { imageGenerate: role, imageEdit: role } },
      connections: [{ connection: { id: 'route', revision: 3, billing: { kind: 'subscription' } } }],
    }) },
    execution: {
      workspace: async () => ({ workspace: { workspaceId: 'workspace' } }),
      createConversation: async () => ({ conversationId: 'element' }),
    },
    imageResults: { fromEditor, preview: async () => candidate, subscribe: () => vi.fn() },
    exportBinary,
  })
  const view = render(<ImageGeneration {...props} />)
  return { props, snapshot, image, mask, fromEditor, exportBinary, view }
}

it('prefills assistant instructions, sends the current mask, and keeps a late candidate exportable without applying it', async () => {
  const { props, view, fromEditor, image, mask, exportBinary } = setup()
  let done!: (value: typeof result) => void
  fromEditor.mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
  await screen.findByText(/fixture · 订阅/)
  view.rerender(<ImageGeneration {...props} initialPrompt="涂成浅蓝色" />)
  expect(screen.getByRole('textbox')).toHaveValue('涂成浅蓝色')
  expect(fromEditor).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('生成候选图'))
  await waitFor(() => expect(fromEditor).toHaveBeenCalledOnce())
  expect(fromEditor.mock.calls[0]![0]).toMatchObject({
    image, mask, prompt: '涂成浅蓝色', route: { model: 'fixture', connectionRevision: 3 },
  })
  view.rerender(<ImageGeneration {...props} version="revision-2" />)
  await act(async () => done(result))
  await screen.findByAltText('重绘候选图')
  expect(screen.getByText('应用到草稿')).toBeDisabled()
  fireEvent.click(screen.getByText('单独导出'))
  expect(exportBinary).toHaveBeenCalledWith(expect.objectContaining({ bytes: candidate.bytes, extension: 'png' }))
  expect(props.onReady).not.toHaveBeenCalled()
  expect(props.onApply).not.toHaveBeenCalled()
})

it('passes expansion to manual editing only on confirmation and creates a second context-only candidate', async () => {
  const { props, snapshot, fromEditor } = setup()
  await screen.findByText(/fixture · 订阅/)
  fireEvent.click(screen.getByText('扩图'))
  fireEvent.click(screen.getByText('生成候选图'))
  await screen.findByAltText('扩图候选图')
  expect(props.onApply).not.toHaveBeenCalled()
  expect(props.onReady).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText('应用到草稿'))
  await screen.findByText(/已应用到当前草稿/)
  expect(props.onApply).toHaveBeenCalledWith(expect.objectContaining(candidate), { left: 20, right: 20, top: 10, bottom: 10 })
  fireEvent.click(screen.getByText('按课件生成'))
  fireEvent.click(screen.getByText('生成候选图'))
  await screen.findByAltText('按课件生成候选图')
  expect(snapshot).toHaveBeenCalledOnce()
  expect(fromEditor.mock.calls[1]![0]).toMatchObject({ mode: 'generate', prompt: expect.stringContaining('课堂探究'), image: undefined, mask: undefined })
  expect(props.onApply).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: '上一张候选图' }))
  await screen.findByAltText('扩图候选图')
  expect(props.onReady).toHaveBeenCalledTimes(2)
})
