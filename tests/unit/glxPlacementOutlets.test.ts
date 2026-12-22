// @vitest-environment node
import { expect, it } from 'vitest'
import {
  buildToc, entryPage, initialCamera, parseProject, parseProjectDocuments, serializeProjectDocuments,
} from '../../src/core/v2/guolingProject'
import { ProjectEditSession, type ProjectEditInput } from '../../src/core/v2/projectEdit'

function fixture() {
  const pages = ['a', 'b', 'c'].map(id => ({
    id, title: id, path: id === 'c' ? 'end.html' : 'front.html', width: 640, height: 360,
  }))
  const frame = { x: 10, y: 10, w: 200, h: 180, z: 1 }
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'demo', title: '示例', entry: 'front.html' },
    deck: { pages, toc: buildToc(pages) },
    canvas: {
      blocks: ['a', 'b'].map(pageId => ({ id: 'tile-' + pageId, pageId, path: 'tile.html', frame })),
      cameras: [{ id: 'zoom', name: '放大', blockId: 'tile-b', pageId: 'b' }], states: [],
    },
    bindings: { links: [] },
    files: { 'front.html': '<main>封面</main>', 'tile.html': '<script>openDetails()</script>', 'end.html': '结束' },
  })
}

type Operation = ProjectEditInput['operations'][number]
const local = { pageId: 'b', cameraId: 'zoom' }
const set = { op: 'outlet.set', id: 'details', pageId: 'b', blockId: 'tile-b', target: local } as const
const edit = (session: ProjectEditSession, ...operations: Operation[]) =>
  session.edit({ operationId: 'edit-' + session.revision, expectedRevision: session.revision, operations })

it('同一原件两处放置的同名出口可独立改指、清除、撤销和重开，不重写原件', () => {
  const original = fixture()
  const session = new ProjectEditSession(original)
  edit(session, { ...set, pageId: 'a', blockId: 'tile-a' }, set,
    { ...set, blockId: undefined }, { ...set, id: 'other', target: { pageId: 'a' } })
  const before = session.snapshot()
  edit(session, { ...set, target: { pageId: 'c' } })
  const next = session.snapshot()
  const reopened = parseProjectDocuments(serializeProjectDocuments(next), next.files)
  expect(reopened.canvas.blocks[0].outlets).toEqual([{ id: 'details', ...local }])
  expect(reopened.canvas.blocks[1].outlets).toEqual([{ id: 'details', pageId: 'c' }, { id: 'other', pageId: 'a' }])
  expect(reopened.deck.pages[1].outlets).toEqual([{ id: 'details', ...local }])
  expect(reopened.files).toEqual(original.files)
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(before)
  edit(session, { ...set, target: null })
  expect(session.snapshot().canvas.blocks[1].outlets).toEqual([{ id: 'other', pageId: 'a' }])
})

it('复制页内镜头与块时重定向内部关系，保留外部目标，删除同时移除相关来链', () => {
  const session = new ProjectEditSession(fixture())
  edit(session, set, { ...set, blockId: undefined }, { ...set, id: 'end', target: { pageId: 'c' } },
    { op: 'page.duplicate', pageId: 'b', newPageId: 'copy', path: 'copy.html' },
    { op: 'block.duplicate', blockId: 'tile-b', newBlockId: 'another' })
  const { deck, canvas } = session.snapshot()
  const copy = { id: 'details', pageId: 'copy', cameraId: 'copy:zoom' }
  expect(deck.pages[1].outlets).toEqual([{ id: 'details', ...local }])
  expect(deck.pages[2].outlets).toEqual([copy])
  expect(canvas.blocks[2].outlets).toEqual([copy, { id: 'end', pageId: 'c' }])
  expect(canvas.blocks[3].outlets).toEqual(canvas.blocks[1].outlets)
  edit(session, { op: 'camera.remove', cameraId: 'copy:zoom' }, { op: 'block.remove', blockId: 'tile-b' })
  expect(session.snapshot().deck.pages.every(p => !p.outlets)).toBe(true)
  expect(session.snapshot().canvas.blocks.slice(1).map(b => b.outlets)).toEqual([
    [{ id: 'end', pageId: 'c' }], [{ id: 'end', pageId: 'c' }],
  ])
  edit(session, { op: 'page.remove', pageId: 'c' })
  expect(session.snapshot().canvas.blocks.every(b => !b.outlets)).toBe(true)
})

