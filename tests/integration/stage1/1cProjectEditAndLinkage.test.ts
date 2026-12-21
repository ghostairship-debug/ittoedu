// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { projectFileRegistration, projectFileToolSchemas } from '../../../src/core/tools/ProjectFileTools'
import {
  buildToc, parseProject, parseProjectDocuments, projectSummary, readProjectSection, serializeProjectDocuments,
} from '../../../src/core/v2/guolingProject'
import {
  ProjectEditSession, projectEditJSONSchema, type ProjectEditInput,
} from '../../../src/core/v2/projectEdit'
import { readProjectDirectory } from '../../../src/core/v2/projectDirectory'
import { readGlxWorkbook, workspaceEmbeddedInventory, workspaceEmbeddedWorkbooks } from '../../../src/main/workbench/workspaceEmbeddedReferences'
import { readWorkspaceSource } from '../../../src/main/workbench/workspaceLinks'

const book = 'originals/a.xlsx'
const fragment = '<button>🎬 选座</button>'
const original = '<main>' + fragment + '<p>座位</p></main>'
const frame = { x: 0, y: 0, w: 50, h: 50, z: 1 }

function fixture() {
  const pages = ['first', 'second'].map((id, index) => ({
    id, title: id, path: id + '.html', width: 100, height: 100, chapterPath: ['目录', '第' + index + '节'],
  }))
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'demo', title: '演示', entry: 'first.html', encryption: 'device' },
    deck: { pages, toc: buildToc(pages), navigation: 'linear' },
    canvas: { blocks: [{ id: 'sheet', pageId: 'first', path: book, frame }], cameras: [], states: [] },
    bindings: { links: [] },
    files: { 'first.html': original, 'second.html': '<p>第二页</p>', 'é.json': '{}', [book]: new Uint8Array([1, 2, 3]) },
  })
}

it('四文件和工程上下文只承载必要关系，声明、源路径与物理目录都按边界校验', () => {
  const project = fixture()
  const documents = serializeProjectDocuments(project)
  expect(parseProjectDocuments(documents, project.files)).toEqual(project)
  expect(JSON.stringify(documents)).not.toContain('选座')
  expect(projectSummary(project, 5, 'first', ['sheet', 'other'])).toMatchObject({
    revision: 5, width: 100, height: 100, selection: ['sheet'], blocks: [{ frame, shared: true }],
  })
  for (const key of ['deck', 'canvas', 'bindings'] as const) expect(readProjectSection(project, key)).toEqual(project[key])
  for (const bad of [
    { manifest: { ...project.manifest, domTextOverrides: {} } },
    { deck: { ...project.deck, pages: [{ ...project.deck.pages[0], html: original }, project.deck.pages[1]] } },
    { canvas: { ...project.canvas, blocks: [{ ...project.canvas.blocks[0], nodes: [] }] } },
    { bindings: { links: [], privateSheets: [{ raw: 'secret' }] } },
    { bindings: { links: [{ id: 'bad', from: { path: book, field: 'A1' }, to: { path: 'first.html', field: 'v' } }] } },
  ]) expect(() => parseProject({ ...project, ...bad })).toThrow()
  for (const path of ['../secret', 'x/../../secret', 'D:/secret', '/etc/passwd', '\\\\host\\share',
    '.GUOLING/deck.json', 'con.txt', 'x:stream', 'FIRST.HTML', 'e\u0301.json', 'Originals/b.xlsx']) {
    expect(() => parseProject({ ...project, files: { ...project.files, [path]: 'alias' } }), path).toThrow()
  }

  const temp = mkdtempSync(join(tmpdir(), 'project-directory-'))
  try {
    const root = join(temp, 'project')
    for (const [path, content] of Object.entries({ ...documents, ...project.files })) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), content)
    }
    expect(readProjectDirectory(root).deck).toEqual(project.deck)
    const outside = join(temp, 'private')
    mkdirSync(outside)
    symlinkSync(outside, join(root, 'escape'), 'junction')
    expect(() => readProjectDirectory(root)).toThrow('unsafe-link')
  } finally { rmSync(temp, { recursive: true, force: true }) }
})

