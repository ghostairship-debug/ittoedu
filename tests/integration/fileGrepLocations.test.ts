// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { agentFileSchemas } from '../../src/core/tools/AgentFileTools'
import { literalTextMatches } from '../../src/core/tools/literalTextSearch'
import { agentFileReceipt, modelToolResult } from '../../src/core/tools/modelToolResult'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { legacyHtml } from '../helpers/legacyHtml'
import { writeHtmlTextOverrides } from '../../src/shared/html/liveEdit'

async function fixture(source: string) {
  const root = await mkdtemp(path.join(tmpdir(), 'grep-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const filename = path.join(root, 'index.html')
  await writeFile(filename, source)
  const files = new AgentFileService(new DocumentHostService(path.join(root, 'journal')))
  const context = { runId: randomUUID(), workspaceRoot: root, permission: 'workspace' as const, preferHtmlAuthorSource: 'opened' as const }
  const call = async (name: 'file.open' | 'file.grep' | 'file.read' | 'file.patch', input: object) =>
    (await files.execute(context, name, { path: filename, ...input }, randomUUID())).data as any
  const grep = (query: string | string[], input = {}) => call('file.grep', { view: 'author', query, ...input })
  return { filename, call, grep }
}

it('pages display-only text beyond the author preview without minting writable source ranges', async () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({ selector: '#b' + i, index: 0, before: '按钮', after: '入口' + i, detached: i === 10 }))
  const { grep } = await fixture(writeHtmlTextOverrides('<body></body>', rows))
  const first = await grep('入口', { limit: 10 })
  expect(first.handEdits).toHaveLength(10)
  expect(first.matches).toEqual([])
  const next = await grep('入口', { cursor: first.nextCursor })
  expect(next.handEdits).toEqual([expect.objectContaining({ detachedText: '入口10' })])
  expect(next.handEdits[0]).not.toHaveProperty('range')
})

it('resumes a default HTML view by its reported name without imposing that view on other directory entries', async () => {
  const { filename, call } = await fixture('<p>甲乙甲</p>')
  await call('file.open', {})
  const query = ['甲', '乙']
  const first = await call('file.grep', { query, limit: 2 })
  const { view, nextCursor: cursor } = (agentFileReceipt('file.grep', { kind: 'read', data: first }) as any).data
  expect(view).toBe('author')
  await expect(call('file.grep', { query, cursor, view: 'raw' })).rejects.toThrow('游标')
  expect(await call('file.grep', { query, cursor, view })).toMatchObject({
    truncated: false, matches: [{ query: '甲', offset: 5, view: 'author' }],
  })
  const folder = path.dirname(filename)
  await writeFile(path.join(folder, 'other.html'), '<p>乙</p>')
  const page = await call('file.grep', { path: folder, query, limit: 3 })
  const tail = await call('file.grep', { path: folder, query, cursor: page.nextCursor, limit: 1 })
  expect(tail.matches).toMatchObject([{ query: '乙', view: 'raw' }])
})

it('pages literal alternatives in source order, including tied and nested matches across line breaks', async () => {
  const { grep } = await fixture('🌳a+b\r\na+ba+b')
  const query = ['a+b\r\na', 'a+b', '+b', 'a+b']
  const first = await grep(query, { limit: 1 })
  await expect(grep(query.slice(1), { cursor: first.nextCursor })).rejects.toThrow('游标')
  const hits = [...first.matches]
  let cursor = first.nextCursor
  while (cursor) {
    const page = await grep([...query], { cursor, limit: 1 })
    hits.push(...page.matches)
    cursor = page.nextCursor
  }
  expect(hits.map(hit => [hit.query, hit.offset, hit.line, hit.column])).toEqual([
    ['a+b\r\na', 2, 1, 3], ['a+b', 2, 1, 3], ['+b', 3, 1, 4],
    ['a+b', 7, 2, 1], ['+b', 8, 2, 2], ['a+b', 10, 2, 4], ['+b', 11, 2, 5],
  ])
  expect((await grep(query)).matches).toEqual(hits)
  expect((await grep('a+b')).matches[0]).not.toHaveProperty('query')
  for (const query of [[], ['a', '']]) expect(agentFileSchemas['file.grep'].safeParse({ query }).success).toBe(false)
})

