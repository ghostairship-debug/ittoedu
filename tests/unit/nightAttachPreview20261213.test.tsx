import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AttachmentComposer } from '../../src/renderer/workbench/attachments/AttachmentComposer'
import type { AttachmentSnapshot } from '../../src/shared/workbench/attachments'
import type { AttachmentsDesktopAPI } from '../../src/shared/workbench/attachmentsDesktop'

afterEach(cleanup)

it('skips page options while typing with the reference popup closed and keeps their order and selection across reopens', async () => {
  const pages = 80
  const blobRef = { digest: 'a'.repeat(64), byteLength: 10 }
  let reads = 0
  const snapshot: AttachmentSnapshot = {
    schemaVersion: 1, id: 'handout', name: '讲义.pdf', capturedAt: 1, state: 'added', derivedFrom: 'original',
    source: { kind: 'workspace', readOnly: true }, ...blobRef, blobRef, mediaType: 'application/pdf', gaps: [],
    representations: Array.from({ length: pages }, (_, index) => ({
      get id() { reads++; return 'page-' + (index + 1) },
      kind: 'text', characters: 10, mediaType: 'text/plain', blobRef,
      provenance: { originalDigest: blobRef.digest, originalByteLength: blobRef.byteLength,
        producer: 'pdfjs-v1', complete: true, downsampled: false, locator: { part: 'page', page: index + 1 } },
    })),
  }
  const read = vi.fn(async () => snapshot)
  const readRepresentation = vi.fn(async (_id: string, page: string) => ({ bytes: new TextEncoder().encode('Material ' + page) }))
  const change = vi.fn()
  const api = { snapshot: read, readRepresentation } as unknown as AttachmentsDesktopAPI
  const value = Array.from({ length: pages }, (_, index) => ({ attachmentId: snapshot.id, representationId: 'page-' + (pages - index) }))
  function Draft() {
    const [text, setText] = useState('')
    const [open, setOpen] = useState(false)
    return <AttachmentComposer api={api} value={value} onChange={change} renderReferences={(summary, details) => <>
      <button onClick={() => setOpen(!open)}>{summary.first} · {summary.count}</button>
      {open && details}
    </>}>
      {() => <textarea aria-label="草稿" value={text} onChange={event => setText(event.target.value)} />}
    </AttachmentComposer>
  }
  render(<Draft />)
  const toggle = await screen.findByText('讲义.pdf · 1')
  const type = (value: string) => fireEvent.change(screen.getByLabelText('草稿'), { target: { value } })
  type('整')
  type('整理')
  expect(reads).toBe(0)
  fireEvent.click(toggle)
  const select = () => screen.getByLabelText<HTMLSelectElement>('讲义.pdf预览表示')
  expect(Array.from(select().options, option => option.value)).toEqual(value.map(ref => ref.representationId))
  fireEvent.change(select(), { target: { value: 'page-7' } })
  fireEvent.click(toggle)
  const before = reads
  type('整理讲义')
  expect(reads).toBe(before)
  fireEvent.click(toggle)
  expect(select()).toHaveValue('page-7')
  expect(read).toHaveBeenCalledOnce()
  expect(readRepresentation).not.toHaveBeenCalled()
  fireEvent.click(select().closest('details')!.querySelector('summary')!)
  fireEvent.click(screen.getByRole('button', { name: '预览材料内容' }))
  await screen.findByText('Material page-7')
  fireEvent.change(select(), { target: { value: 'page-8' } })
  expect(screen.queryByText('Material page-7')).toBeNull()
  await screen.findByText('Material page-8')
  expect(screen.getByRole('dialog', { name: '附件预览：讲义.pdf' })).toHaveTextContent('第 8 页')
  fireEvent.click(screen.getByRole('button', { name: '关闭预览' }))
  fireEvent.change(select(), { target: { value: 'page-9' } })
  expect(readRepresentation.mock.calls).toEqual([['handout', 'page-7'], ['handout', 'page-8']])
  expect(change).not.toHaveBeenCalled()
})