it('正式 project.edit 拒绝旧文本入口及内部表现字段，按授权会话提交，旧工程工具已退场', async () => {
  const tool = projectFileRegistration('project.edit')
  expect(tool.inputSchema).toBe(projectFileToolSchemas['project.edit'])
  expect(projectFileToolSchemas['project.edit'].safeParse({ path: 'first.html', edits: [{ old: '甲', new: '乙' }] }).success).toBe(false)
  expect(projectFileRegistration('project.apply')).toBeUndefined()
  const schema = JSON.stringify(z.toJSONSchema(tool.inputSchema, { io: 'input', reused: 'ref' }))
  expect(JSON.parse(schema)).toEqual(projectEditJSONSchema)
  console.log('project.edit JSON Schema UTF-8 bytes', Buffer.byteLength(schema, 'utf8'))
  expect(schema).not.toMatch(/style|formula|animation|stateMachine|interaction|domNodes/i)
  for (const patch of [{ style: {} }, { formula: '=A1' }, { animation: [] }, { stateMachine: {} }]) {
    expect(tool.inputSchema.safeParse({ expectedRevision: 0, operationId: 'bad',
      operations: [{ op: 'page.update', pageId: 'first', patch }] }).success).toBe(false)
  }
  const session = new ProjectEditSession(fixture())
  const input = { operationId: 'move', expectedRevision: 0, operations: [{ op: 'page.move', pageId: 'second', index: 0 }] }
  const parsed = tool.inputSchema.parse(input)
  expect(JSON.parse(JSON.stringify(parsed))).toEqual(input)
  expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype)
  expect(parsed).not.toHaveProperty('project')
  expect(await tool.handler({}, input)).toMatchObject({ kind: 'error', code: 'service-unavailable' })
  expect(await tool.handler({ projectEdit: session }, input)).toMatchObject({ kind: 'read', data: { revision: 1 } })
  expect(await tool.handler({ projectEdit: session }, input)).toMatchObject({ kind: 'read', data: { revision: 1 } })
  expect(session.snapshot().deck.toc[0].children?.[0].pageIds).toEqual(['second'])
})

it('页面、块、镜头、命名状态和联动共同提交，复制重定位，报告越界与重叠', () => {
  const session = new ProjectEditSession(fixture())
  const receipt = session.edit({ operationId: 'layout', expectedRevision: 0, operations: [
    { op: 'page.add', page: { id: 'end', title: '结束', width: 200, height: 100, path: 'second.html' } },
    { op: 'block.duplicate', blockId: 'sheet', newBlockId: 'mirror' },
    { op: 'block.move', blockId: 'mirror', x: 40, y: 10 },
    { op: 'block.resize', blockId: 'mirror', w: 70, h: 50 },
    { op: 'block.group', blockIds: ['sheet', 'mirror'], groupId: 'g' },
    { op: 'camera.add', camera: { id: 'zoom', name: '放大', blockId: 'mirror', pageId: 'first' } },
    { op: 'state.add', state: { id: 'focus', pageId: 'first', name: '详情', visibleBlockIds: ['mirror'] } },
    { op: 'binding.link', binding: { id: 'price', from: { path: book, field: 'A1', sheet: '表' }, to: { path: 'second.html', field: 'price' } } },
    { op: 'page.duplicate', pageId: 'first', newPageId: 'twin', path: 'copy.html' },
  ] })
  expect(receipt.overlaps).toContainEqual(expect.objectContaining({ pageId: 'first', area: 400 }))
  expect(receipt.outOfBounds).toContainEqual(expect.objectContaining({ blockId: 'mirror', right: 10 }))
  const { canvas } = session.snapshot()
  expect(canvas.blocks[0]).toMatchObject({ path: book, shared: true, frame, groupId: 'g' })
  expect(canvas.blocks[1]).toMatchObject({ path: book, shared: true, frame: { x: 40, w: 70 } })
  expect(canvas.cameras[1].blockId).toBe('twin:mirror')
  expect(canvas.states[1].visibleBlockIds).toEqual(['twin:mirror'])
  session.edit({ operationId: 'update', expectedRevision: 1, operations: [
    { op: 'camera.update', cameraId: 'zoom', patch: { name: '镜头', blockId: 'sheet' } },
    { op: 'state.update', stateId: 'focus', patch: { initial: true } },
    { op: 'binding.update', bindingId: 'price', patch: { from: { path: book, field: '票价' } } },
    { op: 'block.ungroup', pageId: 'first', groupId: 'g' },
    { op: 'page.remove', pageId: 'twin' },
  ] })
  expect(session.snapshot().bindings.links[0].from).toEqual({ path: book, field: '票价' })
  session.edit({ operationId: 'remove', expectedRevision: 2, operations: [
    { op: 'camera.remove', cameraId: 'zoom' }, { op: 'state.remove', stateId: 'focus' },
    { op: 'binding.unlink', bindingId: 'price' }, { op: 'block.remove', blockId: 'mirror' },
  ] })
  expect(session.snapshot().canvas).toEqual(fixture().canvas)
  expect(session.snapshot().bindings.links).toEqual([])
})

