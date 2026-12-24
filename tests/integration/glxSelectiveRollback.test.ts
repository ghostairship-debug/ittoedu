// @vitest-environment node
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ElementChangeTracker } from '../../src/main/workbench/execution/ElementChangeTracker'
import { ExecutionChangeReviewService } from '../../src/main/workbench/review/ExecutionChangeReviewService'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { block, programSession } from '../helpers/glxProgramSession'
import { isolateInScene } from '../../src/renderer/glx/glxSceneEdits'
import { roster } from '../helpers/glxOfficeSession'

async function setup() {
  const h = await programSession({ 'a.html': '<p>甲</p>', 'b.html': '<p>乙</p>' })
  expect(await h.project(['a', 'b'].map(id => ({ op: 'block.place', block: block(id, id + '.html') })))).toMatchObject({ kind: 'read' })
  await h.author('a.html', '甲', '甲的未存稿')
  return h
}

it('L04 uses every accepted field on a multi-selection, leaves human edits in place and redoes only the partial inverse', async () => {
  const h = await setup()
  const tracker = new ElementChangeTracker('card', h.documentId, ['a', 'b'].map(instanceId => ({
    kind: 'course-instance' as const, surfaceId: 'start', instanceId,
  })), h.owner, h.owner.read())
  tracker.bindRun(h.runId)
  try {
    await h.file('patch', { path: 'a.html', oldText: '甲的未存稿', newText: 'AI 文案' })
    expect(await h.project([
      { op: 'block.move', blockId: 'a', x: 123, y: 234 },
      { op: 'block.update', blockId: 'b', patch: { opacity: 0.5, rotation: 25, fit: 'scale', sourceWidth: 1280, sourceHeight: 720 } },
      { op: 'outlet.set', pageId: 'start', blockId: 'b', id: 'again', target: { pageId: 'start' } },
    ])).toMatchObject({ kind: 'read' })
    tracker.finish()
    expect(tracker.view('turn').target).toBeUndefined()
    const hand = h.snapshot()
    hand.canvas.blocks[0]!.frame.x = 777
    hand.canvas.blocks[1]!.opacity = 0.8
    hand.canvas.blocks[1]!.sourceHeight = 800
    hand.canvas.blocks[1]!.outlets!.push({ id: 'manual', pageId: 'start' })
    hand.files['b.html'] = '<p>乙的手改</p>'
    await h.session.commit(hand, h.session.revision)
    const revision = h.session.revision
    const view = tracker.view('turn')
    expect(view.fields).toEqual(expect.arrayContaining(['原件源码', 'a 纵坐标', '跳过 a 横坐标', 'b 旋转', '跳过 b 透明度', 'b 互动出口']))
    expect(await tracker.revert('turn', 'undo')).toMatchObject({ status: 'applied', change: { state: 'undone' } })
    expect(h.session.revision).toBe(revision + 1)
    expect(h.snapshot().files).toMatchObject({ 'a.html': '<p>甲的未存稿</p>', 'b.html': '<p>乙的手改</p>' })
    const [a, b] = h.snapshot().canvas.blocks
    expect(a!.frame).toMatchObject({ x: 777, y: 40 })
    expect(b!.opacity).toBe(0.8)
    expect(b!.rotation).toBeUndefined()
    expect(b!.sourceWidth).toBeUndefined()
    expect(b!.sourceHeight).toBe(800)
    expect(b!.fit).toBeUndefined()
    expect(b!.outlets).toEqual([{ id: 'manual', pageId: 'start' }])
    expect(await tracker.revert('turn', 'redo')).toMatchObject({ status: 'applied' })
    expect(h.snapshot()).toEqual(hand)
  } finally { tracker.dispose() }
})

