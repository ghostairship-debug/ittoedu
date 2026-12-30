// @vitest-environment node
import { existsSync } from 'node:fs'
import { link, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProjectEditSession } from '../../../src/core/v2/projectEdit'
import { GlxWorkingCopyBridge } from '../../../src/main/workbench/external/GlxWorkingCopyBridge'
import { ExternalMcpService, type ExternalMcpServiceOptions } from '../../../src/main/workbench/external/ExternalMcpService'
import { prepareExternalMerge } from '../../../src/main/workbench/glx/glxExternalMerge'

const html = '<h1 id="title">未存标题</h1><p id="body">原文</p>'
const original = 'originals/票房.xlsx'

function draft() {
  const pages = ['home', 'other'].map(id => ({ id, title: id, path: id + '.html', width: 800, height: 600 }))
  const blocks = pages.map(({ id }) => ({ id: id + '-view', pageId: id, path: original, shared: true,
    frame: { x: 0, y: 0, w: 400, h: 300, z: 0 } }))
  const session = new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'p', title: '剧场', entry: 'home.html' },
    deck: { pages, toc: [{ pageIds: ['home', 'other'] }] },
    canvas: { blocks, cameras: [], states: [] }, bindings: { links: [] },
    files: { 'home.html': '已存', 'other.html': '<p>文稿</p>', [original]: new Uint8Array([1, 2, 3]) },
  })
  const next = session.snapshot()
  Object.assign(next.files, { 'home.html': html, 'style.css': 'h1 {color:teal}', 'app.js': 'run(42)',
    'data/input.json': '{"count":12}', [original]: new Uint8Array([0, 255, 44]) })
  session.commit(next, session.revision)
  return session
}