it('整批回滚、原回执重试、不同目标并发通过，同目标和错误修订冲突', async () => {
  const session = new ProjectEditSession(fixture())
  function rename(id: string, title: string, expectedRevision = 0): ProjectEditInput {
    return { operationId: title, expectedRevision, operations: [{ op: 'page.update', pageId: id, patch: { title } }] }
  }
  const first = rename('first', '甲')
  expect(() => session.edit({ ...first, operations: [...first.operations,
    { op: 'block.duplicate', blockId: 'sheet', newBlockId: 'private', copyPath: 'private.xlsx' },
    { op: 'block.place', block: { id: 'alias', path: 'PRIVATE.xlsx', pageId: 'second', frame } },
  ] })).toThrow('private-source-reused')
  expect(session.snapshot()).toEqual(fixture())
  expect(session.undoDepth).toBe(0)
  const results = await Promise.allSettled([first, rename('second', '乙'), rename('first', '丙')].map(async input => session.edit(input)))
  expect(results.map(result => result.status)).toEqual(['fulfilled', 'fulfilled', 'rejected'])
  expect(session.snapshot().deck.pages.map(p => p.title)).toEqual(['甲', '乙'])
  expect(session.edit(first)).toMatchObject({ revision: 1 })
  expect(() => session.edit({ ...first, expectedRevision: 2 })).toThrow('operation-payload-mismatch')
  expect(() => session.edit(rename('second', '丁'))).toThrow('conflict')
  expect(() => session.edit(rename('first', '未来', 10))).toThrow('conflict')
  expect(session.undoDepth).toBe(2)
  session.undo()
  expect(session.edit(first).revision).toBe(1)
  expect(session.revision).toBe(3)
})

it('按普通 HTML 原稿区间提取共享模块，关系和源码一起撤销', () => {
  const session = new ProjectEditSession(fixture())
  const modulePath = 'modules/seats.html'
  const start = original.indexOf(fragment)
  const request: ProjectEditInput = {
    operationId: 'extract', expectedRevision: 0,
    fileMutations: [{ fromPageId: 'first', modulePath, start, end: start + fragment.length }],
    operations: ['first', 'second'].map(pageId => ({ op: 'block.place', block: { id: pageId + '-seats', path: modulePath, pageId, frame } })),
  }
  expect(() => session.edit({ ...request, operations: request.operations.slice(0, 1) })).toThrow('incomplete-extraction')
  expect(session.snapshot()).toEqual(fixture())
  session.edit(request)
  const { files, canvas } = session.snapshot()
  expect(files[modulePath]).toBe(fragment)
  expect(files['first.html']).toBe('<main><p>座位</p></main>')
  expect(canvas.blocks.filter(b => b.path === modulePath && b.shared).map(b => b.pageId)).toEqual(['first', 'second'])
  expect(session.undoDepth).toBe(1)
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(fixture())
})

it('经授权的工程接口从会话读取未保存工作簿，校验原件身份及并发别名', async () => {
  const session = new ProjectEditSession(fixture())
  const next = session.snapshot()
  next.files[book] = new Uint8Array([3, 2, 1])
  session.commit(next, 0)
  next.files[book][0] = 42
  expect(() => session.edit({ expectedRevision: 0, operationId: 'stale', operations: [
    { op: 'block.place', block: { id: 'new', pageId: 'second', path: book.toUpperCase(), frame } },
  ] })).toThrow('conflict')
  const [origin] = workspaceEmbeddedWorkbooks(session)
  expect(origin.assetId).toBe(book)
  expect(workspaceEmbeddedInventory(session).internal.find(item => item.id === book)?.views).toHaveLength(1)
  expect([...readGlxWorkbook(session, origin).bytes]).toEqual([3, 2, 1])
  expect(() => readGlxWorkbook(session, { ...origin, projectId: 'other' })).toThrow()
  const files = { registeredRoot: () => ({ resolvedPath: process.cwd() }) } as unknown as Parameters<typeof readWorkspaceSource>[0]
  const result = await readWorkspaceSource(files, 'ws', 'missing.glx', undefined, origin, undefined, undefined,
    ({ workspaceId, path }) => workspaceId === 'ws' && path === 'missing.glx' ? session : undefined)
  expect([...result.bytes]).toEqual([3, 2, 1])
})
