import { afterEach, expect, it, vi } from 'vitest'
import type { InputAttachmentReference } from '../../src/shared/workbench/attachments'
import type { VisualRegion } from '../../src/shared/workbench/visualRegion'
import { RegionDraftModel } from '../../src/renderer/workbench/attachments/regionDraftModel'
import { attachmentDraftChange } from '../../src/renderer/workbench/attachments/attachmentDraftChange'
import { regionLocation } from '../../src/renderer/workbench/composerReferences'

const off: (() => void)[] = []
let workspace = crypto.randomUUID()
afterEach(() => { off.splice(0).forEach(stop => stop()); vi.unstubAllGlobals(); workspace = crypto.randomUUID() })

function draft(owner: string, workspaceId: string = workspace) {
  let saved: InputAttachmentReference[] = []
  const model = new RegionDraftModel({ owner, workspaceId, label: owner, text: '保留此处正文', attachments: saved,
    report: message => { throw Error(message) },
    onChange: (refs, previous) => { saved = attachmentDraftChange(saved, previous, refs) },
  }, vi.fn())
  off.push(model.mount())
  return { model, saved: () => saved }
}

const region = (page: number): VisualRegion => ({ mode: 'rectangle', capturedAt: page, documentId: 'doc', revision: 4,
  surfaceId: 'p' + page, page, candidates: [{ kind: 'block', id: 'box', role: 'hit' }],
  viewport: { width: 200, height: 200 }, crop: { x: 10, y: 4, width: 50, height: 60 } })
function start(model: RegionDraftModel, id: string, page: number) {
  let finish!: () => void
  const result = new Promise<{ region: VisualRegion; bytes: Uint8Array }>(resolve => {
    finish = () => resolve({ region: region(page), bytes: new Uint8Array([1]) })
  })
  model.capture({ id, result, delivery: 'image' })
  return async () => { finish(); await result; await Promise.resolve(); await Promise.resolve() }
}
function setup() {
  const receive = vi.fn(async () => ({ id: crypto.randomUUID(), representations: [{ id: 'original', kind: 'image' }] }))
  vi.stubGlobal('desktopAPI', { attachments: { receive } })
  return receive
}

it('reserves before capture, follows a transfer, ignores removed and superseded results and keeps repeated images separate', async () => {
  const received = setup()
  const main = draft('main'), card = draft('card'), other = draft('other', 'other-workspace')
  const one = start(main.model, 'a', 1), two = start(main.model, 'b', 2), old = start(main.model, 'c', 3)
  main.model.pin('a')
  await start(card.model, 'd', 4)()
  expect(other.model.peers).toHaveLength(0)
  expect(card.model.moveHere(main.model, 'a')).toBe('① → ②')
  main.model.remove('b')
  const latest = start(main.model, 'c', 5)
  await two(); await latest(); await old(); await one()
  expect(received).toHaveBeenCalledTimes(3)
  expect(main.saved().map(x => x.region?.number)).toEqual([3])
  expect(main.saved()[0].region?.page).toBe(5)
  expect(card.saved().map(x => x.region?.number)).toEqual([1, 2])
  expect(card.saved()[1].region?.pinned).toBe(true)
  main.model.reuse([card.saved()[0], card.saved()[0]], 'old-message')
  expect(main.saved().map(x => x.region?.number)).toEqual([3, 4, 5])
  expect(main.saved()[1].attachmentId).toBe(main.saved()[2].attachmentId)
  main.model.remove(main.saved()[1].region!.id)
  expect(main.saved().map(x => x.region?.number)).toEqual([3, 5])
})

it('sorts reverse arrivals, switches ownership on remount and never revives a cancelled intake', async () => {
  setup()
  const original = draft('main')
  const first = start(original.model, 'first', 1), second = start(original.model, 'second', 3)
  off.pop()!()
  const next = draft('main')
  await second(); await first()
  expect(next.saved().map(x => x.region?.number)).toEqual([1, 2])
  expect(original.saved()).toHaveLength(0)
  const late = start(next.model, 'third', 0)
  next.model.remove()
  await late()
  expect(next.saved()).toHaveLength(0)
})

it('sends only current GLX hits through a text reference, without widening write scope', () => {
  const ref = { documentId: 'doc', revision: 4, epoch: 'a', writable: [], glxSelection: { pageId: 'p1', blockIds: [] } }
  const selected = regionLocation([ref], { ...region(1), id: 'stable' })
  expect(selected.glxSelection?.blockIds).toEqual(['box'])
  expect(selected.writable).toEqual([])
  expect(selected.displayLabel).toContain('不含截图')
  expect(() => regionLocation([ref], { ...region(1), revision: 3 })).toThrow()
  expect(() => regionLocation([ref], { ...region(1), candidates: [] })).toThrow()
})

it('retains deleted numbers on remount, even after deleting all images, and resets only when the message is empty', async () => {
  setup()
  const main = draft('main')
  const input = '参考①，修改③'
  await start(main.model, 'a', 1)()
  await start(main.model, 'b', 2)()
  await start(main.model, 'c', 3)()
  main.model.sync({ ...main.model.props, text: input })
  main.model.remove('c')
  off.pop()!()
  const reopen = () => {
    const model = new RegionDraftModel({ ...main.model.props, text: input, attachments: main.saved() }, vi.fn())
    off.push(model.mount())
    return model
  }
  const again = reopen()
  expect(again.issued).toBe(3)
  await start(again, 'd', 4)()
  expect(main.saved().map(row => row.region?.number)).toEqual([1, 2, 4])
  again.remove()
  off.pop()!()
  const empty = reopen()
  expect(empty.issued).toBe(4)
  await start(empty, 'e', 1)()
  expect(main.saved()[0].region?.number).toBe(5)
  await vi.waitFor(() => expect(empty.pending).toHaveLength(0))
  empty.sync({ ...empty.props, text: '', attachments: [] })
  expect(empty.issued).toBe(0)
})

it('does not bind a newly captured image to a missing number after a cold load', () => {
  const { model } = draft('cold')
  const ref = { attachmentId: 'old', representationId: 'original', region: { ...region(1), id: 'r1', number: 1 } }
  model.sync({ ...model.props, text: '保留①，照③重排', attachments: [ref] })
  expect(model.missing).toEqual(['③'])
  model.reuse([ref, ref], 'past')
  expect(model.slots.map(s => s.number)).toEqual([1, 2, 4])
})

it('starts at one when the instruction is typed before the first screenshot', async () => {
  setup()
  const { model } = draft('fresh')
  model.sync({ ...model.props, text: '照①改②' })
  await start(model, 'a', 1)()
  await start(model, 'b', 2)()
  expect(model.slots.map(s => s.number)).toEqual([1, 2])
  expect(model.missing).toEqual([])
})

it('does not expose a pending text locator for transfer or mistake a plain circled digit for its label', async () => {
  const main = draft('main'), card = draft('card')
  const locate = vi.fn()
  main.model.sync({ ...main.model.props, text: '①②③', onLocation: locate })
  const result = Promise.resolve({ region: region(1), bytes: new Uint8Array() })
  main.model.capture({ id: 'location', delivery: 'location', result })
  expect(main.model.pending.length).toBe(1)
  expect(main.model.slots).toEqual([])
  expect(card.model.peers).toEqual([])
  await result
  expect(locate).toHaveBeenCalledWith('location', { ...region(1), id: 'location' })
  expect(main.model.issued).toBe(0)
  expect(main.saved()).toEqual([])
})
