// @vitest-environment node
import { beforeAll, expect, it } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { programEditProof, programStylesChanged } from '../../src/main/workbench/execution/programEditProof'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ToolTarget } from '../../src/shared/workbench/tools'

beforeAll(async () => { await loadBuiltinComponentSource('guoling.html-program') })

const html = '<style>.line{margin:1em}</style><h2>手改的开场白</h2><canvas id="chart"></canvas>' +
  '<button id="early" class="line" onclick="book(1)">登记</button>' +
  '<button id="late" class="line" onclick="book(2)">登记</button><script>function book(n){return n}</script>'
function scene(source = html, revision = 7) {
  const project = createBlankProgramProject('集市', () => 'event')
  const instance = project.instances.event!
  const data = { html: source, modules: { 'data.js': 'export default 12' } }
  instance.data = data
  instance.authoring = { records: { graph: { kind: 'image', binding: { kind: 'dom', baseline: '',
    path: [{ tag: 'canvas', index: 1, attributes: { id: 'chart' } }] }, overrides: { geometry: { translateX: 15 } } } } }
  const snapshot: DocumentSnapshot = { documentId: 'guide', epoch: 'one', revision,
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: '集市' }, dirty: true, saving: false, undoDepth: 2, redoDepth: 0, recoverable: true }
  return { snapshot, instance, data }
}
const selection: ToolTarget = { kind: 'course-instance', surfaceId: 'event', instanceId: 'event',
  authorField: { kind: 'text', authorKey: 'late-action', initialValue: '登记', binding: { kind: 'dom', baseline: '登记',
    path: [{ tag: 'body', index: 1 }, { tag: 'button', index: 3, attributes: { id: 'late', class: 'line' } }] } } }

it('checks selected text, peer markup and pending user work without echoing unrelated source', () => {
  const before = scene().snapshot
  const after = scene(html.replace('book(2)">登记', 'book(2)">预约 &amp; 入场')
    .replace('</style>', '#late{color:green}</style>'), 8).snapshot
  const result = programEditProof(before, after, [selection], ['event'])!
  expect(result).toMatchObject({ beforeRevision: 7, revision: 8, selectedText: ['预约 & 入场'], stylesChanged: true,
    changed: expect.arrayContaining(['样式或选择器属性', '选区文字']),
    unchanged: expect.arrayContaining(['标题源码', '已有位置覆盖', '脚本源码', '事件属性', '未选同标签元素源码', '程序模块']) })
  expect(result.unverified).toBeUndefined()
  expect(JSON.stringify(result)).not.toContain('手改的开场白')
})

it('does not report unchanged scripts from the opening selection for a different page edit', () => {
  const before = scene().snapshot, after = scene(html, 8).snapshot
  expect(programEditProof(before, after, [selection], ['schedule'])).toBeUndefined()
})

it('identifies each changed source and an orphaned position without claiming a successful playback', () => {
  const after = scene(html.replace('book(1)">登记', 'book(0)">关闭').replace('手改的开场白', '改写')
    .replace('return n', 'return n*2').replace('chart', 'other'), 8)
  after.data.modules['data.js'] = 'export default 17'
  after.instance.authoring!.records!.graph!.overrides.geometry!.translateX = 40
  const result = programEditProof(scene().snapshot, after.snapshot, [selection])!
  expect(result.changed).toEqual(expect.arrayContaining(['标题源码', '脚本源码', '事件属性', '程序模块', '已有位置覆盖', '未选同标签元素源码']))
  expect(result.unverified).toContain('位置覆盖与页面元素的对应')
})

it('does not identify a copy by equal text or report a peer check when a control is ambiguous', () => {
  const result = programEditProof(scene().snapshot, scene(html.replace('early', 'late'), 8).snapshot, [selection])!
  expect(result.selectedText).toBeUndefined()
  expect(result.unchanged).not.toContain('未选同标签元素源码')
  expect(result.unverified).toContain('选区源码')
  expect(programEditProof(scene().snapshot, { ...scene().snapshot, epoch: 'other' }, [selection])).toBeUndefined()
})

it('checks embedded CSS, linked author files, class names and inline values without treating plain text as CSS', () => {
  const before = scene()
  expect(programStylesChanged(before.snapshot, scene(html.replace('登记', '加入')).snapshot)).toBe(false)
  expect(programStylesChanged(before.snapshot, scene(html.replace('line"', 'line wide"')).snapshot)).toBe(true)
  expect(programStylesChanged(scene('<p style="margin:4px">a</p>').snapshot,
    scene('<p style="margin:8px">a</p>').snapshot)).toBe(true)
  const two = scene()
  for (const [n, current] of [before, two].entries()) current.instance.authoring!.programOriginal =
    { entry: 'index.html', version: 'v', files: [{ path: 'ui/components.css', assetId: 'style' + n }] }
  expect(programStylesChanged(before.snapshot, two.snapshot)).toBe(true)
  expect(programEditProof(before.snapshot, two.snapshot, [])?.stylesChanged).toBe(true)
})

it('reports the actual changed author member, independent of the generated script and asset ids', () => {
  const before = scene(), after = scene(html.replace('return n', 'return n + 1'), 8)
  for (const [n, item] of [before, after].entries()) {
    const model = item.snapshot.model
    if (model.kind !== 'course-v10') throw new Error('Expected a GLX program')
    const files = ['index.html', 'products.js', 'mark.svg'].map(path => {
      const id = path + n
      model.project.assets[id] = { id, path, programFileVersion: path === 'products.js' ? 'v' + n : 'v1' }
      if (path === 'products.js') model.resources.assets[id] = new TextEncoder().encode(
        '// unchanged\r\nexport const time = "' + (n ? '17:00' : '16:30') + '"')
      return { path, assetId: id }
    })
    item.instance.authoring!.programOriginal = { entry: 'index.html', version: 'snapshot-' + n, files }
  }
  expect(programEditProof(before.snapshot, after.snapshot, [])?.members)
    .toEqual({ changed: ['products.js'], totalChanged: 1, unchanged: 2,
      excerpts: [{ path: 'products.js', excerptOffset: 14, excerpt: 'export const time = "17:00"' }] })
})

it('coalesces plain dynamic notices only for committed host writes while preserving raw and located diagnostics', () => {
  const notice = { code: 'unsupported-dynamic-url-sink', message: '动态引用', level: 'warning' }
  const located = { ...notice, file: 'main.js', line: 4 }
  const error = { ...notice, level: 'error', message: '脚本加载失败' }
  const raw = { kind: 'read' as const, data: { commit: 'committed', usability: 'partial', delivery: 'not_requested',
    insertedIds: [], diagnostics: [notice, located, notice, error] } }
  const result = modelToolResult('project.apply', raw)
  expect(result).toMatchObject({ data: { diagnostics: [{ code: notice.code, count: 2 }, located, error] } })
  expect(modelToolResult('project.apply', result)).toEqual(result)
  expect(modelToolResult('project.read', raw)).toBe(raw)
  expect(raw.data.diagnostics).toEqual([notice, located, notice, error])
  const failure = { ...raw, data: { ...raw.data, commit: 'not_committed' } }
  expect(modelToolResult('project.apply', failure)).toBe(failure)
})
