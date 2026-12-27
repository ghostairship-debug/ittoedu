import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, waitFor } from '@testing-library/react'
import { pane, report } from '../helpers/htmlSelectionPane'
import { captureDocumentReference, workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { htmlElementLabel } from '../../src/renderer/documentFiles/html/htmlReferenceFocus'
import { automaticComposerReferences, mergeAutomaticReferences, wholeDocumentReference } from '../../src/renderer/workbench/composerReferences'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('keeps a pinned HTML page on its own while the preview remounts or moves to another page', () => {
  const doc = { documentId: 'web', epoch: 'a', revision: 1, writable: [] }
  const page = { index: 1, count: 4, title: '当前页' }
  const [quoted] = automaticComposerReferences([{ ...doc, htmlFocus: { page } }])
  expect(quoted!.displayLabel).toBe('第 2 页')
  const pin = { ...quoted!, pinned: true }
  expect(mergeAutomaticReferences([pin], [wholeDocumentReference(quoted!)], new Set())).toEqual([pin])
  const other = automaticComposerReferences([{ ...doc, htmlFocus: { page: { ...page, index: 2 } } }])
  expect(mergeAutomaticReferences([pin], other, new Set())).toEqual([pin])
})

it('publishes a picked HTML caption immediately, retains the editable field and clears it on the next page', async () => {
  const { receive, session, restore } = await pane()
  try {
    expect(workbenchSelection.getHtmlFocus('doc')?.page).toMatchObject({ index: 0, count: 1 })
    await receive({ event: 'targets', intent: 'select', targets: [report] })
    const current = () => captureDocumentReference(session.read(), true)
    await waitFor(() => expect(current().htmlFocus?.element?.label).toBe('文字 · Hello'))
    expect(current().selection?.[0]).toMatchObject({ kind: 'html-author-field', authorKey: 'title-key' })
    expect(current().htmlFocus?.element?.location).toContain('Hello')
    await receive({ event: 'page', pageIndex: 1, perPageScroll: 0 })
    expect(current().htmlFocus?.element).toBeUndefined()
  } finally { restore() }
  expect(workbenchSelection.getHtmlFocus('doc')).toBeUndefined()
})

it('uses a human-readable caption for an inspected runtime element, never its CSS path', () => {
  const probe = { path: [{ name: 'h1', index: 0, peers: 1, id: 'scene', classes: 'big' }], directText: '定语从句',
    rect: report.rect, dynamic: true, styles: [] }
  expect(htmlElementLabel({ probe })).toBe('标题 · 定语从句')
})