it('L04 restores an isolated step, nested layer fields and its initial choice while preserving later manual values', async () => {
  const h = await setup()
  const step = { id: 'first', pageId: 'start', name: '展示', initial: true, background: { color: '#eee' } }
  expect(await h.project([
    { op: 'state.add', state: step },
    { op: 'state.add', state: { id: 'other', pageId: 'start', name: '另一页' } },
    { op: 'block.place', block: block('c', 'b.html') },
  ])).toMatchObject({ kind: 'read' })
  const project = h.snapshot()
  const { id, operations } = isolateInScene(project, step, project.canvas.blocks[0]!)
  expect(await h.project(operations)).toMatchObject({ kind: 'read' })
  const copy = h.snapshot().canvas.blocks.find(item => item.id === id)!
  const tracker = new ElementChangeTracker('step', h.documentId, [
    { kind: 'course-instance', surfaceId: 'start', stateId: 'first', instanceId: id },
  ], h.owner, h.owner.read())
  tracker.bindRun(h.runId)
  try {
    expect(await h.project([
      { op: 'block.move', blockId: id, x: 200, y: 300 },
      { op: 'block.update', blockId: id, patch: { rotation: 27, opacity: 0.7, groupId: 'outer', subgroups: ['inner'] } },
      { op: 'state.update', stateId: 'first', patch: { initial: false, visibleBlockIds: [id, 'c'], background: { color: '#ff0' } } },
      { op: 'state.update', stateId: 'other', patch: { initial: true } },
    ])).toMatchObject({ kind: 'read' })
    tracker.finish()
    const hand = h.snapshot(), live = hand.canvas.blocks.find(item => item.id === id)!
    live.frame.x = 411
    live.opacity = 0.45
    live.subgroups = ['human']
    hand.canvas.states[0]!.visibleBlockIds = [id]
    hand.files[copy.path] = '<p>后续手改</p>'
    await h.session.commit(hand, h.session.revision)
    expect(await tracker.revert('step', 'undo')).toMatchObject({ status: 'applied' })
    const reverted = h.snapshot()
    expect(reverted.canvas.states[0]).toMatchObject({ initial: true, visibleBlockIds: [id, 'b'], background: { color: '#eee' } })
    expect(reverted.canvas.states[1]!.initial).toBeUndefined()
    const item = reverted.canvas.blocks.find(item => item.id === id)!
    expect(item).toMatchObject({ frame: { x: 411, y: 40 }, opacity: 0.45, groupId: 'outer', subgroups: ['human'], stepSourceId: 'a' })
    expect(item.rotation).toBeUndefined()
    expect(reverted.files[copy.path]).toBe('<p>后续手改</p>')
    expect(await tracker.revert('step', 'redo')).toMatchObject({ status: 'applied' })
    expect(h.snapshot()).toEqual(hand)
  } finally { tracker.dispose() }
})

it('L04 never hides a new private step copy that the author edited after isolation', async () => {
  const h = await setup()
  const step = { id: 'one', pageId: 'start', name: '第一步' }
  await h.project([{ op: 'state.add', state: step }])
  const project = h.snapshot()
  const { id, operations } = isolateInScene(project, step, project.canvas.blocks[0]!)
  const tracker = new ElementChangeTracker('step', h.documentId, [
    { kind: 'course-surface', surfaceId: 'start', stateId: 'one' },
  ], h.owner, h.owner.read())
  tracker.bindRun(h.runId)
  try {
    expect(await h.project([...operations, { op: 'state.update', stateId: 'one', patch: { background: { color: '#aaa' } } }]))
      .toMatchObject({ kind: 'read' })
    tracker.finish()
    const hand = h.snapshot()
    hand.canvas.blocks.find(item => item.id === id)!.frame.y = 77
    await h.session.commit(hand, h.session.revision)
    expect(await tracker.revert('step', 'undo')).toMatchObject({ status: 'applied',
      change: { fields: expect.arrayContaining(['跳过 步骤 第一步 显隐 a']) } })
    expect(h.snapshot().canvas.states[0]).toEqual({ ...step, visibleBlockIds: [id, 'b'] })
    expect(h.snapshot().canvas.blocks.find(item => item.id === id)!.frame.y).toBe(77)
  } finally { tracker.dispose() }
})

