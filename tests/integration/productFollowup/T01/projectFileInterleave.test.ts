// @vitest-environment node
import { expect, it } from 'vitest'
import { teacherEdit, withProject } from '../glxFixture'

it('creates a program once and patches exact original spans in one undoable edit', async () => {
  await withProject({}, async ({ run: tool, current, history }) => {
    const file = { source: 'project', path: 'entry.html' }
    const content = '<!doctype html><html><body><h1>标题</h1><p>甲</p><p>甲</p><footer>乙</footer></body></html>'
    expect(await tool('file.write', { ...file, mode: 'create', content })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
    const created = await current()
    expect(await tool('file.write', { ...file, mode: 'create', content: '不覆盖' })).toMatchObject({ kind: 'error', code: 'already-exists' })
    const grep = await tool('file.grep', { ...file, query: '甲' })
    if (grep.kind !== 'read') throw new Error(JSON.stringify(grep))
    const { matches, version } = grep.data as { matches: { offset: number }[]; version: string }
    expect(matches).toHaveLength(2)
    const from = matches[1]!.offset
    const edits = [{ oldText: '甲', newText: '乙', range: { from, to: from + 1 } }, { oldText: '乙', newText: '丙' }]
    expect(await tool('file.patch', { ...file, edits: [edits[0], { oldText: '不存在', newText: '拒绝' }] }))
      .toMatchObject({ kind: 'error', code: 'patch-conflict' })
    expect(await current()).toEqual(created)
    expect(await tool('file.patch', { ...file, expectedVersion: version, edits })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
    const changed = await current()
    expect(changed.undoDepth).toBe(created.undoDepth + 1)
    expect(await tool('file.read', file)).toMatchObject({ kind: 'read', data: {
      content: expect.stringContaining('<p>甲</p><p>乙</p><footer>丙</footer>') } })
    expect(await tool('file.patch', { ...file, expectedVersion: version, oldText: '丙', newText: '过期' }))
      .toMatchObject({ kind: 'error', code: 'version-conflict' })
    await history('undo')
    expect(await tool('file.read', file)).toMatchObject({ kind: 'read', data: {
      content: expect.stringContaining('<p>甲</p><p>甲</p><footer>乙</footer>') } })
  })
})

it('requires a fresh version when a teacher edits the first page during a paginated read', async () => {
  const original = '.a{color:red}.b{color:blue}', human = '.a{color:tan}.b{color:cyan}'
  await withProject({ 'theme.css': original }, async ({ run, host, initial, inspect }) => {
    const source = { source: 'project', path: 'theme.css' }
    const first = await run('file.read', { ...source, limit: 14 })
    if (first.kind !== 'read') throw new Error(JSON.stringify(first))
    const { version, nextOffset } = first.data as { version: string; nextOffset: number }
    expect(first.data).toMatchObject({ content: original.slice(0, 14), nextOffset: 14 })
    await teacherEdit(host, initial, project => { project.files['theme.css'] = human })
    expect(await run('file.read', { ...source, version, offset: nextOffset })).toMatchObject({ kind: 'error', code: 'version-conflict' })
    expect(await run('file.write', { ...source, mode: 'replace', expectedVersion: version, content: original.replace('blue', 'green') }))
      .toMatchObject({ kind: 'error', code: 'version-conflict' })
    expect((await inspect()).files['theme.css']).toBe(human)
  })
})

it('preserves literal dollars, live interaction and manual styling through undo, redo and cold reopen', async () => {
  const source = '<p style="opacity:.8">旧正文</p><button onclick="this.textContent=42">互动</button>'
  const next = '新正文，售价 $5，另一个售价 $10'
  await withProject({ 'index.html': source }, async ({ run, current, inspect, history, reopen }) => {
    expect(await run('file.patch', { source: 'project', path: 'index.html', oldText: '旧正文', newText: next }))
      .toMatchObject({ kind: 'read', data: { status: 'applied' } })
    expect((await current()).undoDepth).toBe(1)
    await history('undo')
    expect((await inspect()).files['index.html']).toBe(source)
    await history('redo')
    expect((await reopen()).files['index.html']).toBe(source.replace('旧正文', next))
  })
})
