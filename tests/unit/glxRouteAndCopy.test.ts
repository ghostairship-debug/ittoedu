// @vitest-environment node
import { expect, it } from 'vitest'
import { precomputeWorkbook, workbookScript } from '../../src/core/delivery/workbook'
import { duplicatePages } from '../../src/renderer/glx/glxPageOperations'
import {
  buildToc, cameraRoute, canAnchorPlacement, initialCamera, parseProject, parseProjectDocuments, serializeProjectDocuments,
} from '../../src/core/v2/guolingProject'
import { duplicatePlacements, followAnchors } from '../../src/core/v2/placementCopies'
import { groupPath, groupSelection, placementTree } from '../../src/core/v2/placementGroups'
import { prepareGlxTransfer } from '../../src/core/v2/glxTransfer'
import { ProjectEditSession, type ProjectEditInput } from '../../src/core/v2/projectEdit'

function fixture() {
  const pages = ['a', 'b'].map(id => ({ id, title: id, path: id + '.html', width: 640, height: 360 }))
  const frame = { x: 10, y: 20, w: 80, h: 40, z: 0 }
  return new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'route', title: '路线', entry: 'a.html', media: ['track.mp3'] },
    deck: { pages, toc: buildToc(pages) },
    canvas: {
      blocks: [
        { id: 'label', pageId: 'a', path: 'user.svg', groupId: 'chart', anchorId: 'box',
          frame: { x: 30, y: 25, w: 20, h: 10, z: 1 }, onClick: { trigger: 'drop', dropBlockId: 'box', pageId: 'b' } },
        { id: 'box', pageId: 'a', path: 'box.svg', frame, groupId: 'chart' },
        { id: 'note', pageId: 'a', path: 'track.mp3', anchorId: 'label', frame, captions: 'a.vtt' },
        { id: 'other', pageId: 'b', path: 'box.svg', frame },
      ],
      cameras: [{ id: 'one', pageId: 'a', blockId: 'box', initial: true, name: '细节' },
        { id: 'two', pageId: 'b', viewport: { x: -100, y: -200, w: 200, h: 120 }, name: '侧面' }],
      states: [{ id: 'old', pageId: 'a', name: '旧状态', visibleBlockIds: ['label', 'box'] }],
    },
    bindings: { links: [] },
    files: { 'a.html': 'A', 'b.html': 'B', 'user.svg': '<svg/>', 'box.svg': '<svg/>', 'a.vtt': 'WEBVTT', 'cut.mp4': new Uint8Array([1]) },
  })
}

const edit = (session: ProjectEditSession, ...operations: ProjectEditInput['operations']) => {
  session.edit({ operationId: 'edit-' + session.revision, expectedRevision: session.revision, operations })
  return session.snapshot()
}
const stops = [{ cameraId: 'one', label: '甲', revealBlockIds: ['label', 'note'] },
  { cameraId: 'two', label: '乙' }, { cameraId: 'one', label: '回访' }]
const full = { op: 'route.set' as const, id: 'all', route: { name: '全程', initial: true, stops } }

it('命名路线独立于镜头表和入口，跨页复用、旋转及临时回访可冷开', () => {
  const session = fixture()
  const short = { op: 'route.set' as const, id: 'short', route: { name: '简要', initial: true, stops: [stops[1]] } }
  edit(session, { op: 'camera.update', cameraId: 'two', patch: { rotation: -30 } }, full)
  const next = edit(session, short)
  const reopened = parseProjectDocuments(serializeProjectDocuments(next), next.files)
  expect(cameraRoute(reopened)?.id).toBe('short')
  expect(cameraRoute(reopened, 'all')?.stops).toEqual(stops)
  expect(cameraRoute(reopened, '')).toBeUndefined()
  expect(initialCamera(reopened, 'a')?.id).toBe('one')
  expect(initialCamera(reopened, 'b')).toBeUndefined()
  expect(reopened.canvas.cameras[1]).toMatchObject({ rotation: -30, viewport: { x: -100 } })
  expect(() => session.edit({ expectedRevision: 1, operationId: 'stale', operations: [{ op: 'page.remove', pageId: 'b' }] }))
    .toThrow('project-edit-conflict')
  const copy = edit(session, { op: 'page.duplicate', pageId: 'b', newPageId: 'twin', path: 'twin.html' })
  expect(copy.canvas.cameras.find(c => c.id === 'twin:two')?.rotation).toBe(-30)
  expect(cameraRoute(copy, 'all')?.stops).toEqual(stops)
  const removed = edit(session, { op: 'page.remove', pageId: 'b' })
  expect(cameraRoute(removed)?.stops).toEqual([])
  expect(cameraRoute(removed, 'all')?.stops).toEqual([stops[0], stops[2]])
  edit(session, { op: 'route.set', id: 'short', route: null })
  expect(cameraRoute(session.snapshot())).toBeUndefined()
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(removed)
})

