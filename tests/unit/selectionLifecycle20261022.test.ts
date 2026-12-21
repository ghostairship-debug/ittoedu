import { expect, it, vi } from 'vitest'
import { captureSelection, SelectionContextController, selectionReference, workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { elementCardKey, type ElementCardView } from '../../src/renderer/workbench/elementCards/elementCardController'
import { selectElementCardField } from '../../src/renderer/workbench/elementCards/elementCardSelection'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ExecutionSelectionTarget } from '../../src/shared/workbench/executionDesktop'

const snapshot = (epoch = 'original'): DocumentSnapshot => ({ documentId: 'focus', epoch, revision: 1,
  model: { kind: 'markdown', source: '甲乙丙丁', resources: { assets: {}, components: {} } },
  binding: { kind: 'untitled', suggestedName: 'focus.md' }, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 })
const capture = (value: DocumentSnapshot, from = 0) => captureSelection(value, [{ kind: 'markdown-range', from, to: from + 1 }], '文字')

it('publishes renderer focus from its loaded snapshot without reading the full document', () => {
  const read = vi.fn(async () => snapshot()), controller = new SelectionContextController(read)
  const value = snapshot()
  controller.observeSnapshot('focus', 1, value, current => capture(current))
  expect(controller.getManual('focus')?.targets).toEqual([{ kind: 'markdown-range', from: 0, to: 1 }])
  controller.observeSnapshot('focus', 2, value, () => { throw new Error('stale projection must not be used') })
  expect(controller.getManual('focus')?.revision).toBe(1)
  expect(read).not.toHaveBeenCalled()
})

it('retires actual close resources and pending observations while preserving frozen pins and a reopened session', async () => {
  let finish!: (value: DocumentSnapshot) => void
  const controller = new SelectionContextController(() => new Promise<DocumentSnapshot>(resolve => { finish = resolve }))
  const original = snapshot(), selected = capture(original)
  controller.setManual('focus', selected)
  controller.setPinned([selectionReference(selected, false)])
  const closed = vi.fn(), clear = vi.fn()
  controller.subscribeDocumentClosed(closed)
  const unregisterOld = controller.registerSelectionClearer('focus', clear)
  controller.registerTargetView('focus', { rect: () => null, root: () => null, select: () => false })
  const pending = controller.observe('focus', 1, current => capture(current))
  controller.closeDocument('focus', original.epoch)
  expect(controller.getManual('focus')).toBeNull()
  expect(controller.targetView('focus')).toBeUndefined()
  expect(controller.getPinned('focus')).toEqual(selected)
  expect(closed).toHaveBeenCalledWith('focus', 'original')
  const reopened = snapshot('reopened')
  controller.observeSnapshot('focus', 1, reopened, current => capture(current, 2))
  const reopenedClear = vi.fn()
  controller.registerSelectionClearer('focus', reopenedClear)
  unregisterOld()
  controller.closeDocument('focus', 'original')
  finish(original); await pending
  expect(controller.getManual('focus')?.epoch).toBe('reopened')
  expect(controller.getManual('focus')?.targets).toEqual([{ kind: 'markdown-range', from: 2, to: 3 }])
  expect(closed).toHaveBeenCalledTimes(1)
  controller.removeSelection('focus', controller.getManual('focus')!.targets)
  expect(clear).not.toHaveBeenCalled()
  expect(reopenedClear).toHaveBeenCalledTimes(1)
})

const field = (scope: string, value: string): ExecutionSelectionTarget => ({
  kind: 'html-author-field', authorKey: 'item-label', field: 'text',
  record: { kind: 'text', binding: { kind: 'dom', baseline: value, path: [{ tag: 'button', index: 0 }], textIndex: 0 },
    scope: { item: scope }, overrides: {} }, source: { from: 8, to: 8 + value.length },
})

it('keeps repeated scoped fields in separate AI cards and keeps one field through its acknowledged value change', () => {
  expect(elementCardKey('doc', field('a', '甲'))).not.toBe(elementCardKey('doc', field('b', '乙')))
  expect(elementCardKey('doc', field('a', '甲'))).toBe(elementCardKey('doc', field('a', '改后')))
})

it('returns the card to the acknowledged HTML field in its current editor', async () => {
  const current = snapshot(), target = field('item-a', '当前文字')
  current.model = { kind: 'text', source: '<button>当前文字</button>', resources: current.model.resources }
  const select = vi.fn(() => true)
  const unregister = workbenchSelection.register('focus', async () => current)
  const release = workbenchSelection.registerTargetView('focus', { rect: () => null, root: () => null, select })
  try {
    await selectElementCardField({ documentId: 'focus', epoch: current.epoch, revision: current.revision, label: '字段', target } as ElementCardView)
    expect(select).toHaveBeenCalledWith(target)
    expect(workbenchSelection.getManual('focus')).toMatchObject({ epoch: current.epoch, targets: [target] })
  } finally { release(); unregister(); workbenchSelection.closeDocument('focus') }
})

it.each(['selection', 'editor', 'epoch'])('does not overwrite a newer %s while resolving a card', async change => {
  let resolve!: (current: DocumentSnapshot) => void
  const unregister = workbenchSelection.register('focus', () => new Promise<DocumentSnapshot>(done => { resolve = done }))
  const select = vi.fn(() => true)
  const release = workbenchSelection.registerTargetView('focus', { rect: () => null, root: () => null, select })
  try {
    const current = snapshot(), target = { kind: 'markdown-range', from: 0, to: 1 }
    const pending = selectElementCardField({ documentId: 'focus', epoch: current.epoch, revision: 1, target, label: '文字' } as ElementCardView)
    if (change === 'editor') release()
    if (change === 'selection') workbenchSelection.setManual('focus', capture(current, 2))
    resolve(change === 'epoch' ? snapshot('new') : current)
    await expect(pending).rejects.toThrow(/重新|切换|改变/)
    expect(select).not.toHaveBeenCalled()
    expect(workbenchSelection.getManual('focus')).toEqual(change === 'selection' ? capture(current, 2) : null)
  } finally { release(); unregister(); workbenchSelection.closeDocument('focus') }
})
