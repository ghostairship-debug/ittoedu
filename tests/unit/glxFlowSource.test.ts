// @vitest-environment node
import { expect, it } from 'vitest'
import { parseProject, type ProjectData } from '../../src/core/v2/guolingProject'
import { prepareProjectEdit } from '../../src/core/v2/projectEdit'
import { flowEdges, flowGraph, flowSources, flowTriggers, flowWrite, type FlowEdit } from '../../src/renderer/glx/glxFlowSource'
import { readGlxGestures, writeGlxGesture } from '../../src/shared/html/v2/glxGesture'

const viewport = { x: 1, y: 2, w: 50, h: 50 }
const frame = { ...viewport, z: 1 }
function draft(source: string) {
  const ids = ['A', 'B', 'C']
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'test', title: '原件', entry: 'A.html' },
    deck: { navigation: 'authored', pages: ids.map(id => ({ id, path: id + '.html', title: id, width: 960, height: 720 })),
      toc: [{ pageIds: ids }] },
    canvas: { blocks: [], states: [], cameras: [{ id: 'detail', name: '细节', pageId: 'C', viewport }] },
    bindings: { links: [] },
    files: { 'A.html': source, 'B.html': '<p>第二页</p>', 'C.html': '<p>第三页</p>', 'x.png': Uint8Array.of(1) },
  })
}
function apply(project: ProjectData, edit: FlowEdit) {
  const { operations, changes } = flowWrite(project, edit)
  const data = structuredClone(project)
  for (const change of changes ?? []) {
    expect(change.before).toBe(data.files[change.path])
    data.files[change.path] = change.after
  }
  return operations.length ? prepareProjectEdit(data, 0, { operationId: 'flow', operations, expectedRevision: 0 }).next : parseProject(data)
}

it('retargets actual HTML call sites without changing siblings, conditions or authored page order', () => {
  const html = '<button data-jump="B" data-jump-when="[&quot;s&quot;]">条件</button>' +
    '<img alt="封面" data-jump="B"><button onclick="window.reader.go(&quot;B&quot;)">查看</button>'
  const p = draft(html)
  const { edges } = flowGraph(p)
  expect(edges.map(e => e.source)).toEqual(['条件', '封面', '查看'])
  const toC = apply(p, { edgeId: edges[1].id, from: 'A', to: 'C', cameraId: 'detail' })
  expect(flowEdges(toC)[1]).toMatchObject({ to: 'C', cameraId: 'detail' })
  expect(toC.files['A.html']).toContain('data-jump-when="[&quot;s&quot;]"')
  expect(toC.deck).toEqual(p.deck)
  const changed = apply(toC, { edgeId: edges[2].id, from: 'A', to: 'C' })
  expect(flowEdges(changed).map(e => e.to)).toEqual(['B', 'C', 'C'])
  expect(p.files['A.html']).toBe(html)
})

it('creates a drop with two new IDs, moves the source, copies, switches off and removes the individual action', () => {
  let p = draft('<p>拖我</p><p>到这里</p><button>重试</button>')
  const item = (name: string) => flowSources(p, 'A').find(s => s.source === name)!.id
  p = apply(p, { from: 'A', sourceId: item('拖我'), targetId: item('到这里'), trigger: 'drop', to: 'B' })
  const [drop] = flowEdges(p)
  expect(drop).toMatchObject({ source: '拖我', trigger: 'drop', to: 'B' })
  expect(drop.target).toBe(flowSources(p, 'A').find(s => s.source === '到这里')?.selector)
  p = apply(p, { edgeId: drop.id, from: 'A', sourceId: item('重试'), trigger: 'swipe-up', back: true })
  const [moved] = flowEdges(p)
  expect(moved).toMatchObject({ source: '重试', trigger: 'swipe-up', back: true })
  p = apply(p, { edgeId: moved.id, from: 'A', sourceId: item('拖我'), copy: true, trigger: 'dblclick', to: 'C', cameraId: 'detail' })
  const copied = flowEdges(p).find(e => e.to === 'C')!
  p = apply(p, { edgeId: copied.id, from: 'A', disabled: true })
  expect(flowEdges(p).find(e => e.id === copied.id)).toMatchObject({ disabled: true, cameraId: 'detail' })
  p = apply(p, { edgeId: copied.id, from: 'A', remove: true })
  expect(flowEdges(p)).toMatchObject([{ source: '重试', back: true }])
})