it('停靠点展开按镜头所在页校验，锚定、改全局或删除时只清理失效项', () => {
  const session = fixture()
  for (const revealBlockIds of [['label', 'label'], ['box'], ['other']]) {
    expect(() => edit(session, { ...full, route: { ...full.route, stops: [{ cameraId: 'one', revealBlockIds }] } })).toThrow()
  }
  const clean = edit(session, full, { op: 'camera.update', cameraId: 'one', patch: { blockId: 'label' } })
  expect(cameraRoute(clean)?.stops[0].revealBlockIds).toEqual(['note'])
  const changed = edit(session, { op: 'block.update', blockId: 'note', patch: { anchorId: null, global: { mode: 'all', layer: 'back' } } })
  expect(cameraRoute(changed)?.stops[0]).toEqual({ cameraId: 'one', label: '甲' })
  expect(session.undo()).toBe(true)
  expect(cameraRoute(edit(session, { op: 'block.remove', blockId: 'note' }))?.stops[0].revealBlockIds).toBeUndefined()
  expect(cameraRoute(edit(session, { op: 'block.remove', blockId: 'label' }))?.stops).toEqual([stops[1]])
})

it('组复制从原顺序生成新组，内外锚框与拖入落点各自保持身份，删除锚框不跳位', () => {
  const session = fixture()
  const [label, box, note] = session.snapshot().canvas.blocks
  const [op] = duplicatePlacements([box, label], 20, -10)
  const [newBox, newLabel] = op.copies.map(c => c.newBlockId)
  const copied = edit(session, op)
  const [first, second] = copied.canvas.blocks.slice(4)
  expect(first).toMatchObject({ id: newLabel, anchorId: newBox, onClick: { dropBlockId: newBox, pageId: 'b' },
    frame: { x: 50, y: 15 } })
  expect(first.groupId).toBe(second.groupId)
  expect(first.groupId).toBe('chart 副本')
  expect(copied.canvas.states[0].visibleBlockIds).toEqual(['label', 'box', newLabel, newBox])
  const external = edit(session, ...duplicatePlacements([note]))
  expect(external.canvas.blocks.at(-1)).toMatchObject({ anchorId: 'label', path: 'track.mp3', captions: 'a.vtt' })
  const detached = edit(session, { op: 'block.remove', blockId: newBox })
  expect(detached.canvas.blocks[4].frame).toEqual(first.frame)
  expect(detached.canvas.blocks[4].anchorId).toBeUndefined()
  expect(detached.canvas.blocks[4].onClick).toBeUndefined()
  const page = edit(session, { op: 'page.duplicate', pageId: 'a', newPageId: 'copy', path: 'copy.html' })
  expect(page.canvas.blocks.find(b => b.id === 'copy:label')?.anchorId).toBe('copy:box')
})

