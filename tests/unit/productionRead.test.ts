// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { productionOutline, productionReader } from '../../src/main/workbench/execution/productionRead'
import { sameVersionContext } from '../../src/main/workbench/execution/productionWorkflow'
import type { SourcePreview } from '../../src/main/workbench/execution/sourceContext'
import { sourceDocumentVersion } from '../../src/shared/workbench/document'
import { hostTool, langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'production-read-'))
  const host = new DocumentHostService(join(root, 'documents'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const dir = join(root, 'project')
  await mkdir(dir)
  await host.files.registerRoot(dir)
  const record = langGraphHostRecord(dir, [hostTool('seed')])
  const run = { record, permission: 'workspace' as const, controller: new AbortController() }
  const versions = new Map<string, SourcePreview>()
  const reader = productionReader(run, host.agentFiles, ordinaryTools, versions, 'index.html')!
  return { host, run, dir, versions, reader }
}

it('expands past the reference to a current hand edit and long unpinned source, without opening or writing', async () => {
  const { host, dir, versions, reader } = await fixture()
  const entry = join(dir, 'index.html'), data = join(dir, '价目.md')
  await writeFile(entry, '<h1>入口</h1>')
  await writeFile(data, '旧稿')
  await writeFile(join(dir, 'cost.js'), ' '.repeat(9000) + 'function cost() { return 5 }')
  const { documentId, epoch, revision } = await host.internalAPI.open(data)
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
    operationId: 'price', mutation: { type: 'command', command: { type: 'markdown.replace', source: '改后未存' } } })
  const execute = vi.spyOn(host.agentFiles, 'execute')
  expect(reader.tool.name).toBe('read')
  expect(await reader.read({})).toContain('<h1>入口</h1>')
  expect(await reader.read({ from: '.' })).toContain('价目.md')
  expect(await reader.read({ from: '.', find: ['改后', 'cost('] })).toContain('改后未存')
  expect(versions.get(data)?.sampled).toBe(true)
  const result = await reader.read({ from: ['价目.md', 'cost.js', '价目.md'] })
  expect(result.match(/改后未存/g)).toHaveLength(1)
  expect(result).toContain('function cost() { return 5 }')
  expect(versions.get(data)).toEqual({ version: sourceDocumentVersion(await host.internalAPI.read(documentId)), sampled: false })
  expect(await reader.read({ from: '价目.md', range: [0, 2] })).toContain('改后')
  expect(versions.get(data)?.sampled).toBe(false)
  expect(execute.mock.calls.map(call => call[1])).toEqual(['file.read', 'file.list', 'file.grep', 'file.read', 'file.read', 'file.read'])
  expect(await readFile(data, 'utf8')).toBe('旧稿')
})

it('shares only overlapping search text, retaining every hit and the current version', async () => {
  const { host, run, dir, versions } = await fixture()
  const file = join(dir, 'notes.md')
  await writeFile(file, '起点 needle & needle 终点')
  const reader = productionReader(run, host.agentFiles, ordinaryTools, versions)!
  const result = await reader.read({ from: 'notes.md', find: ['needle'] })
  expect(result).toContain('3,12')
  expect(result).toContain('[0,21)')
  expect(result.match(/起点 needle & needle 终点/g)).toHaveLength(1)
  expect(versions.get(file)?.sampled).toBe(true)
})

it('does not widen the run grants or menu, and forwards cancellation', async () => {
  const { host, run, dir, versions } = await fixture()
  const reader = productionReader(run, host.agentFiles, ordinaryTools.filter(t => t.name === 'file.read'), versions)!
  expect(productionReader(run, host.agentFiles, [], versions)).toBeUndefined()
  expect(reader.tool.inputSchema.properties).not.toHaveProperty('find')
  await writeFile(join(dir, '..', 'external.txt'), '未授权内容')
  await writeFile(join(dir, 'index.html'), 'INDEX')
  expect(await reader.read({ from: '.' })).toContain('未读取')
  expect(await reader.read({ from: 'index.html', find: ['INDEX'] })).not.toContain('INDEX')
  const batch = await reader.read({ from: ['index.html', '../external.txt', 'draft.glx'] })
  expect(batch).toContain('INDEX')
  expect(batch).not.toContain('未授权内容')
  expect(versions.size).toBe(1)
  run.controller.abort(new Error('中断任务'))
  await expect(reader.read({ from: 'index.html' })).rejects.toThrow('中断任务')
})

it('keeps both UTF-16 boundaries of the previous edit excerpt aligned with its source offsets', () => {
  const text = '🙂' + '前'.repeat(359) + '改' + '后'.repeat(359) + '🙂'
  const context = sameVersionContext('a.js', 'v1', text, { file: 'a.js', version: 'v1', quotes: ['改'] })
  const [, from, to, excerpt] = context.match(/\[(\d+),(\d+)\)\n(.+)$/)!
  expect(excerpt).toBe(text.slice(Number(from), Number(to)))
  expect(excerpt).toBe('前'.repeat(359) + '改' + '后'.repeat(359))
})

it('keeps the 72-unit structure label intact at a surrogate pair', () => {
  const label = 'x'.repeat(63)
  expect(productionOutline('a.html', '<section id="' + label + '🙂tail"></section>')).toMatch(new RegExp('section#' + label + '$'))
})

it('keeps the 4000-unit outline intact at a surrogate pair', () => {
  const section = (id: string) => '<section id="' + id + '"></section>'
  const prefix = section('x'.repeat(60)).repeat(49)
  const source = prefix + section('a'.repeat(37) + '🙂' + 'b'.repeat(21))
  const outline = productionOutline('a.html', source)
  expect(outline).toContain('section#' + 'a'.repeat(37) + '\n索引已截断。')
})

it('keeps raw style ranges local and leaves element and script addresses first', () => {
  const block = '.one:hover{color:red}\r\n.two{padding:1px}\n'
  const css = block.repeat(110) + '@media (width < 400px){.two{padding:0}}\n@media print{.two{padding:1px}}'
  const source = '<title>🌌</title><style>.small{}</style><style>' + css + '</style><script>function go(){}</script>'
  const outline = productionOutline('index.html', source)
  const [elements, sections] = outline.split('样式分段')
  expect(elements).toContain('] go')
  expect(sections).toContain('.one .two')
  expect(sections).not.toContain('.small')
  const ranges = [...sections!.matchAll(/\[(\d+),(\d+)\] /g)].map(m => source.slice(+m[1]!, +m[2]!))
  expect(ranges.join('')).toBe(css)
  expect(ranges.at(-2)?.trim()).toBe('@media (width < 400px){.two{padding:0}}')
  expect(ranges.at(-1)?.trim()).toBe('@media print{.two{padding:1px}}')
  expect(productionOutline('index.html', '<style>' + block + '</style>')).not.toContain('样式分段')
})

it('indexes actual raw locations for declarations and reports omitted structure', () => {
  const fn = 'function cost(n) { return n + 2 }'
  const source = '<main>🌌</main>\r\n<script>(()=>{' + fn + '})();</script>'
  const from = source.indexOf(fn)
  expect(productionOutline('index.html', source)).toContain('[' + from + ',' + (from + fn.length) + '] cost')
  expect(productionOutline('bad.js', 'const (')).toContain('未解析')
  expect(productionOutline('long.js', Array.from({ length: 500 }, (_, i) => 'const name' + i + '=0').join('\n'))).toContain('索引已截断')
})
