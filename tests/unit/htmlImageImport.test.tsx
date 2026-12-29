import { useRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HtmlImageImport } from '../../src/renderer/documentFiles/html/HtmlImageImport'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import type { WorkspaceFilesAPI } from '../../src/shared/workbench/workspaceFiles'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

afterEach(cleanup)

it('从项目子目录、粘贴和拖入替换当前图片，切换版本后丢弃未完成的读取', async () => {
  const image = { name: '图.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }
  const choose = vi.fn()
  const files = vi.fn(async request => {
    if (request.type === 'root') return { workspaceId: 'w', rootEntryId: 'root' }
    if (request.type === 'read-media') return { ...image, mediaKind: 'image' }
    const root = request.directoryEntryId === 'root'
    return { entries: [{ name: root ? '插图' : image.name, kind: root ? 'directory' : 'file',
      status: 'accessible', entryId: root ? 'art' : 'png' }] }
  })
  function TestPanel({ revision }: { revision: number }) {
    const panel = useRef<HTMLDivElement>(null)
    return <WorkspaceMediaSourceProvider directory="/test" files={files as WorkspaceFilesAPI}>
      <div role="dialog" ref={panel}><HtmlImageImport panel={panel} busy={false} onChoose={choose}
        onIssue={vi.fn()} committed={{ documentId: 'doc', epoch: 'epoch', revision } as DocumentSnapshot} /></div>
    </WorkspaceMediaSourceProvider>
  }
  const { rerender } = render(<TestPanel revision={1} />)
  const panel = screen.getByRole('dialog')
  fireEvent.click(screen.getByText('从项目选择'))
  fireEvent.click(await screen.findByText('插图'))
  fireEvent.click(await screen.findByText(image.name))
  await waitFor(() => expect(choose).toHaveBeenCalledWith(expect.objectContaining(image)))
  const transfer = { types: ['Files'], files: [{ name: image.name, type: image.mimeType, arrayBuffer: async () => image.bytes.buffer }] }
  fireEvent.paste(panel, { clipboardData: transfer })
  await waitFor(() => expect(choose).toHaveBeenCalledTimes(2))
  fireEvent.drop(panel, { dataTransfer: transfer })
  await waitFor(() => expect(choose).toHaveBeenCalledTimes(3))
  expect(choose).toHaveBeenLastCalledWith(image)
  await act(async () => {
    fireEvent.paste(panel, { clipboardData: transfer })
    rerender(<TestPanel revision={2} />)
  })
  expect(choose).toHaveBeenCalledTimes(3)
})
