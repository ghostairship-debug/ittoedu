// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { programEditProof } from '../../src/main/workbench/execution/programEditProof'
import { programVerificationSummary, verifyProgramEdit } from '../../src/main/workbench/execution/programEditVerification'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'

const html = '<style>.line{margin:1em}</style><h2>手改的开场白</h2><canvas id="chart"></canvas>' +
  '<button id="early" class="line" onclick="book(1)">登记</button>' +
  '<button id="late" class="line" onclick="book(2)">登记</button><script>function book(n){return n}</script>'
const model = createGlxModel({ title: '集市', files: {
  'index.html': Buffer.from(html), 'data.js': Buffer.from('export default 12'),
  'ui/components.css': Buffer.from('.line{display:flex}'), 'logo.png': Buffer.from([0, 2, 3]),
} })
const selection = { pageId: 'start', blockIds: [] }

function scene(source = html, revision = 7, files: Record<string, string> = {}): DocumentSnapshot {
  const data = modelToProjectData(model)
  data.files = { ...data.files, 'index.html': source, ...files }
  return { documentId: 'guide', epoch: 'one', revision, model: projectDataToGlxModel(data, model),
    binding: { kind: 'untitled', suggestedName: '集市' }, dirty: true, saving: false, undoDepth: 2, redoDepth: 0, recoverable: true }
}

it('compares the two live pages without inferring a visual result from equal toolbar labels', () => {
  const after = scene(html.replace('登记', '加入'), 8)
  const result = programEditProof(scene(), after, selection, 'index.html')!
  expect(result).toMatchObject({
    beforeRevision: 7, revision: 8, stylesChanged: false, selectedPaths: ['index.html'],
    unchanged: ['标题源码', '脚本源码', '事件属性'], members: { changed: ['index.html'], totalChanged: 1, unchanged: 2 },
  })
  expect(result.members?.excerpts?.[0].excerpt).toContain('加入')
  expect(result).not.toHaveProperty('selectedText')
  expect(result).not.toHaveProperty('layout')
})

it('does not attribute a different file, document, epoch or project to the opening page', () => {
  const before = scene(), after = scene(html.replace('登记', '加入'), 8)
  expect(programEditProof(before, after, selection, 'data.js')).toBeUndefined()
  expect(programEditProof(before, { ...after, documentId: 'other' }, selection)).toBeUndefined()
  expect(programEditProof(before, { ...after, epoch: 'other' }, selection)).toBeUndefined()
  expect(programEditProof(before, { ...after, model: createGlxModel({ title: 'other' }) }, selection)).toBeUndefined()
  expect(programEditProof(after, before, selection)).toBeUndefined()
  expect(programEditProof(before, after, { pageId: 'gone', blockIds: [] })?.selectedPaths).toBeUndefined()
})

it('separates title, scripts, event attributes and native CSS changes', () => {
  const after = scene(html.replace('手改的开场白', '新开场').replace('book(1)', 'book(3)')
    .replace('return n', 'return n+1').replace('1em', '2em'), 8)
  expect(programEditProof(scene(), after, selection)).toMatchObject({
    stylesChanged: true, changed: ['标题源码', '脚本源码', '事件属性', '样式或选择器属性'], unchanged: [],
  })
  for (const source of [html.replace('early', 'new'), html.replace('line"', 'line wide"'),
    html.replace('<h2>', '<h2 style="margin:8px">')])
    expect(programEditProof(scene(), scene(source, 8), selection)?.stylesChanged).toBe(true)
  expect(programEditProof(scene(), scene(html, 8, { 'ui/components.css': '.line{display:grid}' }))?.stylesChanged).toBe(true)
})

it('quotes the changed linked original without assigning the change to the selected page or a binary asset', () => {
  const before = scene(html, 7, { 'data.js': '// unchanged\r\nexport const time = "16:30"' })
  const after = scene(html, 8, { 'data.js': '// unchanged\r\nexport const time = "17:00"' })
  const proof = programEditProof(before, after, selection, 'data.js')!
  expect(proof.members).toEqual({ changed: ['data.js'], totalChanged: 1, unchanged: 2,
    excerpts: [{ path: 'data.js', excerptOffset: 14, excerpt: 'export const time = "17:00"' }] })
  expect(proof.selectedPaths).toBeUndefined()
  expect(proof.unchanged).toEqual([])
})

it('reports the actual route order from the edited script', () => {
  const start = "const pages=[{id:'a',title:'甲'},{id:'b',title:'乙'},{id:'c',title:'丙'}];" +
    'let pos=0;function next(){pos++;return pages[pos]}'
  const next = start.replace("{id:'b',title:'乙'},{id:'c',title:'丙'}", "{id:'c',title:'丙'},{id:'b',title:'乙'}")
  const proof = programEditProof(scene(html, 7, { 'data.js': start }), scene(html, 8, { 'data.js': next }))
  expect(proof?.routeChanges).toEqual(['当前页序为「甲 → 丙 → 乙」。'])
})

it('only attributes a committed host receipt for this document, epoch and revision', () => {
  const data = { path: 'index.html', epoch: 'one', documentId: 'guide', operationId: 'op', persistence: 'recoverable',
    status: 'applied', beforeRevision: 7, revision: 8 }
  const checked = (overrides: object, read: () => DocumentSnapshot) => {
    const tool: ExecutionToolRecord = { callId: '1', providerCallId: '1', requestId: 'r', state: 'returned',
      call: { name: 'file.patch', input: { source: 'project', path: 'index.html' } },
      result: { kind: 'read', data: { ...data, ...overrides } } }
    verifyProgramEdit(tool, scene(), read, selection)
    return programVerificationSummary(tool)
  }
  const edited = () => scene(html.replace('登记', '加入'), 8)
  expect(checked({}, edited)).toContain('已更新 index.html')
  for (const mismatch of [{ epoch: 'other' }, { status: 'unchanged' }, { documentId: 'other' }, { path: 'other.html' }])
    expect(checked(mismatch, edited)).toBe('')
  expect(checked({ revision: 10 }, edited)).toContain('未归因')
  expect(checked({}, () => { throw new Error('页面已关闭') })).toContain('修改已提交')
})