it('L04 reviews real project.edit and project file.patch receipts, including after another hand edit', async () => {
  const h = await setup()
  const edit = await h.project([{ op: 'block.move', blockId: 'a', x: 123, y: 234 }])
  const patch = await h.raw('patch', { path: 'a.html', oldText: '甲的未存稿', newText: 'AI 修改' })
  const tools = [edit, patch].map((result, i): ExecutionToolRecord => ({
    callId: String(i), providerCallId: String(i), requestId: 'request', call: { name: i ? 'file.patch' : 'project.edit', input: {} },
    state: 'returned', result,
  }))
  const run = { runId: h.runId, tools } as ExecutionRunRecord
  const review = new ExecutionChangeReviewService(h.host, join(h.root, 'review'))
  const hand = h.snapshot()
  hand.canvas.blocks[0]!.frame.x = 555
  await h.session.commit(hand, h.session.revision)
  const { entries } = await review.inspect(run)
  expect(entries).toMatchObject([
    { availability: 'ready', reason: expect.stringContaining('跳过 a 横坐标') },
    { availability: 'ready', reason: '原件源码' },
  ])
  const authority = { workspaceRoot: h.root, permission: 'workspace' as const }
  expect(await review.rollback(run, '0', { ...authority, permission: 'read-only' })).toMatchObject({ status: 'unavailable' })
  expect(await review.rollback(run, '0', authority)).toMatchObject({ status: 'reverted', message: expect.stringContaining('跳过 a 横坐标') })
  expect(h.snapshot().canvas.blocks[0]!.frame).toMatchObject({ x: 555, y: 40 })
  expect(await review.rollback(run, '1', authority)).toMatchObject({ status: 'reverted' })
  expect(h.snapshot().files['a.html']).toBe('<p>甲的未存稿</p>')
  expect(await review.rollback(run, '1', authority)).toMatchObject({ status: 'conflict' })
  expect((await review.inspect({ ...run, runId: 'foreign' })).entries.every(entry => entry.availability === 'conflict')).toBe(true)
})

it('L04 can undo a style while leaving the later human text of the very same element', async () => {
  const h = await setup()
  const tracker = new ElementChangeTracker('card', h.documentId, {
    kind: 'course-instance', surfaceId: 'start', instanceId: 'a',
  }, h.owner, h.owner.read())
  try {
    tracker.bindRun(h.runId)
    await h.file('patch', { path: 'a.html', oldText: '<p>甲的未存稿</p>', newText: '<p style="color:red">AI 用词</p>' })
    tracker.finish()
    await h.author('a.html', 'AI 用词', '手改保留')
    expect(await tracker.revert('card', 'undo', true)).toMatchObject({
      status: 'applied', change: { fields: expect.arrayContaining(['跳过 a.html 文字']) },
    })
    expect(h.snapshot().files['a.html']).toBe('<p>手改保留</p>')
    expect(await tracker.revert('card', 'redo')).toMatchObject({ status: 'applied' })
    expect(h.snapshot().files['a.html']).toBe('<p style="color:red">手改保留</p>')
  } finally { tracker.dispose() }
})

