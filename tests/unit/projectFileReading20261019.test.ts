// @vitest-environment node
import { expect, it } from 'vitest'
import { glxProjectGateway, page } from '../helpers/glxProjectGateway'
import { boundedToolResult, MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../src/core/tools/modelDeliveryBudget'

const path = '课件/图示.js', other = '课件/另页.html', source = 'project'
const original = 'const 标题 = "初稿"\nconst 结果 = 12'
const setup = () => glxProjectGateway({ [path]: original, [other]: '<p>另页</p>', '教师/图示.js': '不在此目录' })
type Page = { path: string; offset: number; revision: number; content: string; version: string; total: number; nextOffset?: number }
type Search = { revision: number; nextOffset?: number; matches: Array<{ path: string; version: string; line: number; column: number;
  offset: number; query: string; range: { from: number; to: number } }> }

it('uses the saved path and current unsaved file when the deck order changes and a sibling receives a human edit', async () => {
  const h = await setup()
  await h.change([{ op: 'page.add', page: page('other', '同名', other) }])
  const before = await h.readSource(path)
  await h.human([{ op: 'page.move', pageId: 'other', index: 0 }])
  await h.humanWrite(other, '老师手改')
  expect(await h.readSource(path)).toEqual(expect.objectContaining({ version: before.version, content: original }))
  expect(await h.patch(path, { expectedVersion: before.version, oldText: '初稿', newText: '修订' })).toMatchObject({
    kind: 'read', data: { path, documentId: h.documentId, status: 'applied', beforeRevision: 3, revision: 4 } })
  const expected = original.replace('初稿', '修订')
  expect((await h.history('undo')).files[path]).toBe(original)
  expect((await h.history('redo')).files[path]).toBe(expected)
  const reopened = await h.save()
  expect(reopened.files).toMatchObject({ [path]: expected, [other]: '老师手改' })
  expect(reopened.deck.pages.map(item => item.id)).toEqual(['other', 'start'])
})

it('searches in an authorized directory with literal overlapping terms and preserves UTF-16 coordinates across pages', async () => {
  const h = await setup()
  const text = '🟩\n题目：abc abc'
  await h.humanWrite(path, text)
  await h.humanWrite('教师/图示.js', 'abc 不应送达')
  const hits: Search['matches'] = []
  for (let offset = 0; ; ) {
    const result = await h.data<Search>('file.grep', { source, path: '课件/', query: ['ab', 'abc', 'bc'], limit: 1, offset })
    expect(result.revision).toBe(2)
    expect(result.matches).toHaveLength(1)
    hits.push(...result.matches)
    if (result.nextOffset === undefined) break
    expect(result.nextOffset).toBe(++offset)
  }
  expect(hits.map(hit => hit.query)).toEqual(['ab', 'abc', 'bc', 'ab', 'abc', 'bc'])
  expect(hits.map(hit => hit.column)).toEqual([4, 4, 5, 8, 8, 9])
  const actual = await h.readSource(path)
  for (const hit of hits) {
    expect(hit).toMatchObject({ line: 2, path, version: actual.version, offset: hit.range.from })
    expect(text.slice(hit.range.from, hit.range.to)).toBe(hit.query)
  }
  expect(await h.tool('file.list', { source, path: '课件', query: '图示.JS' })).toMatchObject({ kind: 'read',
    data: { files: [{ path, type: 'text' }], total: 1 } })
  expect((await h.readSource('课件/图示.JS')).path).toBe(path)
})

it('an earlier hit cannot overwrite a newer human revision; a fresh query can supply a new basis', async () => {
  const h = await setup()
  const first = await h.data<Search>('file.grep', { source, path, query: '初稿' })
  const version = first.matches[0].version
  await h.humanWrite(path, original + ' // 教师改注')
  const before = h.owner.read()
  expect(await h.tool('file.grep', { source, path, query: '初稿', version })).toMatchObject({ kind: 'error', code: 'version-conflict' })
  expect(await h.patch(path, { expectedVersion: version, oldText: '初稿', newText: '更新' })).toMatchObject({ kind: 'error', code: 'version-conflict' })
  expect(h.owner.read()).toEqual(before)
  const refreshed = await h.data<Search>('file.read', { source, path, query: '初稿', refresh: true })
  expect(refreshed.matches[0].version).not.toBe(version)
  expect(await h.patch(path, { expectedVersion: refreshed.matches[0].version, oldText: '初稿', newText: '更新' })).toMatchObject({ kind: 'read' })
  expect(h.snapshot().files[path]).toBe(original.replace('初稿', '更新') + ' // 教师改注')
})

it.each([undefined, 1, 1000])('retains a file continuation across a directory read and unrelated edits, list limit %s', async limit => {
  const h = await setup()
  const first = await h.data<Page>('file.read', { source, path, limit: 6 })
  expect(first).toMatchObject({ offset: 0, total: original.length, hasMore: true, nextOffset: 6, content: 'const ' })
  expect(await h.tool('file.list', { source, ...(limit && { limit }) })).toMatchObject({ kind: 'read' })
  await h.humanWrite(other, '另页新稿')
  const continuation = { source, path, offset: first.nextOffset, version: first.version }
  const rest = await h.data<Page>('file.read', continuation)
  expect(first.content + rest.content).toBe(original)
  expect(rest).toMatchObject({ revision: 1, version: first.version, offset: 6, hasMore: false })
  await h.humanWrite(path, original + ' // 新稿')
  expect(await h.tool('file.read', continuation)).toMatchObject({ kind: 'error', code: 'version-conflict' })
  expect(await h.readSource(path)).toMatchObject({ content: original + ' // 新稿', revision: 2 })
})

it('pages long escaped sources by the public byte budget without splitting surrogate pairs or losing content', async () => {
  const text = '🟢 "图"\n\\'.repeat(4200)
  const h = await glxProjectGateway({ [path]: text })
  let offset = 0, version: string | undefined, assembled = ''
  for (;;) {
    const raw = await h.tool('file.read', { source, path, full: true, offset, ...(version && { version }) })
    expect(boundedToolResult('file.read', raw)).toBe(raw)
    expect(modelJsonBytes(raw)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
    if (raw.kind !== 'read') throw Error(JSON.stringify(raw))
    const part = raw.data as Page
    version ??= part.version
    expect(part).toMatchObject({ path, version, offset, offsetUnit: 'utf-16-code-unit', total: text.length })
    expect(part.content.length).toBeGreaterThan(0)
    expect(part.content).not.toMatch(/[\ud800-\udfff]/u)
    assembled += part.content
    if (part.nextOffset === undefined) break
    expect(part.nextOffset).toBe(assembled.length)
    offset = part.nextOffset
  }
  expect(offset).toBeGreaterThan(0)
  expect(assembled).toBe(text)
  expect(await h.tool('file.read', { source, path, limit: 1 })).toMatchObject({ kind: 'read', data: { content: '🟢', nextOffset: 2 } })
  for (const bad of [1, text.length + 1]) expect(await h.tool('file.read', { source, path, offset: bad }))
    .toMatchObject({ kind: 'error', code: 'invalid-offset' })
})

it('an atomic patch refuses a stale item without retaining successful siblings', async () => {
  const h = await setup()
  const edits = [{ oldText: '初稿', newText: '更新' }, { oldText: '不存在', newText: '替换' }]
  expect(await h.patch(path, { edits })).toMatchObject({ kind: 'error', code: 'patch-conflict' })
  expect(h.snapshot().files[path]).toBe(original)
  expect(h.owner.read().undoDepth).toBe(0)
  edits[1].oldText = '12'
  expect(await h.patch(path, { edits })).toMatchObject({ kind: 'read', data: { revision: 1 } })
  expect(h.snapshot().files[path]).toBe(original.replace('初稿', '更新').replace('12', '替换'))
  expect((await h.history('undo')).files[path]).toBe(original)
})

it.each(['file.read', 'file.patch'])('%s recovers a missing file through the current directory without guessing a target', async name => {
  const h = await setup()
  const input = name === 'file.patch' ? { oldText: '另页', newText: '修订' } : {}
  expect(await h.tool(name, { source, path: '课件/缺页.html', ...input })).toMatchObject({ kind: 'error', code: 'not-found' })
  expect(h.owner.read().revision).toBe(0)
  const result = await h.data<{ files: { path: string }[] }>('file.list', { source, path: '课件', query: '另页' })
  expect(result.files).toEqual([{ path: other, type: 'text' }])
  expect(await h.tool(name, { source, path: result.files[0].path, ...input })).toMatchObject({ kind: 'read', data: { path: other } })
})