it('原组与第三件再组合，解外层保留原组，撤销、重开及复制都保留分层', async () => {
  const session = fixture()
  const original = session.snapshot().canvas.blocks
  const nested = edit(session, { op: 'block.group', blockIds: ['label', 'box', 'note'], groupId: 'all' })
  const reopened = parseProjectDocuments(serializeProjectDocuments(nested), nested.files)
  const selected = reopened.canvas.blocks.slice(0, 3)
  expect(placementTree(selected)).toMatchObject([{ children: [
    { children: [{ id: 'label' }, { id: 'box' }] }, { id: 'note' },
  ] }])
  const one = groupSelection(selected.slice(0, 1), selected)
  expect(one.expand.map(b => b.id)).toEqual(['label', 'box'])
  expect(groupSelection(one.expand, selected).expand).toEqual(selected)
  const dissolve = { op: 'block.ungroup' as const, pageId: 'a', groupId: 'all' }
  expect(edit(session, dissolve).canvas.blocks).toEqual(original)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().canvas.blocks).toEqual(reopened.canvas.blocks)
  const copy = edit(session, ...duplicatePlacements(selected))
  const [a, b, c] = copy.canvas.blocks.slice(-3)
  expect(groupPath(a)).toEqual(groupPath(b))
  expect(groupPath(a)).toEqual([...groupPath(c), 'chart 副本'])
  expect(groupPath(c)).toEqual(['all 副本'])
  const independent = edit(session, { ...dissolve, groupId: c.groupId! })
  expect(independent.canvas.blocks.slice(0, 3)).toEqual(selected)
  expect(independent.canvas.blocks.slice(-3).map(groupPath)).toEqual([['chart 副本'], ['chart 副本'], []])
  const inner = edit(session, ...duplicatePlacements(selected.slice(0, 2)))
  expect(inner.canvas.blocks.slice(-2).map(groupPath)).toEqual([['chart 副本 2'], ['chart 副本 2']])

  const transfer = await prepareGlxTransfer(reopened, fixture().snapshot(), {
    source: { documentId: 'source', epoch: 'epoch', baseRevision: 1, pageId: 'a', blockIds: selected.map(b => b.id) },
    pageId: 'b', redirects: { b: null },
  }, 'copy')
  // Transfer sorts placements by z. Check the two original members by identity.
  const paths = Object.fromEntries(transfer.next.canvas.blocks.slice(-3).map(b => [b.id, groupPath(b)]))
  expect(paths).toEqual({
    'copy-label': ['copy-all', 'copy-chart'], 'copy-box': ['copy-all', 'copy-chart'], 'copy-note': ['copy-all'],
  })
})

it('锚框移动和缩放与拖动现场一致，整组选中的附属项不重复跟随，解除后保位', () => {
  const session = fixture()
  const project = session.snapshot()
  const [label, box, note] = project.canvas.blocks
  expect(canAnchorPlacement(project, box, note)).toBe(false)
  box.anchorId = note.id
  expect(() => parseProject(project)).toThrow('循环')
  delete box.anchorId
  const desired = { ...box, frame: { ...box.frame, x: 50, w: 160 } }
  const [preview] = followAnchors(project.canvas.blocks, [desired])
  const moved = edit(session, { op: 'block.move', blockId: 'box', x: 50, y: 20 },
    { op: 'block.resize', blockId: 'box', w: 160, h: 40 })
  expect(preview.frame).toEqual({ x: 90, y: 25, w: 40, h: 10, z: 1 })
  expect(moved.canvas.blocks[0].frame).toEqual(preview.frame)
  expect(moved.canvas.blocks[2].frame).toMatchObject({ x: 50, y: 20, w: 160 })
  const group = edit(session, { op: 'block.move', blockId: label.id, x: 91, y: 40 }, { op: 'block.move', blockId: 'box', x: 51, y: 35 })
  expect(group.canvas.blocks[0].frame.x).toBe(91)
  const detached = edit(session, { op: 'block.update', blockId: label.id, patch: { anchorId: null } },
    { op: 'block.move', blockId: 'box', x: 100, y: 0 })
  expect(detached.canvas.blocks[0].frame).toEqual(group.canvas.blocks[0].frame)
  edit(session, { op: 'block.move', blockId: note.id, x: 1, y: 2 })
  expect(() => session.edit({ operationId: 'stale', expectedRevision: 3, operations: [
    { op: 'block.move', blockId: label.id, x: 100, y: 30 },
  ] })).toThrow('project-edit-conflict')
})