it.each(['patch', 'write'])('L04 a %s based on an actual unsaved read merges disjoint changes and compares same-field proposals', async verb => {
  const h = await programSession({ 'index.html': '<p id="first">初稿</p><p id="last">尾注</p>' })
  await h.author('index.html', '初稿', '未存稿')
  const input = (version: string, oldText: string, newText: string, content: string) => ({
    source: 'project', path: 'index.html', ...(verb === 'patch' ? { oldText, newText }
      : { mode: 'replace', expectedVersion: version, content: content.replace(oldText, newText) }),
  })
  const first = await h.file('read', { path: 'index.html' })
  await h.author('index.html', '尾注', '手改尾注')
  expect(await h.raw(verb, input(first.version, '未存稿', '新文案', first.content))).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(h.snapshot().files['index.html']).toBe('<p id="first">新文案</p><p id="last">手改尾注</p>')
  const second = await h.file('read', { path: 'index.html' })
  await h.author('index.html', '新文案', '用户定稿')
  const revision = h.session.revision
  const change = input(second.version, '新文案', 'AI 提议', second.content)
  const result = await h.raw(verb, change)
  expect(result).toMatchObject({ kind: 'error', code: 'version-conflict' })
  expect(h.session.revision).toBe(revision)
  expect(h.snapshot().files['index.html']).toContain('用户定稿')
  const review = new ExecutionChangeReviewService(h.host, join(h.root, 'review'))
  const tool: ExecutionToolRecord = { callId: 'conflict', requestId: 'request', providerCallId: 'call',
    state: 'returned', call: { name: 'file.' + verb, input: change }, result }
  const run = { runId: h.runId, tools: [tool] } as ExecutionRunRecord
  expect((await review.inspect(run)).entries[0]).toMatchObject({ status: 'failed', availability: 'conflict',
    preview: { before: expect.stringContaining('用户定稿'), after: expect.stringContaining('AI 提议') } })
})

it('L04 undoes whole-placement click targets and emphasis independently on two instances of one image', async () => {
  const h = await programSession({ 'icon.svg': '<svg/>' })
  const ids = ['front', 'back']
  expect(await h.project(ids.map(id => ({ op: 'block.place', block: block(id, 'icon.svg') })))).toMatchObject({ kind: 'read' })
  const tracker = new ElementChangeTracker('conversation', h.documentId, [], h.owner, h.owner.read())
  tracker.bindRun(h.runId)
  try {
    const onClick = { pageId: 'start', emphasis: { seconds: 0.3 } }
    expect(await h.project(ids.map(blockId => ({ op: 'block.update', blockId, patch: { onClick } })))).toMatchObject({ kind: 'read' })
    tracker.finish()
    const manual = h.snapshot()
    manual.canvas.blocks[1]!.onClick!.emphasis!.seconds = 1
    await h.session.commit(manual, h.session.revision)
    expect(await tracker.revert('submit', 'undo')).toMatchObject({ status: 'applied',
      change: { fields: expect.arrayContaining(['跳过 back 单击强调', 'back 单击跳转', 'front 单击强调']) } })
    const [front, back] = h.snapshot().canvas.blocks
    expect(front!.onClick).toBeUndefined()
    expect(back!.onClick).toEqual({ emphasis: { seconds: 1 } })
    expect(await tracker.revert('submit', 'redo')).toMatchObject({ status: 'applied' })
    expect(h.snapshot()).toEqual(manual)
  } finally { tracker.dispose() }
})

it('L04 restores back, navigation and transition fields while retaining a later manual toggle, timing and graph coordinate', async () => {
  const h = await programSession({ 'icon.svg': '<svg/>' })
  expect(await h.project([
    { op: 'block.place', block: { ...block('icon', 'icon.svg'), onClick: { back: true } } },
    { op: 'block.place', block: { ...block('removed', 'icon.svg'), onClick: { back: true } } },
    { op: 'outlet.set', pageId: 'start', id: 'exit', target: { pageId: 'start' } },
    { op: 'page.update', pageId: 'start', patch: { transition: { effect: 'fade', seconds: 0.2 }, flowPosition: { x: 10, y: 20 } } },
  ])).toMatchObject({ kind: 'read' })
  const tracker = new ElementChangeTracker('conversation', h.documentId, [], h.owner, h.owner.read())
  tracker.bindRun(h.runId)
  try {
    expect(await h.project([
      { op: 'block.update', blockId: 'icon', patch: { onClick: { pageId: 'start', disabled: true } } },
      { op: 'block.update', blockId: 'removed', patch: { onClick: { emphasis: { seconds: 0.3 } } } },
      { op: 'outlet.set', pageId: 'start', id: 'exit', target: { back: true } },
      { op: 'page.update', pageId: 'start', patch: { transition: { effect: 'slide', seconds: 0.4 }, flowPosition: { x: 100, y: 200 } } },
    ])).toMatchObject({ kind: 'read' })
    tracker.finish()
    const manual = h.snapshot(), page = manual.deck.pages[0]!
    page.transition!.seconds = 0.9
    page.flowPosition!.x = 999
    page.outlets![0]!.disabled = true
    delete manual.canvas.blocks[1]!.onClick
    await h.session.commit(manual, h.session.revision)
    expect(await tracker.revert('submit', 'undo')).toMatchObject({ status: 'applied' })
    expect(h.snapshot().canvas.blocks[0]!.onClick).toEqual({ back: true })
    expect(h.snapshot().canvas.blocks[1]!.onClick).toBeUndefined()
    expect(h.snapshot().deck.pages[0]).toMatchObject({ transition: { effect: 'fade', seconds: 0.9 }, flowPosition: { x: 999, y: 20 },
      outlets: [{ id: 'exit', pageId: 'start', disabled: true }] })
    expect(h.snapshot().deck.pages[0]!.outlets![0]).not.toHaveProperty('back')
    expect(await tracker.revert('submit', 'redo')).toMatchObject({ status: 'applied' })
    expect(h.snapshot()).toEqual(manual)
  } finally { tracker.dispose() }
})

