import { useRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HtmlVideoTools } from '../../src/renderer/documentFiles/html/HtmlVideoTools'
import type { HtmlSelectedTarget } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import { ImageEditControls } from '../../src/renderer/editing/image/ImageEditPanel'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import type { WorkspaceFilesAPI } from '../../src/shared/workbench/workspaceFiles'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const clip = { name: '演示.mp4', mimeType: 'video/mp4', bytes: new Uint8Array([1, 2, 3]) }
const cover = { name: '封面.png', mimeType: 'image/png', bytes: new Uint8Array([4, 5]) }
function Panel({ change, revision = 1 }: { change: () => void; revision?: number }) {
  const panel = useRef<HTMLDivElement>(null)
  const target = {
    report: { handle: 'video1', video: { controls: true, autoplay: false, muted: true, loop: false,
      playsinline: true, preload: 'metadata', poster: true, duration: 123, width: 640, height: 360 } },
    resolved: { status: 'editable', locator: { videoEditable: true, originalVideo: true } },
  } as HtmlSelectedTarget
  return <div role="dialog" ref={panel}>
    <ImageEditControls media="video" close={vi.fn()} sourceTools={<HtmlVideoTools panel={panel} target={target}
      committed={{ documentId: 'doc', epoch: 'ep', revision } as DocumentSnapshot}
      busy={false} onChange={change} onIssue={vi.fn()} />} />
  </div>
}

it('视频和封面各自替换，播放控制仅提交变化的字段，版本变化后忽略旧选择', async () => {
  const change = vi.fn()
  vi.stubGlobal('desktopAPI', { selectVideo: async () => ({ ...clip, path: 'local' }), selectImage: async () => cover })
  const { rerender } = render(<Panel change={change} />)
  expect(screen.getByText('编辑视频')).toBeInTheDocument()
  expect(screen.getByText('640 × 360 · 2:03')).toBeInTheDocument()
  fireEvent.click(screen.getByText('替换视频'))
  await waitFor(() => expect(change).toHaveBeenCalledWith({ kind: 'video', ...clip }))
  fireEvent.click(screen.getByText('替换封面'))
  await waitFor(() => expect(change).toHaveBeenCalledWith({ kind: 'video', poster: cover }))
  fireEvent.click(screen.getByText('移除封面'))
  expect(change).toHaveBeenLastCalledWith({ kind: 'video', poster: null })
  fireEvent.click(screen.getByText('恢复原视频'))
  expect(change).toHaveBeenLastCalledWith({ kind: 'video', restore: true })
  fireEvent.click(screen.getByLabelText('循环播放'))
  expect(change).toHaveBeenLastCalledWith({ kind: 'video', loop: true })
  fireEvent.click(screen.getByLabelText('显示控制条'))
  expect(change).toHaveBeenLastCalledWith({ kind: 'video', controls: false })
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'none' } })
  expect(change).toHaveBeenLastCalledWith({ kind: 'video', preload: 'none' })
  await act(async () => {
    fireEvent.click(screen.getByText('替换视频'))
    rerender(<Panel change={change} revision={2} />)
  })
  expect(change).toHaveBeenCalledTimes(7)
})

it('项目只列出视频，拖入和粘贴沿用相同的换源操作', async () => {
  const change = vi.fn()
  const files = vi.fn(async request => {
    if (request.type === 'root') return { workspaceId: 'w', rootEntryId: 'root' }
    if (request.type === 'read-media') return { ...clip, mediaKind: 'video', workspaceId: 'w', entryId: 'v' }
    return { entries: [clip, cover].map(({ name }, i) => ({ name, kind: 'file', status: 'accessible', entryId: i ? 'p' : 'v' })) }
  })
  render(<WorkspaceMediaSourceProvider directory="/test" files={files as WorkspaceFilesAPI}>
    <Panel change={change} />
  </WorkspaceMediaSourceProvider>)
  fireEvent.click(screen.getByText('从项目选择'))
  fireEvent.click(await screen.findByText(clip.name))
  expect(screen.queryByText(cover.name)).toBeNull()
  await waitFor(() => expect(change).toHaveBeenCalledWith({ kind: 'video', ...clip }))
  const transfer = { types: ['Files'], files: [{ name: clip.name, type: clip.mimeType, arrayBuffer: async () => clip.bytes.buffer }] }
  fireEvent.paste(screen.getByRole('dialog'), { clipboardData: transfer })
  await waitFor(() => expect(change).toHaveBeenCalledTimes(2))
  fireEvent.drop(screen.getByRole('dialog'), { dataTransfer: transfer })
  await waitFor(() => expect(change).toHaveBeenCalledTimes(3))
  expect(change).toHaveBeenLastCalledWith({ kind: 'video', ...clip })
})
