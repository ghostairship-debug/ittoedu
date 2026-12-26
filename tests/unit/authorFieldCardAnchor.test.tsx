import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ElementTextCardLayer, TextAiButton } from '../../src/renderer/workbench/elementCards/ElementTextCards'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { htmlFieldCard } from '../../src/renderer/documentFiles/html/HtmlTargetAiButton'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

const snapshot: DocumentSnapshot = { documentId: 'field', epoch: 'doc', revision: 1, dirty: false, saving: false, recoverable: true,
  binding: { kind: 'untitled', suggestedName: 'field.html' }, undoDepth: 0, redoDepth: 0,
  model: { kind: 'text', source: '<p>A</p><p>A</p>', resources: { assets: {}, components: {} } } }
const field = (index: number) => ({ kind: 'html-author-field' as const, field: 'text' as const, authorKey: String(index),
  source: { from: index * 8 + 3, to: index * 8 + 4 }, record: { kind: 'text' as const,
    binding: { kind: 'dom' as const, path: [{ tag: 'p', index }], textIndex: 0, baseline: 'A' }, overrides: {} } })

afterEach(() => {
  cleanup()
  elementCards.forgetDocument(snapshot.documentId)
  workbenchSelection.closeDocument(snapshot.documentId)
  vi.restoreAllMocks()
})

it('anchors to the selected frame field and never borrows a same-text neighbour', async () => {
  let index = 0, left: number | null = 220
  const measure = () => { act(() => { fireEvent.scroll(document) }) }
  const view = () => <main>
    <input aria-label="持有焦点" />
    <TextAiButton documentId="field" selectionIdentity={String(index)} start={async () => htmlFieldCard(snapshot, field(index))} />
    <ElementTextCardLayer />
  </main>
  const ui = render(view())
  workbenchSelection.registerTargetView('field', {
    root: () => ui.container,
    rect: target => left !== null && target.kind === 'html-author-field' && target.authorKey === String(index)
      ? new DOMRect(left, 140, 80, 30) : null,
    select: () => true,
  })
  const previous = screen.getByLabelText('持有焦点')
  previous.focus()
  const open = async () => fireEvent.click(await screen.findByRole('button', { name: 'AI 修改' }))
  await open()
  const dialog = await screen.findByRole('dialog', { name: 'AI 修改：“A”' })
  expect(dialog).toHaveStyle({ left: '220px', top: '178px' })
  expect(previous).toHaveFocus()
  const input = within(dialog).getByRole('textbox', { name: 'AI 修改要求' })
  input.focus()
  fireEvent.change(input, { target: { value: '仅修改第一处' } })
  left = 300
  measure()
  await waitFor(() => expect(dialog).toHaveStyle({ left: '300px' }))
  expect(input).toHaveFocus()
  left = null
  measure()
  await waitFor(() => expect(dialog).not.toBeVisible())
  left = 220
  measure()
  await waitFor(() => expect(dialog).toBeVisible())
  expect(input).toHaveValue('仅修改第一处')
  index = 1
  ui.rerender(view())
  measure()
  await waitFor(() => expect(dialog).not.toBeVisible())
  await open()
  expect(await screen.findByRole('textbox', { name: 'AI 修改要求' })).toHaveValue('')
  expect(elementCards.texts().find(card => !card.dismissed)?.target).toEqual(field(1))
  index = 0
  ui.rerender(view())
  measure()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('moves focus only on an explicit HTML quick action and returns it on close', async () => {
  let left: number | null = null
  const view = (show: boolean) => <main className="html-preview-pane" tabIndex={-1}>
    <iframe title="预览" />
    {show && <TextAiButton documentId="field" selectionIdentity="0" start={async () => htmlFieldCard(snapshot, field(0))} />}
    <ElementTextCardLayer />
  </main>
  const ui = render(view(true))
  workbenchSelection.registerTargetView('field', {
    root: () => ui.container.querySelector('iframe')!,
    rect: () => left === null ? null : new DOMRect(left, 80, 60, 20),
    select: () => true,
  })
  const preview = screen.getByRole('main')
  preview.focus()
  fireEvent.click(screen.getByRole('button', { name: 'AI 修改' }))
  ui.rerender(view(false))
  await waitFor(() => expect(document.querySelector('.element-text-card')).not.toBeVisible())
  expect(preview).toHaveFocus()
  left = 100
  fireEvent.scroll(document)
  const input = await screen.findByRole('textbox', { name: 'AI 修改要求' })
  expect(input).toHaveFocus()
  fireEvent.change(input, { target: { value: '保留草稿' } })
  preview.focus()
  left = 140
  fireEvent.scroll(document)
  await waitFor(() => expect(screen.getByRole('dialog')).toHaveStyle({ left: '140px' }))
  expect(preview).toHaveFocus()
  ui.rerender(view(true))
  const open = screen.getByRole('button', { name: 'AI 修改' })
  open.focus()
  fireEvent.click(open)
  await waitFor(() => expect(input).toHaveFocus())
  expect(input).toHaveValue('保留草稿')
  const close = screen.getByRole('button', { name: '关闭 AI 卡' })
  close.focus()
  fireEvent.click(close)
  await waitFor(() => expect(preview).toHaveFocus())
  expect(screen.queryByRole('dialog')).toBeNull()
})