it('resumes a multi-term author search at a detached edit without giving it a patch location', async () => {
  const text = '17 日南门大堂', detachedText = '18 日南门大堂'
  const { grep } = await fixture(legacyHtml('<html><body><p>18 日梧桐小厅</p></body></html>', {
    label: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }],
      baseline: '17 日梧桐小厅', textRevision: { baseline: '18 日梧桐小厅', text: detachedText } }, overrides: { text } },
  }))
  const query = ['梧桐小厅', detachedText, '18 日南门']
  const first = await grep(query, { limit: 1 })
  expect(first).toMatchObject({ matches: [{ query: '梧桐小厅', range: expect.any(Object) }], truncated: true })
  const tail = await grep(query, { limit: 1, cursor: first.nextCursor })
  expect(tail).toMatchObject({ matches: [], truncated: false, handEdits: [
    { key: 'label', text, detachedText, textEffect: expect.stringContaining('未接回'), version: first.matches[0].version },
  ] })
  expect(tail.handEdits[0]).not.toHaveProperty('range')
  expect(tail.handEdits[0]).not.toHaveProperty('offset')
})

it('shares overlapping author excerpts while keeping raw patch coordinates, hand edits, pagination and the public receipt', async () => {
  const base = '<html><body><p id="label">Harbour</p>' + '.'.repeat(390) + '</body></html>'
  const footer = '<footer>Harbour Road' + '.'.repeat(117) + 'Harbour</footer>'
  const raw = base.replace('</body>', legacyHtml('', {
    label: { kind: 'text', binding: { kind: 'dom', textIndex: 0, baseline: 'Harbour',
      path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'label' } }] }, overrides: { text: 'Green Quay' } },
  }) + footer + '</body>')
  const { filename, call, grep } = await fixture(raw)
  const query = ['Harbour', 'Road', 'Green', 'Quay']
  const data = await grep(query, { limit: 4 })
  const original = { kind: 'read' as const, data }
  const projected = agentFileReceipt('file.grep', original) as any
  const page = projected.data
  expect(page).toMatchObject({ path: filename, view: 'author', version: data.matches[0].version,
    offsetUnit: 'utf-16-code-unit', truncated: true, nextCursor: data.nextCursor })
  expect(page.matches).toHaveLength(4)
  expect(page.excerpts).toHaveLength(2)
  const source = base.replace('</body>', footer + '</body>')
  for (const { offset, text } of page.excerpts) expect(text).toEqual(source.slice(offset, offset + text.length))
  for (const hit of data.matches) {
    const excerpt = page.excerpts.findLast((part: any) => part.offset <= hit.excerptOffset)
    const start = hit.excerptOffset - excerpt.offset
    expect(excerpt.text.slice(start, start + hit.excerpt.length)).toBe(hit.excerpt)
  }
  expect(JSON.stringify(projected).length).toBeLessThan(JSON.stringify(original).length)
  expect(modelToolResult('file.grep', original)).toBe(original)
  expect(data.matches[0]).toMatchObject({ path: filename, view: 'author', excerpt: expect.any(String) })
  const edits = await grep(query, { cursor: page.nextCursor })
  expect(edits).toMatchObject({ truncated: false, matches: [], handEdits: [{ key: 'label', text: 'Green Quay' }] })
  const last = page.matches.at(-1)
  expect(last.offset).toBe(source.lastIndexOf('Harbour'))
  expect(last.range.from).toBe(raw.lastIndexOf('Harbour'))
  expect(await call('file.read', { view: page.view, offset: last.offset, limit: last.matchLength })).toMatchObject({ text: 'Harbour' })
  await call('file.patch', { expectedVersion: page.version, range: last.range, oldText: 'Harbour', newText: 'Pier' })
  expect(await readFile(filename, 'utf8')).toContain('Pier</footer>')
  await expect(grep(query, { cursor: page.nextCursor })).rejects.toThrow('版本')
})

it('keeps the current document version when compacting a multi-hit target search', () => {
  const data = { target: 'current', version: 'document:d:e:2', view: 'author',
    ...literalTextMatches('first price, second price', 'price') }
  expect(agentFileReceipt('file.grep', { kind: 'read', data })).toMatchObject({
    data: { version: data.version, view: 'author', excerpts: [{ text: 'first price, second price' }] },
  })
})

it('keeps omission pointers on original matches when even merged excerpts exceed the delivery budget', () => {
  const found = literalTextMatches(('road' + '树'.repeat(350)).repeat(50), 'road')
  const matches = found.matches.map(hit => ({ path: '/p', version: 'v', ...hit }))
  const original = { kind: 'read' as const, data: { path: '/p', matches } }
  expect(agentFileReceipt('file.grep', original)).toBe(original)
  const result = modelToolResult('file.grep', original, { sourceId: 'run:1' }) as any
  expect(result.modelDelivery.omitted.some((item: any) => item.path[1] === 'matches')).toBe(true)
  expect(agentFileReceipt('file.grep', result)).toBe(result)
})