it('按放置检查来源和镜头归属，局部出口冲突不阻断相邻出口', () => {
  const input = fixture()
  const session = new ProjectEditSession(input)
  expect(() => edit(session, { ...set, pageId: 'a' })).toThrow('wrong-outlet-block-page')
  expect(() => edit(session, { ...set, target: { pageId: 'a', cameraId: 'zoom' } })).toThrow('wrong-outlet-camera-page')
  expect(() => edit(session, { ...set, target: { pageId: 'gone' } })).toThrow('not-found')
  expect(session.snapshot()).toEqual(input)
  input.deck.pages[1].outlets = [{ id: 'same', ...local }, { id: 'same', pageId: 'c' }]
  expect(() => parseProject(input)).toThrow('duplicate-id')
  edit(session, set)
  const stale = (...operations: Operation[]) => session.edit({ operationId: 'stale', expectedRevision: 0, operations })
  expect(() => stale({ ...set, target: { pageId: 'c' } })).toThrow('project-edit-conflict')
  expect(() => stale({ op: 'camera.remove', cameraId: 'zoom' })).toThrow('project-edit-conflict')
  expect(() => stale({ ...set, id: 'end', target: { pageId: 'c' } })).not.toThrow()
})

it('首镜头只在本页切换，复制保留镜头和转场，独立编排位置可重置', () => {
  const session = new ProjectEditSession(fixture())
  const transition = { effect: 'slide', seconds: .4 } as const
  const viewport = { x: 0, y: 0, w: 400, h: 270 }
  const wide = { id: 'wide', pageId: 'b', name: '全景', initial: true, viewport }
  edit(session,
    { op: 'page.update', pageId: 'b', patch: { transition, flowPosition: { x: 15, y: -30 } } },
    { op: 'camera.update', cameraId: 'zoom', patch: { initial: true, seconds: 0, easing: 'ease-out' } },
    { op: 'camera.add', camera: { ...wide, pageId: 'a', id: 'open' } },
    { op: 'camera.add', camera: wide })
  const first = session.snapshot()
  expect(initialCamera(first, 'a')?.id).toBe('open')
  expect(initialCamera(first, 'b')?.id).toBe('wide')
  expect(() => session.edit({ operationId: 'stale', expectedRevision: 0, operations: [
    { op: 'camera.add', camera: { ...wide, id: 'stale' } },
  ] })).toThrow('project-edit-conflict')
  first.canvas.cameras[0].initial = true
  expect(() => parseProject(first)).toThrow('multiple-initial-cameras')
  edit(session, { op: 'camera.update', cameraId: 'zoom', patch: { initial: true } },
    { op: 'page.duplicate', pageId: 'b', newPageId: 'copy', path: 'copy.html' })
  const data = session.snapshot()
  const reopened = parseProjectDocuments(serializeProjectDocuments(data), data.files)
  expect(initialCamera(reopened, 'copy')).toMatchObject({ id: 'copy:zoom', blockId: 'copy:tile-b', seconds: 0, easing: 'ease-out' })
  expect(initialCamera(reopened, 'b', { visibleBlockIds: [] })).toBeUndefined()
  reopened.canvas.blocks[1].initiallyHidden = true
  expect(initialCamera(reopened, 'b')).toBeUndefined()
  expect(initialCamera(reopened, 'b', { visibleBlockIds: ['tile-b'] })?.id).toBe('zoom')
  expect(reopened.deck.pages[2].transition).toEqual(transition)
  expect(reopened.deck.pages[2].flowPosition).toBeUndefined()
  expect(reopened.deck.pages[1].flowPosition).toEqual({ x: 15, y: -30 })
  edit(session, { op: 'camera.remove', cameraId: 'zoom' },
    { op: 'page.update', pageId: 'b', patch: { transition: null, flowPosition: null } })
  const reset = session.snapshot()
  expect(initialCamera(reset, 'b')).toBeUndefined()
  expect(reset.deck.pages[1]).not.toHaveProperty('transition')
  expect(reset.deck.pages[1]).not.toHaveProperty('flowPosition')
})