it.each([false, true])('L04 restores camera ownership and timing without clearing a third initial camera (manual switch %s)', async switched => {
  const h = await programSession({ 'icon.svg': '<svg/>' })
  const viewport = { x: 0, y: 0, w: 220, h: 140 }
  expect(await h.project([
    { op: 'block.place', block: block('icon', 'icon.svg') },
    { op: 'camera.add', camera: { id: 'a', name: 'A', pageId: 'start', viewport, initial: true } },
    { op: 'camera.add', camera: { id: 'b', name: 'B', pageId: 'start', blockId: 'icon' } },
    { op: 'camera.add', camera: { id: 'c', name: 'C', pageId: 'start', viewport } },
  ])).toMatchObject({ kind: 'read' })
  const tracker = new ElementChangeTracker('conversation', h.documentId, [], h.owner, h.owner.read())
  tracker.bindRun(h.runId)
  try {
    expect(await h.project([
      { op: 'camera.update', cameraId: 'b', index: 0, patch: { initial: true, viewport, seconds: 0.4, easing: 'ease-out' } },
      { op: 'camera.update', cameraId: 'a', patch: { viewport: { ...viewport, x: 17, y: 24 } } },
    ])).toMatchObject({ kind: 'read' })
    tracker.finish()
    const manual = h.snapshot(), cameras = manual.canvas.cameras
    expect(cameras.map(c => c.id)).toEqual(['b', 'a', 'c'])
    cameras[1]!.viewport!.x = 180
    cameras[0]!.seconds = 1
    if (switched) {
      delete cameras[0]!.initial
      cameras[2]!.initial = true
    }
    await h.session.commit(manual, h.session.revision)
    expect(await tracker.revert('submit', 'undo')).toMatchObject({ status: 'applied' })
    const live = h.snapshot().canvas.cameras
    expect(live.map(c => c.id)).toEqual(['a', 'b', 'c'])
    expect(live.filter(c => c.initial).map(c => c.id)).toEqual([switched ? 'c' : 'a'])
    expect(live[0]!.viewport).toEqual({ ...viewport, x: 180 })
    expect(live[1]!.blockId).toBe('icon')
    expect(live[1]!.viewport).toBeUndefined()
    expect(live[1]!.seconds).toBe(1)
    expect(live[1]!.easing).toBeUndefined()
    expect(await tracker.revert('submit', 'redo')).toMatchObject({ status: 'applied' })
    expect(h.snapshot()).toEqual(manual)
  } finally { tracker.dispose() }
})

