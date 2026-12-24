// @vitest-environment node
import { expect, it } from 'vitest'
import { programSession } from '../helpers/glxProgramSession'

const path = 'pages/程序.html'
const source = '<h1>旧标题</h1><p>初稿</p><script>let count=3</script>'

it('coedits the current source without saving over a local draft and keeps independent undo steps', async () => {
  const h = await programSession({ [path]: source })
  const observed = await h.file('read', { path })
  await h.author(path, '旧标题', '教师已改长标题')
  const draft = h.snapshot().files[path]
  const result = await h.file('patch', { path, oldText: '初稿', newText: '已核对' })
  expect(result).toMatchObject({ beforeRevision: observed.revision + 1, status: 'applied', revision: observed.revision + 2 })
  const after = '<h1>教师已改长标题</h1><p>已核对</p><script>let count=3</script>'
  expect(h.snapshot().files[path]).toBe(after)
  expect((await h.history('undo')).files[path]).toBe(draft)
  expect((await h.history('undo')).files[path]).toBe(source)
  await h.history('redo')
  expect((await h.history('redo')).files[path]).toBe(after)
  expect((await h.save()).files[path]).toBe(after)
})

it('keeps old pagination distinct from updated UTF-16 locations and quotes the actual committed source', async () => {
  const h = await programSession({ [path]: source })
  const start = await h.file('read', { path, limit: 10 })
  expect(start.nextOffset).toBe(10)
  const changed = await h.file('patch', { path, edits: [
    { oldText: '旧标题', newText: '🌱新题名' }, { oldText: '初稿', newText: '新内容' },
  ] })
  expect(await h.raw('read', { path, version: start.version, offset: start.nextOffset }))
    .toMatchObject({ kind: 'error', code: 'version-conflict' })
  const current = await h.file('read', { path, version: changed.version })
  expect(current.content).toBe('<h1>🌱新题名</h1><p>新内容</p><script>let count=3</script>')
  const { matches } = await h.file('grep', { path, query: ['新题名', '新内容'] })
  expect(matches.map(m => current.content.slice(m.range.from, m.range.to))).toEqual(['新题名', '新内容'])
  expect(matches[0].range.from).toBe(6)
  await h.file('patch', { path, range: matches[1].range, oldText: '新内容', newText: '定稿' })
  expect(h.snapshot().files[path]).toBe(current.content.replace('新内容', '定稿'))
})

it('finds the changed end of a long replacement when its first screen is unchanged', async () => {
  const head = '大纲'.repeat(18000)
  const h = await programSession({ [path]: head + '原注释' })
  await h.file('patch', { path, oldText: '原注释', newText: '新注释' })
  const { matches: [hit] } = await h.file('grep', { query: '新注释' })
  expect(hit).toMatchObject({ path, range: { from: head.length, to: head.length + 3 } })
  expect(hit.excerpt).toContain('新注释')
  expect((await h.file('read', { path, offset: hit.range.from })).content).toBe('新注释')
})

it('never applies the other half of a late patch when the selected text has changed', async () => {
  const h = await programSession({ [path]: source })
  const observed = await h.file('read', { path })
  await h.author(path, '初稿', '教师定稿')
  const before = h.owner.read()
  expect(await h.raw('patch', { path, edits: [
    { oldText: '旧标题', newText: '不应落入' }, { oldText: '初稿', newText: '错写' },
  ] })).toMatchObject({ kind: 'error', code: 'version-conflict',
    data: { kind: 'glx-source-conflict', path, baseRevision: observed.revision, currentRevision: before.revision } })
  expect(h.owner.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth })
  expect(observed.content).toBe(source)
  expect((await h.file('read', { path })).content).toBe(source.replace('初稿', '教师定稿'))
})

it.each(['alias', 'other-file', 'listing', 'stale-selection'] as const)('does not let %s replace a different or newer source', async how => {
  const other = 'pages/其他.html'
  const h = await programSession({ [path]: source, [other]: source })
  const observed = await h.file('read', { path, limit: 12 })
  const list = await h.file('list', {})
  await h.author(path, '初稿', '教师定稿')
  const expectedVersion = how === 'alias' ? undefined : how === 'listing' ? list.version : observed.version
  const candidate = how === 'other-file' ? other : './PAGES/程序.html'
  const result = await h.raw('write', { path: candidate, mode: 'replace', content: '错写', expectedVersion })
  expect(result).toMatchObject({ kind: 'error', code: expectedVersion ? 'version-conflict' : 'version-required' })
  expect(h.snapshot().files).toEqual({ [path]: source.replace('初稿', '教师定稿'), [other]: source })
})