it('edits one branch without erasing conditions, timing, parallel actions or the fallback', () => {
  const source = writeGlxGesture('<button id="quiz">提交</button><input id="answer">', {
    selector: '#quiz', trigger: { kind: 'click' }, branches: [
      { when: [{ source: 'value', op: '==', target: '#answer', value: '42' }],
        actions: [{ kind: 'hide', target: '#quiz' }, { kind: 'page', target: 'B', delay: .5, parallel: true }] },
      { actions: [{ kind: 'back' }] },
    ],
  })
  const project = draft(source), [first] = flowEdges(project)
  const next = apply(project, { edgeId: first.id, from: 'A', to: 'C', disabled: true })
  const expected = readGlxGestures(source)
  Object.assign(expected[0].branches[0].actions[1], { target: 'C', disabled: true })
  expect(readGlxGestures(next.files['A.html'] as string)).toEqual(expected)
})

it('changes only one outlet placement and moves its action onto an image without losing emphasis', () => {
  const p = draft('<button onclick="window.reader.outlet(&quot;open&quot;)">查看</button>')
  p.canvas.blocks = [
    { id: 'copy', pageId: 'B', path: 'A.html', frame, shared: true, outlets: [{ id: 'open', pageId: 'C' }] },
    { id: 'pic', pageId: 'A', path: 'x.png', frame, shared: true, onClick: { emphasis: { seconds: .4 } } },
  ]
  p.deck.pages[0].outlets = [{ id: 'open', pageId: 'B' }]
  const second = flowEdges(p).find(e => e.blockId === 'copy')!
  const next = apply(p, { from: 'B', edgeId: second.id, back: true, disabled: true })
  expect(next.deck).toEqual(p.deck)
  expect(next.files).toEqual(p.files)
  expect(next.canvas.blocks[0].outlets).toEqual([{ id: 'open', back: true, disabled: true }])
  const enabled = apply(next, { from: 'B', edgeId: second.id, disabled: false })
  expect(enabled.canvas.blocks[0].outlets?.[0].disabled).toBe(false)
  const pic = flowSources(next, 'A').find(s => s.blockId === 'pic')!
  const moved = apply(next, { from: 'A', edgeId: second.id, sourceId: pic.id, to: 'C', cameraId: 'detail', disabled: false })
  expect(moved.canvas.blocks[0].outlets).toBeUndefined()
  expect(moved.canvas.blocks[1].onClick).toEqual({ pageId: 'C', cameraId: 'detail', emphasis: { seconds: .4 } })
})

it('does not invent navigation and marks relative steps and script traces as read-only', () => {
  const p = draft('<p>阅读</p><script>/* window.reader.go("C") */ function local(reader){reader.next()}</script>')
  expect(flowEdges(p)).toEqual([])
  p.files['A.html'] = '<button onclick="window.reader.next()">前进</button>' +
    '<script>window.addEventListener("keydown", () => window.reader.go("C"))</script>'
  const [relative, keyboard] = flowEdges(p)
  expect(relative).toMatchObject({ relative: 1, to: 'B', readonly: true })
  expect(keyboard).toMatchObject({ trigger: 'keyboard', to: 'C', readonly: true })
  expect(() => flowWrite(p, { edgeId: keyboard.id, from: 'A', to: 'B' })).toThrow('原程序')
  p.deck.pages.reverse()
  expect(flowEdges(p).find(e => e.relative)).toMatchObject({ broken: true, to: undefined })
})