it('L04 restores the Office placement and page thumbnail without changing later layout or title edits', async () => {
  const h = await programSession({ 'names.xlsx': await roster(), 'index.html': '<p id="intro">介绍</p><p id="detail">细节</p>' })
  const original = { format: 'xlsx' as const, sheet: '原表', range: 'A1:B2' }
  expect(await h.project([
    { op: 'block.place', block: { ...block('names', 'names.xlsx'), officeView: original } },
    { op: 'page.update', pageId: 'start', patch: { thumbnail: { kind: 'element', id: 'intro' } } },
  ])).toMatchObject({ kind: 'read' })
  const tracker = new ElementChangeTracker('turn', h.documentId, [], h.owner, h.owner.read())
  tracker.bindRun(h.runId)
  try {
    expect(await h.project([
      { op: 'block.update', blockId: 'names', patch: { officeView: { ...original, range: 'A1:B3' } } },
      { op: 'page.update', pageId: 'start', patch: { thumbnail: { kind: 'element', id: 'detail' } } },
    ])).toMatchObject({ kind: 'read' })
    tracker.finish()
    const manual = h.snapshot()
    manual.deck.pages[0]!.title = '后来手改页名'
    manual.canvas.blocks[0]!.rotation = 25
    await h.session.commit(manual, h.session.revision)
    expect(await tracker.revert('submit', 'undo')).toMatchObject({ status: 'applied' })
    expect(h.snapshot().deck.pages[0]).toMatchObject({ title: '后来手改页名', thumbnail: { kind: 'element', id: 'intro' } })
    expect(h.snapshot().canvas.blocks[0]).toMatchObject({ officeView: original, rotation: 25 })
    expect(await tracker.revert('submit', 'redo')).toMatchObject({ status: 'applied' })
    expect(h.snapshot()).toEqual(manual)
  } finally { tracker.dispose() }
})

it('L04 restores the gesture separately from navigation, keeps later hand edits and never converts a missing drop zone into a click', async () => {
  const h = await programSession({ 'icon.svg': '<svg/>' })
  const drop = { trigger: 'drop' as const, dropBlockId: 'zone', back: true }
  expect(await h.project([
    { op: 'block.place', block: block('zone', 'icon.svg') },
    { op: 'block.place', block: { ...block('left', 'icon.svg'), onClick: { trigger: 'swipe-left', pageId: 'start' } } },
    { op: 'block.place', block: { ...block('right', 'icon.svg'), onClick: { trigger: 'swipe-right', back: true } } },
    { op: 'block.place', block: { ...block('old', 'icon.svg'), onClick: drop } },
  ])).toMatchObject({ kind: 'read' })
  const tracker = new ElementChangeTracker('turn', h.documentId, [], h.owner, h.owner.read())
  tracker.bindRun(h.runId)
  try {
    expect(await h.project([
      { op: 'block.update', blockId: 'left', patch: { onClick: drop } },
      { op: 'block.update', blockId: 'right', patch: { onClick: { trigger: 'dblclick', pageId: 'start' } } },
      { op: 'block.update', blockId: 'old', patch: { onClick: null } },
    ])).toMatchObject({ kind: 'read' })
    tracker.finish()
    const manual = h.snapshot()
    manual.canvas.blocks.shift()
    manual.canvas.blocks[0]!.onClick = { trigger: 'swipe-up', back: true, disabled: true, emphasis: { seconds: 1.2 } }
    manual.canvas.blocks[1]!.onClick = { trigger: 'dblclick', pageId: 'start', disabled: true }
    await h.session.commit(manual, h.session.revision)
    expect(await tracker.revert('submit', 'undo')).toMatchObject({ status: 'applied',
      change: { fields: expect.arrayContaining(['跳过 old 触发方式', '跳过 left 触发方式', 'right 触发方式']) } })
    const [left, right, old] = h.snapshot().canvas.blocks
    expect(left!.onClick).toEqual({ trigger: 'swipe-up', pageId: 'start', disabled: true, emphasis: { seconds: 1.2 } })
    expect(right!.onClick).toEqual({ trigger: 'swipe-right', back: true, disabled: true })
    expect(old!.onClick).toBeUndefined()
    expect(await tracker.revert('submit', 'redo')).toMatchObject({ status: 'applied' })
    expect(h.snapshot()).toEqual(manual)
  } finally { tracker.dispose() }
})
