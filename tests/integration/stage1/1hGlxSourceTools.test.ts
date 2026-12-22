// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { ProjectEditSession } from '../../../src/core/v2/projectEdit'
import { executeGlxSourceTool } from '../../../src/main/workbench/glx/GlxSourceTools'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'

const path = 'pages/开场.html'
const original = '\uFEFF🎬<p>旧标题</p>\r\n<p>原文</p>\r\n<p>原文</p>'

function draft() {
  const data = modelToProjectData(createGlxModel({
    entry: path, title: '演示',
    files: {
      [path]: Buffer.from(original), 'pages/卡片.svg': Buffer.from('<svg><text>原文</text></svg>'),
      '原件/数据.xlsx': Buffer.from('原文'), '原件/附件.dat': new Uint8Array([0, 255, 5]),
    },
  }))
  const session = new ProjectEditSession({ ...data, manifest: { ...data.manifest, media: ['clips/film.mp4'] } })
  const run = (name: string, input: object) => executeGlxSourceTool(session, { name, input: { source: 'project', ...input } })
  async function ok(name: string, input: object) {
    const result = await run(name, input)
    if (result.kind !== 'read') throw new Error(JSON.stringify(result))
    return result.data as Record<string, unknown>
  }
  return { session, run, ok }
}

it('从会话读取指定工程关系、目录和未存原文，按 UTF-16 续读不切断字符', async () => {
  const { session, ok } = draft()
  for (const section of ['deck', 'canvas', 'bindings'] as const) {
    const result = await ok('file.read', { section })
    expect(result).toMatchObject({ revision: 0, section, content: session.snapshot()[section] })
    expect(result).not.toHaveProperty('files')
  }
  expect(await ok('file.list', { path: 'PAGES/', query: '开场' })).toMatchObject({
    files: [{ path, type: 'text' }], total: 1,
  })
  const first = await ok('file.read', { path: 'PAGES/开场.html', limit: 2 })
  expect(first).toMatchObject({ path, content: '\uFEFF', nextOffset: 1 })
  const second = await ok('file.read', { path, offset: first.nextOffset, version: first.version, limit: 1 })
  expect(second).toMatchObject({ content: '🎬', offset: 1, nextOffset: 3 })
  expect((await ok('file.read', { path, offset: 3 })).content).toBe(original.slice(3))
  expect(session.undoDepth).toBe(0)
})

it('按实际命中位置在同一稿批量修改，失败整批保留，成功仅一次撤销', async () => {
  const { session, ok, run } = draft()
  const query = { path, query: '原文', limit: 1 }
  const first = await ok('file.grep', query)
  const second = await ok('file.grep', { ...query, offset: first.nextOffset, version: first.version })
  const range = { from: original.lastIndexOf('原文'), to: original.lastIndexOf('原文') + 2 }
  expect(second).toMatchObject({ matches: [{ path, range, line: 3, column: 4 }], hasMore: false })
  const edits = [{ oldText: '旧标题', newText: '新标题' }, { oldText: '原文', newText: '改过', range }]
  expect(await run('file.patch', { path, edits: [...edits, { oldText: '原文', newText: '歧义' }] }))
    .toMatchObject({ kind: 'error', code: 'patch-conflict' })
  expect(session.snapshot().files[path]).toBe(original)
  expect(await ok('file.patch', { path, edits, expectedVersion: second.version }))
    .toMatchObject({ status: 'applied', path, beforeRevision: 0, revision: 1 })
  const expected = original.replace('旧标题', '新标题').replace(/原文<\/p>$/, '改过</p>')
  expect((await ok('file.read', { path })).content).toBe(expected)
  expect((await ok('file.grep', { query: '原文' })).matches).toHaveLength(2)
  expect(session.undoDepth).toBe(1)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files[path]).toBe(original)
})

it('整份替换核对同一文件版本，保留并发手改和无关页调整，不重复记撤销', async () => {
  const { session, ok, run } = draft()
  const { version } = await ok('file.read', { path })
  session.edit({ operationId: 'human', expectedRevision: 0, operations: [
    { op: 'page.update', pageId: 'start', patch: { title: '手改页名' } },
  ] })
  const write = { path, mode: 'replace', kind: 'html', content: '<p>新稿</p>' }
  expect(await run('file.write', write)).toMatchObject({ kind: 'error', code: 'version-required' })
  const receipt = await ok('file.write', { ...write, expectedVersion: version })
  expect(receipt).toMatchObject({ status: 'applied', beforeRevision: 1, revision: 2 })
  expect(await ok('file.write', { ...write, expectedVersion: receipt.version }))
    .toMatchObject({ status: 'unchanged', revision: 2 })
  const human = session.snapshot()
  human.files[path] = '<p>手改正文</p>'
  session.commit(human, 2)
  expect(await run('file.read', { path, version: receipt.version })).toMatchObject({ code: 'version-conflict' })
  expect(await run('file.write', { ...write, expectedVersion: receipt.version })).toMatchObject({ code: 'version-conflict' })
  expect(await run('file.patch', { path, oldText: '手改正文', newText: '替换', expectedVersion: receipt.version }))
    .toMatchObject({ code: 'version-conflict' })
  expect(session.snapshot()).toEqual(human)
  expect(human.deck.pages[0].title).toBe('手改页名')
})

it('新建仅限独立文本路径，禁止改写原件、媒体、工程元数据和大小写别名', async () => {
  const { session, ok, run } = draft()
  const before = session.snapshot()
  const office = await ok('file.read', { path: '原件/数据.xlsx' })
  expect(office).not.toHaveProperty('content')
  expect(office.note).toContain('office.inspect')
  expect(office.note).toContain('project:原件/数据.xlsx')
  for (const name of ['.GUOLING/deck.json', '../坏路径', 'PAGES/开场.html', '原件/数据.xlsx', '原件/附件.dat',
    'clips/film.mp4', 'pages/卡片.svg/内部.js', '新原件.pptx']) {
    expect(await run('file.write', { mode: 'create', path: name, content: '不能写入' })).toMatchObject({ kind: 'error' })
  }
  for (const name of ['原件/数据.xlsx', '原件/附件.dat', 'clips/film.mp4']) {
    expect(await run('file.patch', { path: name, oldText: '原文', newText: '替换' })).toMatchObject({ code: 'binary-source' })
  }
  expect(session.snapshot()).toEqual(before)
  const create = { mode: 'create', kind: 'text', path: 'modules/新脚本.js', content: 'const 标题 = "演示"' }
  expect(await ok('file.write', create)).toMatchObject({ status: 'applied', path: create.path, revision: 1 })
  expect(session.snapshot()).toEqual({ ...before, files: { ...before.files, [create.path]: create.content } })
})