it('moves a direct return onto a real placement and keeps all call sites on their one shared outlet', () => {
  const p = draft('<button onclick="window.reader.back()">返回</button>' +
    '<button onclick="window.reader.outlet(&quot;open&quot;)">查看</button>' +
    '<script>window.addEventListener("keydown", () => window.reader.outlet("open"))</script>')
  p.canvas.blocks.push({ id: 'pic', pageId: 'C', path: 'x.png', frame, shared: true })
  const { edges, sources } = flowGraph(p)
  const edit = { from: 'C', edgeId: edges[0].id, sourceId: sources.find(s => s.blockId === 'pic')!.id }
  const batch = flowWrite(p, edit)
  expect(batch.changes).toHaveLength(1)
  expect(batch.operations).toMatchObject([{ op: 'block.update', blockId: 'pic', patch: { onClick: { back: true } } }])
  const moved = apply(p, edit)
  expect(flowEdges(moved)).toMatchObject([{ from: 'C', back: true }])
  const outlet = sources.find(s => s.outlet === 'open')!
  const connected = apply(moved, { from: 'A', sourceId: outlet.id, to: 'B' })
  const calls = flowEdges(connected).filter(e => e.outlet)
  expect(calls.map(e => e.trigger)).toEqual(['click', 'keyboard'])
  const redirected = apply(connected, { from: 'A', edgeId: calls[1].id, to: 'C' })
  expect(redirected.deck.pages[0].outlets).toEqual([{ id: 'open', pageId: 'C' }])
  expect(redirected.files).toEqual(connected.files)
})

it('retains a placed SVG drop target and emphasis, and carries a swipe between a file and an image', () => {
  const project = draft('<button>封面</button>')
  project.files['label.svg'] = '<svg xmlns="http://www.w3.org/2000/svg"/>'
  project.canvas.blocks.push(
    { id: 'svg', pageId: 'A', path: 'label.svg', frame, shared: true, onClick: { emphasis: { seconds: .6 } } },
    { id: 'pic', pageId: 'A', path: 'x.png', frame, shared: true, name: '答案框' },
    { id: 'elsewhere', pageId: 'B', path: 'x.png', frame, shared: true },
  )
  const sources = flowSources(project, 'A')
  const svg = sources.find(s => s.blockId === 'svg')!
  expect(flowTriggers(svg).map(t => t.value)).toContain('drop')
  const attach = { from: 'A', sourceId: svg.id, trigger: 'drop', to: 'B' }
  expect(() => flowWrite(project, { ...attach, dropBlockId: 'elsewhere' })).toThrow('拖入目标')
  let p = apply(project, { ...attach, dropBlockId: 'pic' })
  const [drop] = flowEdges(p)
  expect(drop).toMatchObject({ triggerLabel: '拖入 答案框', dropBlockId: 'pic', canTrigger: true })
  p = apply(p, { edgeId: drop.id, from: 'A', to: 'C', cameraId: 'detail', disabled: true })
  expect(p.canvas.blocks[0].onClick).toEqual({ pageId: 'C', cameraId: 'detail', disabled: true,
    trigger: 'drop', dropBlockId: 'pic', emphasis: { seconds: .6 } })
  p = apply(p, { edgeId: drop.id, from: 'A', trigger: 'swipe-right', disabled: false })
  expect(p.canvas.blocks[0].onClick?.dropBlockId).toBeUndefined()
  expect(p.canvas.blocks[0].onClick?.disabled).toBe(false)
  p = apply(p, { edgeId: drop.id, from: 'A', sourceId: sources.find(s => s.source === '封面')!.id })
  const [html] = flowEdges(p)
  expect(html).toMatchObject({ kind: 'element', trigger: 'swipe-right', cameraId: 'detail' })
  p = apply(p, { edgeId: html.id, from: 'A', sourceId: sources.find(s => s.blockId === 'pic')!.id })
  expect(p.canvas.blocks[1].onClick).toEqual({ pageId: 'C', cameraId: 'detail', trigger: 'swipe-right' })
})
