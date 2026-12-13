import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AttachmentComposer } from '../../src/renderer/workbench/attachments/AttachmentComposer'
import type { AttachmentSnapshot, InputAttachmentReference } from '../../src/shared/workbench/attachments'
import type { AttachmentsDesktopAPI } from '../../src/shared/workbench/attachmentsDesktop'

afterEach(cleanup)

function snapshot(id: string): AttachmentSnapshot {
  const blobRef = { digest: 'a'.repeat(64), byteLength: 10 }
  const mediaType = 'text/plain'
  return {
    schemaVersion: 1, id, name: id + '.txt', capturedAt: 1, state: 'added',
    source: { kind: 'workspace', readOnly: true }, ...blobRef, blobRef, mediaType,
    representations: [{
      id: 'text', kind: 'text', characters: 10, mediaType, blobRef,
      provenance: { originalDigest: blobRef.digest, originalByteLength: blobRef.byteLength,
        producer: 'utf8-v1', complete: true, downsampled: false },
    }], gaps: [],
  }
}

function Draft({ api, disabled, busy }: { api: AttachmentsDesktopAPI; disabled?: boolean; busy?(value: boolean): void }) {
  const [refs, setRefs] = useState<InputAttachmentReference[]>([])
  return <AttachmentComposer api={api} disabled={disabled} value={refs} onChange={setRefs} onBusyChange={busy}>
    <textarea aria-label="草稿" data-attachment-paste-target />
  </AttachmentComposer>
}

it('keeps the second workspace drop while the first awaits file access, even after switching drafts', async () => {
  let finish!: () => void
  const first = new Promise<void>(resolve => { finish = resolve })
  const busy = vi.fn()
  const api = {
    workspaceFiles: vi.fn(async ({ entryIds: [id] }: { entryIds: string[] }) => {
      if (id === 'first') await first
      return [{ authorizationId: id, name: id + '.txt' }]
    }),
    receiveGranted: async ({ authorizationId }: { authorizationId: string }) => snapshot(authorizationId),
    release: async () => {},
  } as unknown as AttachmentsDesktopAPI
  const view = render(<Draft api={api} busy={busy} />)
  for (const id of ['first', 'second']) fireEvent.drop(screen.getByLabelText('草稿'), {
    dataTransfer: { getData: () => JSON.stringify({ workspaceId: 'project', ids: [id] }) },
  })
  view.rerender(<Draft api={api} busy={busy} disabled />)
  expect(api.workspaceFiles).toHaveBeenCalledTimes(2)
  await screen.findByText('second.txt')
  expect(busy).toHaveBeenLastCalledWith(true)
  await act(async () => { finish() })
  expect(screen.getByText('first.txt')).toBeTruthy()
  expect(screen.getByText('second.txt')).toBeTruthy()
  expect(busy).toHaveBeenLastCalledWith(false)
})

it('keeps both readable images and native text when one embedded clipboard image is corrupt', async () => {
  const api = { receive: async ({ name }: { name: string }) => snapshot(name) } as unknown as AttachmentsDesktopAPI
  render(<Draft api={api} />)
  const image = '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=">'
  const html = image + '<p>说明</p><img src="data:image/png;base64,***">' + image
  expect(fireEvent.paste(screen.getByLabelText('草稿'), {
    clipboardData: { files: [], items: [], getData: (type: string) => type === 'text/html' ? html : '说明' },
  })).toBe(true)
  expect(screen.getByRole('alert')).toBeTruthy()
  await waitFor(() => expect(screen.queryAllByLabelText(/^移除附件 粘贴图片/)).toHaveLength(2))
})

it('reads each draft snapshot once when others load sooner or the selected role changes', async () => {
  let finish!: () => void
  const slow = new Promise<void>(resolve => { finish = resolve })
  const read = vi.fn(async (id: string) => {
    if (id === 'slow') await slow
    return snapshot(id)
  })
  const api = { snapshot: read } as unknown as AttachmentsDesktopAPI
  const value = ['fast', 'slow'].map(attachmentId => ({ attachmentId, representationId: 'text' }))
  const view = render(<AttachmentComposer api={api} value={value} onChange={() => {}} />)
  await screen.findByText('fast.txt')
  view.rerender(<AttachmentComposer api={api} value={[{ ...value[0], role: 'target' }, value[1]]} onChange={() => {}} />)
  await act(async () => { finish() })
  expect(screen.getByText('slow.txt')).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(2)
})
