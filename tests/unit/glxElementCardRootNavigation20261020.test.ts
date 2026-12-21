import { afterEach, expect, it, vi } from 'vitest'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { captureDocumentReference, captureSelection, workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { documentCardNavigation } from '../../src/renderer/workbench/elementCards/ElementCardIndicator'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { selectElementCardField } from '../../src/renderer/workbench/elementCards/elementCardSelection'

const documentId = 'card-document'
const snapshot = (revision = 7, source = 'before focused after'): DocumentSnapshot => ({
  documentId, epoch: 'session', revision, model: { kind: 'markdown', source, resources: { assets: {}, components: {} } },
  binding: { kind: 'untitled', suggestedName: 'focused.md' }, dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0,
})
const target = { kind: 'markdown-range' as const, from: 7, to: 14 }
const focused = captureSelection(snapshot(), [target], '原元素')
function card() {
  const key = elementCards.openText({ documentId, target, capture: focused, label: focused.label, content: 'focused', anchor: { left: 20, top: 20 } })
  return elementCards.texts().find(value => value.key === key)!
}
const view = (select = vi.fn(() => true)) => {
  const stop = workbenchSelection.registerTargetView(documentId, { root: () => document.body, rect: () => null, select })
  return { stop, select }
}
afterEach(() => {
  elementCards.forgetDocument(documentId)
  workbenchSelection.closeDocument(documentId)
  workbenchSelection.closeDocument('other')
})

it('restores only the original field through the registered editor without editing the document', async () => {
  const current = snapshot(), before = structuredClone(current)
  workbenchSelection.register(documentId, async () => current)
  const { select } = view(), errors = vi.fn()
  const navigation = documentCardNavigation(errors)
  const original = card()
  elementCards.dismissText(original.key)
  expect(navigation.exists(original)).toBe(true)
  navigation.jump(original)
  await vi.waitFor(() => expect(select).toHaveBeenCalledWith(target))
  expect(errors).not.toHaveBeenCalled()
  expect(workbenchSelection.getManual(documentId)).toEqual(focused)
  expect(elementCards.view(original.key)?.dismissed).toBe(false)
  expect(current).toEqual(before)
})

it('retains the captured document and range during a drain and never selects in a replacement view', async () => {
  let complete!: (value: DocumentSnapshot) => void
  const preparing = new Promise<DocumentSnapshot>(resolve => { complete = resolve })
  workbenchSelection.register(documentId, () => preparing)
  const old = view(), original = card()
  const pending = selectElementCardField(original)
  old.stop()
  const replacement = view()
  const other = { ...snapshot(), documentId: 'other' }
  const later = captureSelection(other, [{ kind: 'markdown-range', from: 0, to: 6 }], '其他文档')
  workbenchSelection.setManual(other.documentId, later)
  complete(snapshot())
  await expect(pending).rejects.toThrow('视图已切换')
  expect(old.select).not.toHaveBeenCalled()
  expect(replacement.select).not.toHaveBeenCalled()
  expect(workbenchSelection.getManual('other')).toEqual(later)
  expect(workbenchSelection.getManual(documentId)).toBeNull()
})

it.each([{ ...snapshot(), epoch: 'other' }, snapshot(8)])('refuses stale offsets even at a same-text position for $epoch revision $revision', async current => {
  workbenchSelection.register(documentId, async () => current)
  const { select } = view()
  await expect(selectElementCardField(card())).rejects.toThrow()
  expect(select).not.toHaveBeenCalled()
  expect(workbenchSelection.getManual(documentId)).toBeNull()
})

it.each([false, true])('keeps the pre-drain revision and grant even if the visible selection changes (writable=%s)', writable => {
  const captured = { ...focused, restrictToSelection: true }
  workbenchSelection.setManual(documentId, captured)
  const original = workbenchSelection.getManual(documentId)
  const after = snapshot(8, 'human prefix before focused after')
  const later = captureSelection(after, [{ kind: 'markdown-range', from: 0, to: 5 }], '后来的选择')
  workbenchSelection.setManual(documentId, later)
  const reference = captureDocumentReference(after, writable, original)
  expect(reference).toEqual({ documentId, epoch: focused.epoch, revision: 7,
    selection: captured.targets, writable: writable ? captured.targets : [] })
  expect(reference.selection).not.toBe(captured.targets)
  expect(workbenchSelection.getManual(documentId)).toEqual(later)
  expect(() => captureDocumentReference({ ...after, epoch: 'other' }, writable, original)).toThrow('文档已改变')
})
