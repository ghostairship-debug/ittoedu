// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { parseProject } from '../../../src/core/v2/guolingProject'
import { writeGlxGesture } from '../../../src/shared/html/v2/glxGesture'
import { GlxDeliveryDialog } from '../../../src/renderer/glx/GlxDeliveryDialog'
import { checkGlxPaths, pathEvidence } from '../../../src/renderer/glx/glxPathCheck'
import { GlxReachability } from '../../../src/renderer/glx/GlxReachability'

afterEach(cleanup)

function draft(...pages: string[]) {
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'reader', title: '答题', entry: 'p1.html' },
    deck: {
      navigation: 'authored', showControls: false, showToc: false,
      pages: pages.map((_, i) => ({ id: 'p' + (i + 1), title: '章节' + (i + 1), path: 'p' + (i + 1) + '.html', width: 900, height: 600 })),
      toc: [{ pageIds: pages.map((_, i) => 'p' + (i + 1)) }],
    },
    canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
    files: Object.fromEntries(pages.map((source, i) => ['p' + (i + 1) + '.html', '<html><body>' + source + '</body></html>'])),
  })
}

it('checks keyboard-only, missing and unknown branches separately and never prescribes a control on an ending', () => {
  const p = draft('<script>document.addEventListener("keydown", () => reader.go("p2"));reader.go(getTarget())</script>' +
    '<span data-jump="missing">错误</span>', '<p>结束</p>')
  const graph = pathEvidence(p)
  const result = checkGlxPaths(p, graph)
  expect(result.issues.map(x => x.detail)).toEqual(['目标页不存在'])
  expect(result.review.map(x => x.detail)).toContainEqual(expect.stringMatching(/键盘.*未验证/))
  expect(result.review.map(x => x.detail)).toContain('未确认实际去向')
  expect(result.possible.has('p2')).toBe(false)
  const single = draft('<p>独立海报</p>')
  const poster = checkGlxPaths(single, pathEvidence(single))
  expect(poster.issues).toEqual([])
  expect(poster.notes[0].title).toContain('可作终点')
})

it('locates a verified keyboard-only leg when the user marks it mandatory or selects a destination beyond it', () => {
  const p = draft('<script>document.addEventListener("keydown", () => reader.go("p2"))</script>',
    '<span data-jump="p3">结果</span>', '<p>结束</p>')
  const onLocate = vi.fn()
  const graph = pathEvidence(p)
  const keyboard = graph.edges.find(edge => edge.trigger === 'keyboard')!
  const trail = [{ from: 'p1', to: 'p2', trigger: 'keydown', input: 'keyboard' }]
  expect(checkGlxPaths(p, graph, 'p1', 'p3').issues).toEqual([])
  expect(checkGlxPaths(p, graph, 'p1', 'p3', trail).keyboardOnly.has(keyboard.id)).toBe(true)
  render(<GlxReachability project={p} trail={trail} onLocate={onLocate} />)
  fireEvent.click(screen.getByRole('button', { name: '检查路径' }))
  expect(screen.queryByText(/作品尚未达标/)).toBeNull()
  fireEvent.change(screen.getByLabelText('检查目标'), { target: { value: 'edge:' + keyboard.id } })
  expect(screen.getByText(/作品尚未达标/)).toBeVisible()
  expect(screen.getByText(/必经操作实测只靠键盘/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '定位连线' }))
  expect(onLocate).toHaveBeenCalledWith('p1', keyboard.id, undefined)
})

it('does not turn an untested branch, alternative route, or ambiguous keyboard record into a failed work', () => {
  const key = '<script>document.addEventListener("keydown", () => reader.go("p2"))</script>'
  const trail = [{ from: 'p1', to: 'p2', trigger: 'keydown', input: 'keyboard' }]
  for (const source of [key + '<a data-jump="p2">点这里</a>', key + key, key + '<a data-jump="p3">直接查看结果</a>']) {
    const p = draft(source, '<span data-jump="p3">结果</span>', '<p>结束</p>')
    const report = checkGlxPaths(p, pathEvidence(p), 'p1', 'p3', trail)
    expect(report.issues).toEqual([])
    expect(report.review.some(line => line.detail.includes('未验证'))).toBe(true)
  }
})

it('keeps an unknown program branch and an unrelated pointer record separate from a required keyboard operation', () => {
  const p = draft('<script>document.addEventListener("keydown", () => reader.go("p2"))</script>' +
    '<button id="other" onclick="reader.go(getTarget())">试试别的</button>', '<p>目标</p>')
  const graph = pathEvidence(p)
  const keyboard = graph.edges.find(edge => edge.trigger === 'keyboard')!
  const report = checkGlxPaths(p, graph, 'p1', '', [
    { from: 'p1', to: 'p2', trigger: 'keydown', input: 'keyboard' },
    { from: 'p1', to: 'p2', trigger: 'click', input: 'touch', selector: '#other' },
  ], keyboard.id)
  expect(report.keyboardOnly.has(keyboard.id)).toBe(true)
  expect(report.review.map(line => line.detail)).toContain('未确认实际去向')
  expect(report.successful.size).toBe(0)
})

it('keeps intentional cycles, distinguishes exits and tests actual back history only at the chosen start', () => {
  const p = draft('<a data-jump="p2">打开</a>', '<a data-jump="p1">重新探索</a><a data-jump="p3">题解</a>' +
    '<button onclick="reader.back()">返回</button>', '<p>完成</p>')
  const graph = pathEvidence(p)
  const result = checkGlxPaths(p, graph, 'p1', 'p3')
  expect(result.issues).toEqual([])
  expect(result.notes.find(x => x.title.startsWith('回路'))?.detail).toContain('有已知出口')
  expect(checkGlxPaths(p, graph, 'p2').issues.some(x => x.detail.includes('没有来处'))).toBe(true)
  const loop = draft('<a data-jump="p2">详情</a>', '<a data-jump="p1">首页</a>')
  expect(checkGlxPaths(loop, pathEvidence(loop)).notes[0].detail).toContain('允许循环探索')
})