describe('外接 Agent 持有一个不可变基稿和独立标准文件目录', () => {
  it('完整物化未存手改，重排后按标识合并，一次撤销只移除本轮改动', async () => {
    const session = draft(), before = session.snapshot()
    const copy = await GlxWorkingCopyBridge.materialize(session)
    try {
      for (const [name, content] of Object.entries(before.files)) {
        const value = await readFile(join(copy.root, name))
        expect(typeof content === 'string' ? value.toString() : new Uint8Array(value)).toEqual(content)
      }
      expect(existsSync(join(copy.root, '.guoling'))).toBe(false)
      const human = session.snapshot()
      human.files['home.html'] = html.replace('未存标题', '人改标题')
      human.files['style.css'] = 'h1 {color:blue}'
      human.canvas.blocks[0]!.frame.x = 43
      session.commit(human, session.revision)
      await writeFile(join(copy.root, 'home.html'), '<p id="body">外接改文</p><h1 id="title">未存标题</h1>')
      await writeFile(join(copy.root, original), new Uint8Array([9, 8]))
      await writeFile(join(copy.root, 'app.js'), 'run(43)')
      expect((await copy.merge()).status).toBe('applied')
      const merged = session.snapshot()
      expect(merged.files).toMatchObject({ 'home.html': '<p id="body">外接改文</p><h1 id="title">人改标题</h1>',
        'style.css': 'h1 {color:blue}', 'app.js': 'run(43)' })
      expect([...merged.files[original]!]).toEqual([9, 8])
      expect(merged.canvas).toEqual(human.canvas)
      expect(session.undo()).toBe(true)
      expect(session.snapshot()).toEqual(human)
      expect(session.undo()).toBe(true)
      expect(session.snapshot()).toEqual(before)
    } finally { await copy.release() }
    expect(existsSync(copy.root)).toBe(false)
  })

  it('同字段与二进制冲突保留双方，整批不覆盖，释放目录后仍能取到外部提议', async () => {
    const session = draft(), copy = await GlxWorkingCopyBridge.materialize(session)
    const human = session.snapshot()
    human.files['home.html'] = html.replace('原文', '人稿')
    human.files[original] = new Uint8Array([1])
    session.commit(human, session.revision)
    const external = html.replace('原文', '外稿')
    try {
      await writeFile(join(copy.root, 'home.html'), external)
      await writeFile(join(copy.root, original), new Uint8Array([2]))
      await writeFile(join(copy.root, 'app.js'), 'run(77)')
      const result = await copy.merge()
      await copy.release()
      if (result.status !== 'conflict') throw new Error('应返回三方冲突')
      expect(result.conflicts).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'home.html', base: html, human: human.files['home.html'], external, reason: 'same-field' }),
        expect.objectContaining({ path: original, reason: 'binary' }),
      ]))
      expect(result.pending).toContainEqual({ path: 'app.js', external: 'run(77)' })
      expect(session.snapshot()).toEqual(human)
    } finally { await copy.release() }
  })

  it.each([
    ['map.svg', '<svg><text>北京</text><text>上海</text></svg>', '北京', '南京', '北海'],
    ['map.svg', '<svg><text><tspan>北京</tspan></text><text>上海</text></svg>', '北京', '老北京', '北京站'],
    ['cities.json', '[{"city":"北京","next":"上海"}]', '北京', '南京', '北海'],
    ['cities.json', JSON.stringify({ card: { label: JSON.stringify({ city: '北京' }) }, next: '上海' }), '北京', '南京', '北海'],
    ['weather.json', '{"temp":12,"city":"上海"}', '12', '-12', '12.5'],
    ['theme.css', '.card{left:-20px;content:"上海"}', '-20px', '-80px', '20px'],
    ['home.html', '<style>.card{left:-20px}</style><p>上海</p>', '-20px', '-80px', '20px'],
  ])('不把同一字段的两处修改拼成第三个值，核对时可单选并保留其他改动 %s %s', async (path, base, before, local, remote) => {
    const session = draft(), next = session.snapshot()
    next.files[path] = base
    session.commit(next, session.revision)
    const copy = await GlxWorkingCopyBridge.materialize(session)
    const human = base.replace(before, local)
    const external = base.replace(before, remote).replace('上海', '杭州')
    try {
      next.files[path] = human
      session.commit(next, session.revision)
      await writeFile(join(copy.root, path), external)
      expect(await copy.merge()).toMatchObject({ status: 'conflict', conflicts: [{ path, base, human, external, reason: 'same-field' }] })
      expect(session.snapshot().files[path]).toBe(human)
      const plan = prepareExternalMerge({ project: session.snapshot(), sessionId: 'cities', revision: session.revision,
        base: { [path]: base }, incoming: { [path]: external } })
      expect(plan.review.items).toMatchObject([{ path, kind: 'conflict', local: expect.stringContaining(local), returned: expect.stringContaining(remote) }])
      const id = plan.review.items[0]!.id
      expect(plan.apply([{ id, choice: 'local' }]).project.files[path]).toBe(human.replace('上海', '杭州'))
      expect(plan.apply([{ id, choice: 'returned' }]).project.files[path]).toBe(external)
    } finally { await copy.release() }
  })

  it('JSON 追加字段和换序后按键及记录 ID 保留手改和原文字面量', async () => {
    const session = draft(), next = session.snapshot()
    next.files['cities.json'] = '{"city":"北京"}'
    next.files['point.json'] = '{"id":1,"x":1}'
    next.files['route.json'] = '[{"id":1,"x":1},{"id":2,"x":1}]'
    session.commit(next, session.revision)
    const copy = await GlxWorkingCopyBridge.materialize(session)
    try {
      next.files['cities.json'] = '{"city":"南京"}'
      next.files['data/input.json'] = '{"count":13}'
      next.files['point.json'] = '{"id":1,"x":2}'
      next.files['route.json'] = '[{"id":1,"x":2.0},{"id":2,"x":1}]'
      session.commit(next, session.revision)
      await writeFile(join(copy.root, 'cities.json'), '{"city":"北京","next":"上海"}')
      await writeFile(join(copy.root, 'data/input.json'), '{"count":13, "before": 12}')
      await writeFile(join(copy.root, 'point.json'), '{"x":1,"id":1}')
      await writeFile(join(copy.root, 'route.json'), '[{"id":2,"x":1}, {"id":1,"x":1}]\n')
      expect((await copy.merge()).status).toBe('applied')
      expect(session.snapshot().files).toMatchObject({
        'cities.json': '{"city":"南京","next":"上海"}',
        'data/input.json': '{"count":13, "before": 12}',
        'point.json': '{"x":2,"id":1}',
        'route.json': '[{"id":2,"x":1}, {"id":1,"x":2.0}]\n',
      })
    } finally { await copy.release() }
  })

  it.each(['lists', 'records', 'groups', 'reused IDs'])('JSON 同一学员移往不同组时选择一次，保留独立的标题修改 %s', shape => {
    const project = draft().snapshot(), path = 'groups.json'
    const ann = { id: 42, name: 'Ann' }
    const roster = (room: string) => {
      const groups = ['A', 'B', 'C'].map((id, index) => ({ id: shape === 'reused IDs' ? 42 + index : id, members: id === room ? [ann] : [] }))
      if (shape === 'reused IDs') groups.push({ id: 45, members: [{ id: 42, name: 'Bob' }] })
      const rooms = shape === 'groups' || shape === 'reused IDs' ? groups : Object.fromEntries(groups.map(({ id, members }) =>
        [id, shape === 'lists' ? members : { members }]))
      return JSON.stringify({ rooms, title: 'Before' })
    }
    for (const [here, there] of [['B', 'C'], ['C', 'B']]) {
      const local = roster(here), returned = roster(there).replace('Before', 'After')
      project.files[path] = local
      const plan = prepareExternalMerge({ project, sessionId: 'rooms', revision: 1,
        base: { [path]: roster('A') }, incoming: { [path]: returned } })
      expect(plan.review.items).toMatchObject([{ path, kind: 'conflict' }])
      const id = plan.review.items[0]!.id
      expect(plan.apply([{ id, choice: 'local' }]).project.files[path]).toBe(local.replace('Before', 'After'))
      expect(plan.apply([{ id, choice: 'returned' }]).project.files[path]).toBe(returned)
    }
  })

  it.each(['A', 'B'])('JSON 从待分配名单调到不同层级的组时仍只保留一条记录，外部放入 %s', room => {
    const project = draft().snapshot(), path = 'groups.json'
    const ann = { id: 42, name: 'Ann' }
    const roster = (destination: string) => JSON.stringify({
      pool: destination === 'pool' ? [ann] : [], A: { members: destination === 'A' ? [ann] : [] },
      title: 'Before', B: { members: destination === 'B' ? [ann] : [] },
    })
    const local = roster('A'), incoming = roster(room).replace('Before', 'After')
    project.files[path] = local
    const plan = prepareExternalMerge({ project, sessionId: 'pool', revision: 1,
      base: { [path]: roster('pool') }, incoming: { [path]: incoming } })
    if (room === 'A') {
      expect(plan.review.items.some(item => item.kind === 'conflict')).toBe(false)
      expect(plan.apply([]).project.files[path]).toBe(incoming)
      return
    }
    expect(plan.review.items).toMatchObject([{ path, kind: 'conflict' }])
    const id = plan.review.items[0]!.id
    expect(plan.apply([{ id, choice: 'local' }]).project.files[path]).toBe(local.replace('Before', 'After'))
    expect(plan.apply([{ id, choice: 'returned' }]).project.files[path]).toBe(incoming)
  })

  it.each([false, true])('JSON 两份独立名册使用相同编号，只核对发生分歧的调组（整批来自外部 %s）', batchReturned => {
    const project = draft().snapshot(), path = 'groups.json'
    const groups = (name: string, room: string) => Object.fromEntries(['A', 'B', 'C'].map(key =>
      [key, room === key ? [{ id: 42, name }] : []]))
    const roster = (ann: string, bob: string, title = 'Before') => JSON.stringify({
      class1: groups('Ann', ann), class2: groups('Bob', bob), title,
    })
    const local = batchReturned ? roster('C', 'A') : roster('B', 'B')
    const incoming = batchReturned ? roster('B', 'B', 'After') : roster('C', 'A', 'After')
    project.files[path] = local
    const plan = prepareExternalMerge({ project, sessionId: 'classes', revision: 1, automatic: true,
      base: { [path]: roster('A', 'A') }, incoming: { [path]: incoming } })
    expect(plan.review.items).toMatchObject([{ path, kind: 'conflict', suggested: 'defer' }])
    const id = plan.review.items[0]!.id
    expect(plan.apply([{ id, choice: 'local' }]).project.files[path]).toBe(roster(batchReturned ? 'C' : 'B', 'B', 'After'))
    expect(plan.apply([{ id, choice: 'returned' }]).project.files[path]).toBe(roster(batchReturned ? 'B' : 'C', 'B', 'After'))
  })

  it.each(['B', 'C'])('选择一人的去向时仍保留另一人转入同组的独立修改 %s', room => {
    const project = draft().snapshot(), path = 'groups.json'
    const ann = { id: 42, name: 'Ann' }, bob = { id: 43, name: 'Bob' }
    const jim = { id: 44, name: 'Jim', score: 10 }, updated = { ...jim, score: 11 }
    const sheet = (data: object) => JSON.stringify(data, null, room === 'B' ? 2 : 0)
    const base = sheet({ A: [ann], B: [jim], C: [], D: [bob] })
    const single = sheet({ A: [], B: [updated, ann], C: [], D: [bob] })
    const second = room === 'B' ? [bob] : [], third = room === 'C' ? [bob] : []
    const both = sheet({ A: [], B: [jim, ...second], C: [ann, ...third], D: [] })
    const returned = sheet({ A: [], B: [updated, ...second], C: [ann, ...third], D: [] })
    const merged = sheet({ A: [], B: [updated, ann, ...second], C: third, D: [] })
    for (const [local, incoming] of [[single, both], [both, single]]) {
      project.files[path] = local
      const plan = prepareExternalMerge({ project, sessionId: 'rooms', revision: 1, automatic: true,
        base: { [path]: base }, incoming: { [path]: incoming } })
      expect(plan.review.items).toMatchObject([{ kind: 'conflict', suggested: 'defer' }])
      const id = plan.review.items[0]!.id
      expect(plan.apply([{ id, choice: 'local' }]).project.files[path]).toBe(local === single ? merged : returned)
      expect(plan.apply([{ id, choice: 'returned' }]).project.files[path]).toBe(incoming === single ? merged : returned)
    }
  })

  it.each([0, 50])('同号学员对调时不把一人的成绩合到另一人身上，两种选择均保留标题 %s', score => {
    const project = draft().snapshot(), path = 'groups.json'
    const ann = { id: 1, name: 'Ann', score: 0 }, bob = { id: 1, name: 'Bob', score: 0 }
    const base = JSON.stringify({ A: [ann], B: [bob], title: 'Before' })
    const local = base.replace('"score":0', '"score":95')
    const incoming = JSON.stringify({ A: [bob], B: [{ ...ann, score }], title: 'After' })
    project.files[path] = local
    const plan = prepareExternalMerge({ project, sessionId: 'rooms', revision: 1, automatic: true,
      base: { [path]: base }, incoming: { [path]: incoming } })
    expect(plan.review.items).toMatchObject([{ kind: 'conflict', suggested: 'defer' }])
    const id = plan.review.items[0]!.id
    expect(plan.apply([{ id, choice: 'local' }]).project.files[path]).toBe(local.replace('Before', 'After'))
    expect(plan.apply([{ id, choice: 'returned' }]).project.files[path]).toBe(incoming)
  })

  it('JSON 不同学员各自调组时仍能合入', () => {
    const project = draft().snapshot(), path = 'groups.json'
    const ann = { id: 42, name: 'Ann' }, bill = { id: 43, name: 'Bill' }
    const roster = (first: boolean, second: boolean) => JSON.stringify({
      A: first ? [] : [ann], B: first ? [ann] : [], C: second ? [] : [bill], D: second ? [bill] : [],
    })
    project.files[path] = roster(true, false)
    const plan = prepareExternalMerge({ project, sessionId: 'rooms', revision: 1,
      base: { [path]: roster(false, false) }, incoming: { [path]: roster(false, true) } })
    expect(plan.review.items).toMatchObject([{ path, kind: 'changed' }])
    expect(plan.apply([]).project.files[path]).toBe(roster(true, true))
  })

  it('JSON 无标识记录重排时让用户选择，不把第一行手改移到另一条记录', () => {
    const project = draft().snapshot(), path = 'route.json'
    const base = '[{"city":"北京","x":1},{"city":"上海","x":1}]'
    const local = '[{"city":"北京","x":2},{"city":"上海","x":1}]'
    const returned = '[{"city":"上海","x":1},{"city":"北京","x":1}]'
    project.files[path] = local
    const plan = prepareExternalMerge({ project, sessionId: 'route', revision: 1,
      base: { [path]: base }, incoming: { [path]: returned } })
    expect(plan.review.items).toMatchObject([{ path, kind: 'conflict', local, returned }])
    const id = plan.review.items[0]!.id
    expect(plan.apply([{ id, choice: 'local' }]).project.files[path]).toBe(local)
    expect(plan.apply([{ id, choice: 'returned' }]).project.files[path]).toBe(returned)
  })

  it('同文件的不同图层文字、样式与 JSON 字段可以同时改，撤销回到手稿', async () => {
    const session = draft(), next = session.snapshot()
    const svg = '<svg><text>北京</text><text>上海</text></svg>'
    const json = JSON.stringify({ city: '北京', note: '目的地"上海"' })
    Object.assign(next.files, { 'map.svg': svg, 'cities.json': json })
    session.commit(next, session.revision)
    const copy = await GlxWorkingCopyBridge.materialize(session)
    try {
      next.files['map.svg'] = svg.replace('北京', '南京')
      next.files['cities.json'] = json.replace('北京', '南京')
      session.commit(next, session.revision)
      const external = svg.replace('<text>', '<text fill="teal">').replace('上海', '杭州')
      await writeFile(join(copy.root, 'map.svg'), external)
      await writeFile(join(copy.root, 'cities.json'), json.replace('上海', '杭州'))
      expect((await copy.merge()).status).toBe('applied')
      expect(session.snapshot().files).toMatchObject({ 'map.svg': external.replace('北京', '南京'),
        'cities.json': json.replace('北京', '南京').replace('上海', '杭州') })
      expect(session.undo()).toBe(true)
      expect(session.snapshot()).toEqual(next)
    } finally { await copy.release() }
  })

  it('三方比较之后排队的人改先提交时，保留外接提议，不自动重试写入', async () => {
    const session = draft()
    let writes = 0
    const copy = await GlxWorkingCopyBridge.materialize({
      get revision() { return session.revision },
      snapshot: () => session.snapshot(),
      commit() {
        writes++
        const next = session.snapshot()
        next.files['app.js'] = 'run(900)'
        session.commit(next, session.revision)
        throw Object.assign(new Error('文档已改变'), { code: 'stale-revision' })
      },
    })
    try {
      await writeFile(join(copy.root, 'app.js'), 'run(77)')
      expect(await copy.merge()).toMatchObject({
        status: 'conflict', conflicts: [{ path: 'app.js', base: 'run(42)', human: 'run(900)', external: 'run(77)' }],
      })
      expect(writes).toBe(1)
    } finally { await copy.release() }
  })

  it.each([
    ['<p>abcd</p>', '<p>xbcd</p>', '<p>abcy</p>'],
    ['<p id="a">原文</p><p id="b">原文</p>', '<p id="a" class="hot">人稿</p><p id="b">原文</p>',
      '<p id="b">原文</p><p id="a">原文</p>'],
  ])('同处修改或重排后无法定位时保留双方 %s', async (base, human, external) => {
    const session = draft()
    const next = session.snapshot()
    next.files['home.html'] = base
    session.commit(next, session.revision)
    const copy = await GlxWorkingCopyBridge.materialize(session)
    try {
      next.files['home.html'] = human
      session.commit(next, session.revision)
      await writeFile(join(copy.root, 'home.html'), external)
      expect(await copy.merge()).toMatchObject({ status: 'conflict', conflicts: [{ base, human, external }] })
      expect(session.snapshot().files['home.html']).toBe(human)
    } finally { await copy.release() }
  })

  it.each(['.guoling', '.GUOLING'])('不接收直接写入 %s/deck.json 的工作副本', async dir => {
    const session = draft(), before = session.snapshot(), copy = await GlxWorkingCopyBridge.materialize(session)
    try {
      await mkdir(join(copy.root, dir))
      await writeFile(join(copy.root, dir, 'deck.json'), '{}')
      await writeFile(join(copy.root, 'home.html'), '不可提交')
      await expect(copy.merge()).rejects.toThrow(/guoling/i)
      expect(session.snapshot()).toEqual(before)
    } finally { await copy.release() }
  })

  it('拒收硬链接', async () => {
    const session = draft(), copy = await GlxWorkingCopyBridge.materialize(session)
    try {
      await link(join(copy.root, 'app.js'), join(copy.root, 'alias.js'))
      await expect(copy.merge()).rejects.toThrow(/链接/)
    } finally { await copy.release() }
  })
})

