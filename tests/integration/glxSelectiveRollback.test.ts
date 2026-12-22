// @vitest-environment node
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ElementChangeTracker } from '../../src/main/workbench/execution/ElementChangeTracker'
import { ExecutionChangeReviewService } from '../../src/main/workbench/review/ExecutionChangeReviewService'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { block, programSession } from '../helpers/glxProgramSession'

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