it('requires physical input, exact placement and an actual destination, preserving failed attempts and retries', () => {
  const p = draft('', '')
  p.files['图.png'] = new Uint8Array([1])
  for (const z of [1, 2]) p.canvas.blocks.push({ id: 'b' + z, path: '图.png', pageId: 'p1', shared: true,
    frame: { x: 10, y: 10, w: 100, h: 100, z }, onClick: { pageId: 'p2' } })
  const evidence = pathEvidence(p)
  const step = { from: 'p1', to: 'p2', blockId: 'b1', placement: true }
  const onlyApi = checkGlxPaths(p, evidence, 'p1', '', [step, { ...step, input: 'keyboard' }, { ...step, input: 'mouse', to: 'p1' }])
  expect(onlyApi.successful.size).toBe(0)
  expect(onlyApi.review.find(item => item.blockId === 'b1')?.detail).toContain('覆盖')
  const retry = checkGlxPaths(p, evidence, 'p1', '', [{ ...step, issue: '落点不符', input: 'touch' }, { ...step, input: 'touch' }])
  expect(retry.records).toHaveLength(2)
  expect(retry.records[0].detail).toContain('落点不符')
  expect(retry.issues).toHaveLength(0)
  expect(retry.successful.size).toBe(1)
  expect(retry.review.map(x => x.blockId)).toEqual(['b2'])
})

it('locates the exact broken edge and launches a trial from a selected page without changing the manuscript', () => {
  const p = draft('<span data-jump="gone">错误</span>', '')
  const onLocate = vi.fn(), onTry = vi.fn()
  render(<GlxReachability project={p} pageId="p2" onLocate={onLocate} onTry={onTry} />)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  click('检查路径')
  click('定位连线')
  expect(onLocate).toHaveBeenCalledWith('p1', pathEvidence(p).edges[0].id, undefined)
  click('检查路径')
  fireEvent.change(screen.getByLabelText('起点'), { target: { value: 'p2' } })
  click('从起点试走')
  expect(onTry).toHaveBeenCalledWith('p2')
  expect(p.manifest.entry).toBe('p1.html')
})

it('matches a swipe at pointer release only when the actual branch is unambiguous', () => {
  const p = draft('<p id="hint">滑动查看反馈</p>', '<p>反馈</p>')
  const update = (direction: 'left' | 'right') => {
    p.files['p1.html'] = writeGlxGesture(String(p.files['p1.html']), { selector: '#hint', trigger: { kind: 'swipe', direction },
      branches: [{ actions: [{ kind: 'page', target: 'p2' }] }] })
  }
  update('left')
  const touch = { from: 'p1', to: 'p2', trigger: 'pointerup', input: 'touch', selector: '#hint' }
  const report = checkGlxPaths(p, pathEvidence(p), 'p1', '', [touch])
  expect(report.successful.size).toBe(1)
  expect(report.records[0].detail).toContain('向左滑动')
  update('right')
  const ambiguous = checkGlxPaths(p, pathEvidence(p), 'p1', '', [touch])
  expect(ambiguous.successful.size).toBe(0)
  expect(ambiguous.records[0].detail).toContain('未对应到具体连线')
})

it('does not trigger an export, discard choices or close delivery when leaving a nested path inspection', () => {
  const p = draft('<script>reader.back()</script>')
  const deliver = vi.fn(), close = vi.fn()
  render(<GlxDeliveryDialog project={p} files={Object.keys(p.files)} protectedByPassword={false}
    onClose={close} deliver={deliver} />)
  fireEvent.click(screen.getByLabelText('增强档'))
  fireEvent.change(screen.getByLabelText('可见水印'), { target: { value: '草稿' } })
  fireEvent.click(screen.getByRole('button', { name: '检查路径' }))
  const dialog = screen.getByRole('dialog', { name: '无键盘路径检查' })
  expect(within(dialog).getByText(/没有来处/)).toBeVisible()
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(screen.getByLabelText('可见水印')).toHaveValue('草稿')
  expect(deliver).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
})

it('takes delivery repair to the actual visible placement of a scoped global object', async () => {
  const p = draft('', '')
  p.files['图.png'] = new Uint8Array([1])
  p.canvas.blocks.push({ id: 'logo', name: '页眉', path: '图.png', pageId: 'p1', shared: true,
    frame: { x: 0, y: 0, w: 100, h: 100, z: 1 }, global: { layer: 'front', mode: 'except', pageIds: ['p1'] } })
  const onLocate = vi.fn()
  render(<GlxDeliveryDialog project={p} files={Object.keys(p.files)} protectedByPassword={false} onLocate={onLocate}
    onClose={vi.fn()} deliver={vi.fn().mockRejectedValue(new Error('图片读取失败\n相关原件 · 图.png'))} />)
  fireEvent.click(screen.getByRole('button', { name: '导出网页' }))
  const locations = await screen.findAllByRole('button', { name: /定位到/ })
  expect(locations).toHaveLength(1)
  expect(locations[0]).toHaveTextContent('第 2 页 · 章节2 / 页眉')
  fireEvent.click(locations[0])
  expect(onLocate).toHaveBeenCalledWith('p2', 'logo')
})