it('返回与固定目标互斥，禁用的连接改向、复制或解除目标时保留禁用和强调', () => {
  const data = fixture()
  data.files['icon.svg'] = '<svg/>'
  data.canvas.blocks[0].path = 'icon.svg'
  const session = new ProjectEditSession(data)
  const emphasis = { seconds: .25 }
  const update = { op: 'block.update', blockId: 'tile-a' } as const
  for (const target of [{ back: true, pageId: 'c' }, { back: true, cameraId: 'zoom' }, { disabled: true }]) {
    expect(() => edit(session, { ...set, target })).toThrow()
    expect(() => edit(session, { ...update, patch: { onClick: target } })).toThrow()
  }
  edit(session, { ...set, target: { ...local, disabled: true } }, { ...set, target: { back: true } },
    { ...update, patch: { onClick: { back: true, disabled: true, emphasis } } },
    { op: 'page.duplicate', pageId: 'a', newPageId: 'copy', path: 'copy.html' })
  const next = session.snapshot()
  expect(next.canvas.blocks[1].outlets).toEqual([{ id: 'details', back: true, disabled: true }])
  expect(next.canvas.blocks[2].onClick).toEqual({ back: true, disabled: true, emphasis })
  edit(session, { ...set, target: { back: true, disabled: false } },
    { ...update, patch: { onClick: { ...local, emphasis } } }, { op: 'camera.remove', cameraId: 'zoom' })
  expect(session.snapshot().canvas.blocks[0].onClick).toEqual({ emphasis, disabled: true })
  expect(session.snapshot().canvas.blocks[1].outlets).toEqual([{ id: 'details', back: true, disabled: false }])
})

it('旧稿按入口文件首次放置打开，重排和明确选入口保留页身份，独立壳文件不被覆盖', () => {
  const original = fixture()
  expect(entryPage(original).id).toBe('a')
  expect(original.deck).not.toHaveProperty('showControls')
  expect(original.deck).not.toHaveProperty('entryPageId')
  const session = new ProjectEditSession(original)
  edit(session, { op: 'page.move', pageId: 'b', index: 0 })
  expect(entryPage(session.snapshot()).id).toBe('a')
  edit(session, { op: 'page.update', pageId: 'b', patch: {}, entry: true, showControls: false },
    { op: 'page.move', pageId: 'a', index: 0 })
  const next = session.snapshot()
  const reopened = parseProjectDocuments(serializeProjectDocuments(next), next.files)
  expect(reopened.deck).toMatchObject({ entryPageId: 'b', showControls: false })
  expect(entryPage(reopened).id).toBe('b')
  edit(session, { op: 'page.remove', pageId: 'b' })
  expect(entryPage(session.snapshot()).id).toBe('a')
  expect(session.snapshot().deck).not.toHaveProperty('entryPageId')
  edit(session, { op: 'page.update', pageId: 'c', patch: {}, entry: true })
  expect(session.snapshot().manifest.entry).toBe('end.html')
  original.manifest.entry = 'tile.html'
  const shell = new ProjectEditSession(original)
  edit(shell, { op: 'page.move', pageId: 'c', index: 0 })
  expect(shell.snapshot().manifest.entry).toBe('tile.html')
})