it('受管 ACP 仅在明确成功后回流，停止撤权不提交临时改动', async () => {
  const session = draft()
  const doc = { documentId: 'document', epoch: 'episode', revision: session.revision, writable: [{ kind: 'document' }] } as const
  let run = ''
  const service = new ExternalMcpService({
    settings: { read: async () => ({ permission: 'workspace' }) },
    conversations: { readWorkspace: async () => ({ rootPath: process.cwd() }) },
    registry: { list: () => [], get: () => ({ readIdentity: () => ({ dirty: false }) }) },
    files: { releaseRun() {} },
    gateway: {
      ordinaryTools: () => [], beginRun({ runId }: { runId: string }) { run = runId },
      prepareTaskSkills: async () => [], currentDocumentFacts: async () => [{ ...doc, target: 'page' }],
      stop() {}, runIdsForDocument: () => [run],
    },
    workspaceRoot: async () => process.cwd(),
    managedConversation: { workspaceId: 'space', conversationId: 'thread', workingCopySession: async () => ({ session }) },
  } as unknown as ExternalMcpServiceOptions)
  async function start(original?: string) {
    const task = await service.prepareManagedTask({ documents: [original
      ? { ...doc, selection: [{ kind: 'source-asset', path: original }] } : doc] })
    expect(task.workingCopyRunId).toBe(run)
    expect(task.capabilityContext).toContain('project.edit')
    const { root, project } = JSON.parse(task.capabilityContext.split('\n')[1]!)
    expect(project).not.toHaveProperty('pageId')
    if (original) expect(project).toMatchObject({ originals: [original], contexts: [] })
    else expect(project).toEqual({ revision: doc.revision, pages: [
      { id: 'home', title: 'home', path: 'home.html' }, { id: 'other', title: 'other', path: 'other.html' },
    ] })
    return root as string
  }
  try {
    const first = await start('app.js')
    await writeFile(join(first, 'home.html'), '已中止')
    await service.suspendManaged()
    expect(existsSync(first)).toBe(false)
    expect(session.snapshot().files['home.html']).toBe(html)
    const second = await start()
    await writeFile(join(second, 'home.html'), '已完成')
    expect((await service.completeManagedWorkingCopy(run)).status).toBe('applied')
    expect(session.snapshot().files['home.html']).toBe('已完成')
    expect(existsSync(second)).toBe(false)
  } finally { await service.close() }
})