it('复制页面后，页底和独立图层各自保留已开放的读数与试算', async () => {
  const draft = fixture().snapshot()
  draft.files['a.html'] = '<output id="amount"></output>'
  draft.files['plot.html'] = '<div id="plot"></div>'
  draft.canvas.blocks.push({ id: 'plot', path: 'plot.html', pageId: 'a', shared: false,
    frame: { x: 20, y: 30, w: 300, h: 100, z: 2 } })
  const book = { path: 'data.xlsx', sheet: '实报' }
  draft.bindings.publicCells = [{ ...book, pages: ['a.html'], cells: ['A1'], frozen: { A1: 37 } }]
  draft.bindings.trials = [{ ...book, id: 'trial', pages: ['plot.html'], input: 'A2', outputs: ['B2'],
    minimum: 1, maximum: 2, frozen: { cells: { A2: 1 }, columns: { B2: [7, 14] } } }]
  const session = new ProjectEditSession(draft)
  const { operations, copies: [id] } = duplicatePages(draft, ['a'])
  const next = edit(session, ...operations)
  const cold = parseProjectDocuments(serializeProjectDocuments(next), next.files)
  const page = cold.deck.pages.find(p => p.id === id)!
  const plot = cold.canvas.blocks.find(b => b.pageId === id && b.id.endsWith(':plot'))!
  const sheets = await precomputeWorkbook(cold)
  const read = (path: string) => Function('const window = {};' + workbookScript(sheets, path) + ';return window.workbook')()
  for (const path of ['a.html', page.path]) {
    expect(read(path).sheet('实报').cell('A1')).toBe(37)
    expect(read(path).sheet('实报').trial).toBeUndefined()
  }
  expect(read(plot.path).sheet('实报').trial({ A2: 2 })).toEqual({ B2: 14 })
  expect(() => read(plot.path).sheet('实报').cell('A1')).toThrow('未开放单元格')
  expect(read('b.html')).toBeUndefined()
  expect(session.undo()).toBe(true)
  expect(session.snapshot().bindings).toEqual(draft.bindings)
})

it('跨稿冻结的公开读数脱开来源后可独立保存，识别并保留物理坐标上的零', () => {
  const project = fixture().snapshot()
  const row = { path: 'source.xlsx', sheet: '月报', cells: ['C7'], aliases: { C7: 'B7' }, frozen: { C7: 0 }, pages: ['b.html'] }
  project.bindings.publicCells = [row]
  const reopened = parseProjectDocuments(serializeProjectDocuments(project), project.files)
  expect(reopened.bindings.publicCells).toEqual([row])
  expect(Object.hasOwn(reopened.files, 'source.xlsx')).toBe(false)
})

it('工程内媒体替换保留裁段、字幕和播放格式，SVG 换源保留拖入行为', () => {
  const session = fixture()
  const media = { autoplay: true, muted: true, loop: true, volume: 0, playbackRate: 1.25, controls: false, fit: 'cover' } as const
  const change = { op: 'block.update', blockId: 'note' } as const
  const clip = { start: 1.5, end: 3 }
  const next = edit(session, { ...change, patch: { media } }, { op: 'block.trim', blockId: 'note', clip },
    { ...change, patch: { path: 'cut.mp4' } }, { op: 'block.update', blockId: 'label', patch: { path: 'box.svg' } })
  const reopened = parseProjectDocuments(serializeProjectDocuments(next), next.files)
  expect(reopened.canvas.blocks[2]).toMatchObject({ path: 'cut.mp4', media, captions: 'a.vtt', clip })
  expect(reopened.canvas.blocks[0].onClick?.dropBlockId).toBe('box')
  expect(() => edit(session, { ...change, patch: { path: 'box.svg' } })).toThrow('SVG')
  const reset = edit(session, { ...change, patch: { media: null, captions: null } })
  expect(reset.canvas.blocks[2]).not.toHaveProperty('media')
  expect(reset.canvas.blocks[2]).not.toHaveProperty('captions')
})
