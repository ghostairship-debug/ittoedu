import { expect, it } from 'vitest'
import { framePosition, HtmlFrameHistory } from '../../src/renderer/documentFiles/html/htmlFrameHistory'

const root = framePosition({ undoDepth: 0, revision: 0 })
const head = (operationId: string, revision: number) => ({ undoDepth: 1, undoHead: { operationId }, revision })
const edit = (handle: string) => ({
  patch: { handle, kind: 'text' as const, value: '待核对', authoringRecords: {} }, beforeValue: '已记录',
})

it('pairs the frame receipt and committed head in either arrival order, including a late settlement', () => {
  const history = new HtmlFrameHistory()
  const first = head('east', 1), second = head('north', 3)
  history.begin('east', root)
  expect(history.observe(root, first)).toBe(true)
  history.applied('east', 1, edit('east-label'))
  history.begin('north', root)
  expect(history.needsRefreshOnSettle('east')).toBe(false)
  history.applied('north', 3, edit('north-label'))
  expect(history.needsRefreshOnSettle('north')).toBe(false)
  expect(history.observe(root, second)).toBe(true)
  const east = framePosition(first), north = framePosition(second)
  expect(history.replay(east, root, '原稿').reverse).toMatchObject({ patch: { handle: 'east-label' } })
  const redo = history.replay(root, framePosition(head('north', 5)), '待核对').forward
  expect(redo).toMatchObject({ patch: { handle: 'north-label' }, beforeValue: '已记录' })
  expect(redo && 'patch' in redo && redo.patch.authoringRecords).toBeUndefined()
  expect(history.replay(east, north, '待核对')).toEqual({})
  expect(history.replay(root, framePosition({ undoDepth: 1, revision: 3 }), '待核对')).toEqual({})
})

it('leaves unrelated snapshots to normal reconciliation and refreshes an observed edit with no matching patch', () => {
  const history = new HtmlFrameHistory()
  history.begin('east', root)
  expect(history.observe(root, head('north', 1))).toBe(false)
  expect(history.observe(root, head('east', 2))).toBe(true)
  expect(history.needsRefreshOnSettle('east')).toBe(true)
  history.begin('next', root)
  history.clear()
  history.applied('next', 3, edit('late'))
  expect(history.observe(root, head('next', 3))).toBe(false)
})

it('does not claim a redo as another initial commit while the target refresh is still in flight', () => {
  const history = new HtmlFrameHistory()
  history.begin('photo', root)
  expect(history.observe(root, head('photo', 1))).toBe(true)
  history.applied('photo', 1, { beforeValue: 'old.jpg', patch: { kind: 'image', handle: 'photo', value: 'new.jpg' } })
  expect(history.replay(framePosition(head('photo', 1)), root, 'old').reverse).toBeDefined()
  const redo = head('photo', 3)
  expect(history.observe(root, redo)).toBe(false)
  expect(history.replay(root, framePosition(redo), 'new').forward).toMatchObject({ patch: { value: 'new.jpg' } })
  expect(history.needsRefreshOnSettle('photo')).toBe(false)
})
