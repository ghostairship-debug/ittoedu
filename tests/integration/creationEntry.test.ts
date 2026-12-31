// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { writtenPages } from '../../src/main/workbench/execution/ordinaryReply'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const load = (...names: string[]) => ({ name: 'tools.load', input: { names } })
const loadWorkflow = load('workflow')
const authoring = ['produce', 'write', 'read', 'run', 'tools.load']
const preview: NonNullable<Parameters<typeof creationWorkspace>[3]> = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    viewport: { width: 1280, height: 800 }, readyState: 'complete', errors: [], elements: [],
  }),
  readResource: async () => { throw Error('Unexpected screenshot') },
}

it.each(['adjacent', 'overlap', 'human'])('tracks an observed quote across committed disk edits (%s)', async mode => {
  const to = 'trip.html', heading = '<h1>旧</h1>', title = '<h1>本月出游</h1>'
  const block = '<ol>第一站</ol>', text = '<ol>双月比较</ol>', final = '<footer>望亭</footer>'
  const previous = heading + block + final
  const f = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'read', input: { from: to } }
    if (turn === 2) return { name: 'write', input: { to, body: [
      { old: heading, text: title }, { old: final, text: '署名' },
      ...(mode === 'overlap' ? [{ old: '第一站', text: '第三站' }] : []),
    ] } }
    if (turn === 3) {
      if (mode === 'human') await writeFile(file, title + block + '手改署名')
      return { name: 'write', input: { to, body: [{ old: { start: '<ol>', end: '</ol>' }, text }] } }
    }
    return '已结束。'
  }, undefined, true, preview)
  const file = join(f.workspaceRoot, to)
  await writeFile(file, previous)
  const end = await f.send('先改标题和署名，再把列表换成双月比较。')
  expect(JSON.stringify(f.requests.map(r => r.messages))).not.toContain('sourceSplices')
  const expected = mode === 'adjacent' ? text + '署名' : mode === 'human' ? block + '手改署名' : '<ol>第三站</ol>署名'
  expect(await readFile(file, 'utf8'), JSON.stringify(end.tools.map(t => t.result?.kind))).toBe(title + expected)
})

it.each(['standalone', 'project'])('keeps the author in control of an unpinned, nonempty workspace (%s)', async mode => {
  const standalone = mode === 'standalone'
  const page = '<!doctype html><title>出发</title><p>潮汐记录</p>'
  const previous = 'export const tideLevel = 17'
  const companion = 'import { tideLevel } from "./gauge.js"; export const reading = tideLevel'
  const { workspaceRoot, requests, send } = await creationWorkspace((turn, request) => {
    if (turn === 1) return standalone
      ? { name: 'produce', input: { action: 'create', to: 'tide.html' } }
      : { name: 'read', input: { from: 'gauge.js' } }
    if (standalone && turn === 2) return page
    if (!standalone && turn === 2 && JSON.stringify(request.messages).includes(previous))
      return { name: 'produce', input: { action: 'create', to: 'summary.js', sources: ['gauge.js'] } }
    if (turn === 3 && JSON.stringify(request.messages).includes(previous)) return companion
    return '收到。'
  }, undefined, true, preview)
  await writeFile(join(workspaceRoot, 'gauge.js'), previous)
  await writeFile(join(workspaceRoot, 'other.md'), '旧活动的手写备注')
  const prefetch = vi.spyOn(AgentFileService.prototype, 'readCurrentMaterial')
  onTestFinished(() => { prefetch.mockRestore() })
  const end = await send(standalone ? '直接新建独立的 tide.html，无需读现有工程。'
    : '读取 gauge.js，再补一份 summary.js 导出当前水位。')
  const first = requests[0].tools?.map(t => t.name)
  expect(first).toEqual(expect.arrayContaining(authoring))
  expect(first?.filter(name => !authoring.includes(name))).toEqual([])
  expect(requests[0].tools?.find(t => t.name === 'read')?.inputSchema.properties).toHaveProperty('find')
  const supplied = prefetch.mock.calls.map(([, file]) => basename(file))
  expect(supplied).not.toContain('other.md')
  if (standalone) expect(supplied).not.toContain('gauge.js')
  expect(JSON.stringify(requests[0].messages)).not.toContain(previous)
  expect(JSON.stringify(requests)).not.toContain('旧活动的手写备注')
  expect(end.tools.map(t => t.call.name)).toEqual(standalone
    ? ['file.write', 'view.observe'] : ['file.read', 'file.write'])
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  if (standalone) {
    expect(requests).toHaveLength(2)
    expect(end.tools[0].requestId).toBe(requests[0].requestId)
    expect(end.requests.map(r => r.kind)).toEqual([undefined, 'file-author'])
    const review = String(end.messages.findLast(m => String(m.content).startsWith('工作流回执'))?.content)
    expect(review).toContain('工作流回执')
    expect(review).toContain('已保存')
    expect(review).toContain('tide.html')
    expect(review).not.toContain(page)
  } else {
    expect(first).not.toContain('file.save')
    expect(requests[1].tools).toEqual(requests[0].tools)
  }
  expect(await readFile(join(workspaceRoot, standalone ? 'tide.html' : 'summary.js'), 'utf8')).toBe(standalone ? page : companion)
  expect(await readFile(join(workspaceRoot, 'gauge.js'), 'utf8')).toBe(previous)
})

it('offers direct submission on the blank desktop and independent authors on demand', async () => {
  const { requests, send } = await creationWorkspace(n => n === 1 ? load('file.write', 'workflow', 'html.create', 'file.read') : '只讨论。',
    undefined, true, preview)
  const end = await send('先看看可以怎么做。')
  expect(end.status).toBe('completed')
  expect(requests[0].tools?.map(t => t.name)).toEqual(expect.arrayContaining(authoring))
  const extensions = requests[0].tools?.find(t => t.name === 'tools.load')
  expect(extensions?.inputSchema).toMatchObject({
    required: ['names'], properties: { names: { minItems: 1, items: { type: 'string' } } },
  })
  expect(extensions?.description).toContain('workflow')
  expect(extensions?.description).not.toContain('compute.run')
  expect(requests[0].tools?.some(t => ['file.list', 'file.grep', 'workflow', 'local.run'].includes(t.name))).toBe(false)
  expect(requests[0].tools?.find(t => t.name === 'write')?.inputSchema.properties).not.toHaveProperty('steps')
  expect(requests[1].tools?.some(t => t.name === 'html.create' || t.name === 'file.write')).toBe(false)
  const expanded = requests[1].tools?.map(t => t.name)
  expect(expanded).toEqual(expect.arrayContaining(['workflow', 'file.read']))
  expect(JSON.stringify(requests[1].tools?.find(t => t.name === 'workflow')?.inputSchema)).toContain('"files"')
  expect(expanded).not.toContain('file.deliver')
  expect(expanded).not.toContain('game.create')
})

it.each([false, true])('offers the compact page first with complete open pins, even alongside other files (%s)', async nearby => {
  const { host, workspaceRoot, send, requests } = await creationWorkspace(turn => turn === 1
    ? load('file.read', 'file.patch', 'view.check', 'document.export', 'html.create') : '先讨论。')
  await host.files.registerRoot(workspaceRoot)
  const documents = []
  for (const [name, content] of [['note.txt', '只收获叶片'], ['harvest.csv', '编号,数量\n007,14']]) {
    const file = join(workspaceRoot, name)
    await writeFile(file, content)
    const { documentId, epoch, revision } = await host.internalAPI.open(file)
    documents.push({ documentId, epoch, revision, pinned: true, writable: [{ kind: 'document' as const }] })
  }
  if (nearby) await writeFile(join(workspaceRoot, 'other.md'), '不应预读的正文')
  const base = host.tools.ordinaryTools()
  vi.spyOn(host.tools, 'ordinaryTools').mockReturnValue([...base, ...ordinaryTools.filter(t =>
    (t.name.startsWith('view.') || t.name === 'document.export') && !base.some(b => b.name === t.name))])
  vi.spyOn(host.tools, 'runImageRoles').mockReturnValue({ generate: { status: 'configured' }, edit: { status: 'configured' } })
  const end = await send('根据固定材料讨论。', [], documents)
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(requests[0].tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(authoring))
  expect(requests[0].tools?.some(t => ['file.list', 'file.grep', 'workflow', 'local.run'].includes(t.name))).toBe(false)
  expect(requests[0].tools?.find(t => t.name === 'write')?.inputSchema.properties).not.toHaveProperty('assets')
  const first = JSON.stringify(requests[0].messages)
  expect(first).toContain('只收获叶片')
  expect(first).toContain('007,14')
  expect(first).toContain("import rows from './文件.csv'")
  expect(first).toContain("import('./文件.csv')")
  expect(first).not.toContain('不应预读的正文')
  expect(requests[1].tools?.map(tool => tool.name)).toEqual(expect.arrayContaining([
    'file.read', 'file.patch', 'view.check', 'document.export',
  ]))
  expect(requests[1].tools?.some(t => t.name === 'html.create')).toBe(false)
})

it('keeps the named search through subsequent reads without adding unrequested operations', async () => {
  const content = '<!doctype html><title>收获</title><p>青色标记 14</p>'
  const { workspaceRoot, requests, send } = await creationWorkspace((turn, request) => {
    if (turn === 1) return load('file.grep')
    if (turn === 2) return { name: 'file.grep', input: { path: 'colors.md', query: '青色' } }
    if (turn === 3) return { name: 'read', input: { from: 'colors.md' } }
    if (turn === 4 && JSON.stringify(request.messages).includes('青色标记'))
      return { name: 'produce', input: { action: 'create', to: 'report.html', sources: ['instructions.txt', 'counts.csv', 'colors.md'] } }
    if (turn === 5 && JSON.stringify(request.messages).includes('青色标记')) return content
    return '收到。'
  }, undefined, true, preview)
  await writeFile(join(workspaceRoot, 'instructions.txt'), '根据旧配色做记录')
  await writeFile(join(workspaceRoot, 'counts.csv'), '数量\n14')
  await writeFile(join(workspaceRoot, 'colors.md'), '青色标记')
  const end = await send('查旧文件的配色再做一张记录页。', ['instructions.txt', 'counts.csv'])
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(end.tools.filter(t => !t.origin).map(t => t.call.name)).toEqual(['tools.load', 'file.grep', 'file.read', 'file.write'])
  expect(end.tools.filter(t => t.result?.kind === 'error')).toEqual([])
  expect(requests).toHaveLength(5)
  expect(end.requests[4].kind).toBe('file-author')
  expect(requests[4].tools ?? []).toEqual([])
  expect(end.messages[end.deliveryReplyIndex!].content).toContain('report.html')
  expect(requests[0].tools?.map(t => t.name)).toEqual(expect.arrayContaining(authoring))
  expect(requests[1].tools?.map(t => t.name)).not.toContain('workflow')
  expect(requests[1].tools).toEqual(requests[2].tools)
  expect(requests[2].tools?.map(t => t.name)).toContain('file.grep')
  expect(requests[2].tools?.filter(t => t.name !== 'file.grep')).toEqual(requests[0].tools)
  expect(requests[3].tools).toEqual(requests[2].tools)
  expect(await readFile(join(workspaceRoot, 'report.html'), 'utf8')).toBe(content)
})

it('keeps whole writes and commands out of discovery and rejects forged main-session calls', async () => {
  const denied = ['html.create', 'file.write', 'project.write', 'local.run', 'compute.run']
  const names = ['index.html', 'copy.HTM', 'styles.css', 'app.js', 'app.mjs', 'app.ts', 'logo.svg']
  const calls = [load(...denied), ...names.map(to => ({ name: 'write', input: { to, body: '<p>未授权</p>' } })),
    { name: 'write', input: { to: 'path.html' } }, { name: 'run', input: { argv: ['echo', 'blocked'] } },
    { name: 'file.write', input: { path: 'raw.html', mode: 'create', content: '<p>未授权</p>' } }]
  const f = await creationWorkspace(n => calls[n - 1] ?? '未写入。', undefined, true, preview)
  const end = await f.send('检查工具边界。')
  expect(end.tools[0].result).toMatchObject({ kind: 'read', data: { loaded: [] } })
  expect(end.tools.slice(1).every(t => t.result?.kind === 'error')).toBe(true)
  for (const t of end.tools.slice(1, names.length + 2)) expect(t.result).toMatchObject({ message: expect.stringContaining('produce') })
  for (const { tools } of f.requests) {
    expect(tools?.filter(t => denied.includes(t.name))).toEqual([])
    expect(tools?.find(t => t.name === 'run')?.inputSchema.properties).not.toHaveProperty('argv')
    expect(tools?.find(t => t.name === 'write')?.inputSchema).toHaveProperty('anyOf')
  }
  await expect(readFile(join(f.workspaceRoot, 'index.html'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['notes.md', 'NOTES.TXT', 'DATA.Json', 'rows.CSV'])('directly saves %s in one main request', async to => {
  const f = await creationWorkspace(() => ({ name: 'write', input: { to, body: '123', finish: true } }), undefined, true, preview)
  const end = await f.send('新建 ' + to)
  expect(end.status).toBe('completed')
  expect(end.requests.map(t => t.kind)).toEqual([undefined])
  expect(await readFile(join(f.workspaceRoot, to), 'utf8')).toBe('123')
})

it('loads named operations after workflow discovery and keeps the selected check through project reads', async () => {
  const allowed = ['file.patch', 'view.check', 'document.export']
  const unavailable = ['local.run', 'compute.run']
  const content = '<!doctype html><title>收获</title><p>蓝色 14</p>'
  const calls = [
    load('file.list'), { name: 'file.list', input: {} }, loadWorkflow,
    { name: 'tools.load', input: { names: [...allowed, ...unavailable] } },
    { name: 'read', input: { from: 'colors.md' } },
    { name: 'tools.load', input: { names: ['view.check', 'file.grep'] } },
    { name: 'file.grep', input: { path: 'colors.md', query: '蓝色' } },
    loadWorkflow, { name: 'produce', input: { action: 'create', to: 'report.html', sources: ['colors.md', 'counts.csv'] } },
  ]
  const { workspaceRoot, requests, send } = await creationWorkspace(turn => calls[turn - 1] ?? content,
    undefined, true, preview, true)
  await writeFile(join(workspaceRoot, 'instructions.txt'), '按原配色记录')
  await writeFile(join(workspaceRoot, 'counts.csv'), '数量\n14')
  await writeFile(join(workspaceRoot, 'colors.md'), '蓝色')
  const end = await send('参考目录中原有的配色和固定材料，做一张记录页。', ['instructions.txt', 'counts.csv'])
  const author = end.tools.filter(t => !t.origin)
  expect(author.filter(t => t.result?.kind === 'error')).toEqual([])
  expect(author.map(t => t.call.name)).toEqual(calls.map(t => t.name === 'read' ? 'file.read' : t.name === 'produce' ? 'file.write' : t.name))
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(requests).toHaveLength(calls.length + 1)
  expect(end.requests[calls.length].kind).toBe('file-author')
  expect(end.messages[end.deliveryReplyIndex!].content).toContain('report.html')
  const menus = requests.map(request => request.tools?.map(t => t.name) ?? [])
  expect(menus[1]).toContain('file.list')
  expect(requests[1].tools?.filter(t => t.name !== 'file.list')).toEqual(requests[0].tools)
  expect(menus[2]).not.toContain('ask_user')
  expect(menus[2]).not.toContain('file.grep')
  for (const i of [3, 8]) {
    const plan = requests[i].tools?.find(t => t.name === 'workflow')
    expect(JSON.stringify(plan?.inputSchema)).toContain('"plan"')
    expect(menus[i]).toEqual(expect.arrayContaining(authoring))
  }
  const discovery = requests[3].tools?.find(t => t.name === 'tools.load')?.inputSchema.properties as
    { names: { items: { enum?: string[] } } }
  expect(discovery).toHaveProperty('names.items')
  if (discovery.names.items.enum) expect(discovery.names.items.enum).toEqual(expect.arrayContaining(allowed))
  expect(author[3].result).toMatchObject({ kind: 'read', data: { loaded: expect.arrayContaining(allowed) } })
  expect(author[5].result).toMatchObject({ kind: 'read', data: { loaded: expect.arrayContaining(['view.check', 'file.grep']) } })
  expect(menus[4]).toEqual(expect.arrayContaining(allowed))
  expect(menus[4]).not.toContain('ask_user')
  expect(requests[5].tools).toEqual(requests[4].tools)
  expect(menus[5]).not.toContain('file.grep')
  expect(menus[7]).toContain('file.grep')
  for (const i of [5, 7]) {
    expect(menus[i]).toEqual(expect.arrayContaining(authoring))
    expect(menus[i]).not.toContain('workflow')
    expect(menus[i]).not.toContain('ask_user')
  }
  for (const name of unavailable) {
    expect(menus.flat()).not.toContain(name)
    expect(author[3].result).not.toMatchObject({ data: { loaded: expect.arrayContaining([name]) } })
  }
  expect(await readFile(join(workspaceRoot, 'report.html'), 'utf8')).toBe(content)
})

it('passes original text attachments by admitted identity even without a workspace path', async () => {
  const { workspaceRoot, send, materials, requests } = await creationWorkspace(turn => {
    if (turn === 1) return loadWorkflow
    if (turn === 2) return { name: 'workflow', input: { files: [{ path: 'intro.md', task: '写简介' }], finish: true } }
    return '新简介'
  })
  const attachment = await materials.receiveBytes({ name: '版本.txt', source: { kind: 'file' },
    bytes: new TextEncoder().encode('第三版在周二发布') })
  const end = await send('请整合这份附件。', [], [], [{ attachmentId: attachment.id, representationId: 'original-text' }])
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(requests[2].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(requests[2].messages).split('第三版在周二发布')).toHaveLength(2)
  expect(await readFile(join(workspaceRoot, 'intro.md'), 'utf8')).toBe('新简介')
})

it('uses after for a direct same-turn source and planned siblings without replacing the default pins', async () => {
  const files = [
    { path: 'art.js', task: '绘制封面', after: ['./base.txt'] },
    { path: 'style.css', task: '设置颜色', materials: [] },
    { path: 'app.js', task: '绑定选择', after: ['base.txt', 'art.js'] },
  ]
  const { workspaceRoot, requests, send } = await creationWorkspace((n, request) => {
    if (n === 1) return loadWorkflow
    if (n === 2) return [
      { name: 'write', input: { to: 'base.txt', body: '纪念卡数量 13' } },
      { name: 'workflow', input: { files, finish: true } },
    ]
    const prompt = JSON.stringify(request.messages)
    if (prompt.includes('绘制封面')) return 'window.coverNumber = 13'
    if (prompt.includes('设置颜色')) return '.cover { color: teal }'
    return 'window.selected = window.coverNumber'
  })
  await writeFile(join(workspaceRoot, 'brief.txt'), '蓝色纪念卡')
  const end = await send('制作一套卡片。', ['brief.txt'])
  expect(end.status, JSON.stringify(end.tools.filter(t => t.result?.kind === 'error'))).toBe('completed')
  expect(requests).toHaveLength(5)
  const prompts = requests.slice(2).map(r => JSON.stringify(r.messages))
  for (const { task } of files) {
    const prompt = prompts.find(value => value.includes(task))!
    for (const text of ['纪念卡数量 13', '蓝色纪念卡']) {
      expect(prompt.split(text)).toHaveLength(task === '设置颜色' ? 1 : 2)
    }
    expect(prompt.split('window.coverNumber =')).toHaveLength(task === '绑定选择' ? 2 : 1)
  }
})

it('passes the current working copy of a directly written dependency and leaves the human edit unsaved', async () => {
  let documentId = ''
  const { host, workspaceRoot, requests, send } = await creationWorkspace(async n => {
    if (n === 1) return { name: 'write', input: { to: 'brief.md', body: '开幕周六' } }
    if (n === 2) return loadWorkflow
    if (n === 3) {
      const opened = await host.internalAPI.open(join(workspaceRoot, 'brief.md'))
      documentId = opened.documentId
      await host.internalAPI.dispatch({ documentId, epoch: opened.epoch, baseRevision: opened.revision, actor: 'human',
        operationId: 'reschedule', mutation: { type: 'command', command: { type: 'markdown.replace', source: '改到周日' } } })
      return { name: 'workflow', input: { files: [{ path: 'notice.md', task: '写通知', after: ['brief.md'] }], finish: true } }
    }
    return '周日开幕'
  })
  await host.files.registerRoot(workspaceRoot)
  const end = await send('写一份安排和配套通知。')
  expect(end.workflow?.status).toBe('completed')
  expect(JSON.stringify(requests[3].messages)).toContain('改到周日')
  expect(JSON.stringify(requests[3].messages)).not.toContain('开幕周六')
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: '改到周日' } })
  expect(await readFile(join(workspaceRoot, 'brief.md'), 'utf8')).toBe('开幕周六')
})

it('does not resolve a refused creation as a dependency from the workspace', async () => {
  const { workspaceRoot, send, requests } = await creationWorkspace(n => n === 1 ? loadWorkflow : n === 2 ? [
    { name: 'write', input: { to: 'taken.txt', body: '新数量 2' } },
    { name: 'workflow', input: { files: [{ path: 'copy.js', task: '取数', after: ['taken.txt'] }] } },
  ] : '未交付。')
  await writeFile(join(workspaceRoot, 'taken.txt'), '过期数量 37')
  const end = await send('创建两个新文件。')
  expect(end.tools[1].result).toMatchObject({ kind: 'read', data: { saved: false } })
  expect(end.tools[2].result).toMatchObject({ kind: 'error', message: expect.stringContaining('taken.txt') })
  expect(end.workflow).toBeUndefined()
  expect(requests.every(r => !JSON.stringify(r.messages).includes('过期数量'))).toBe(true)
})

it.each([false, true])('offers independent files with shared agreements and both pins (also load file.write: %s)', async expand => {
  const files = [{ path: 'test.js', task: '写逻辑' }, { path: 'guide.md', task: '写使用说明' }]
  const shared = '从 test.js 导出 n，说明中也沿用该名称。'
  const { workspaceRoot, requests, send } = await creationWorkspace((turn, request) => {
    if (turn === 1) return expand ? load('workflow', 'file.write') : loadWorkflow
    if (turn === 2) return { name: 'workflow', input: { files, shared, finish: true } }
    if (request.tools?.length) return '已收到'
    return JSON.stringify(request.messages).includes('写逻辑') ? 'export const n = 14' : '本周有十四名。'
  })
  await writeFile(join(workspaceRoot, 'notes.txt'), '计划在星期五发布')
  await writeFile(join(workspaceRoot, 'data.csv'), '班级,人数\n丙,14')
  const end = await send('请做一个签到工具并给份说明。', ['notes.txt', 'data.csv'])
  const diagnostic = JSON.stringify({ status: end.status, failure: end.failure, tools: end.tools.map(t => [t.call.name, t.result?.kind === 'error' && t.result.message]) })
  const authorTurns = 2
  expect(requests[0].tools?.map(t => t.name)).toContain('write')
  expect(requests[0].tools?.map(t => t.name)).not.toContain('workflow')
  expect(requests[1].tools?.map(t => t.name)).toContain('write')
  expect(requests[1].tools?.some(t => t.name === 'file.write')).toBe(false)
  expect(JSON.stringify(requests.slice(0, authorTurns).map(r => r.messages))).not.toContain('先 file.write')
  const workflows = requests[1].tools?.filter(t => t.name === 'workflow')
  expect(workflows).toHaveLength(1)
  expect(JSON.stringify(workflows![0].inputSchema)).toContain('"files"')
  expect(JSON.stringify(workflows![0].inputSchema)).toContain('"plan"')
  expect(JSON.stringify(requests[0])).not.toContain('file.deliver')
  expect(end.tools[0].result).toMatchObject({ kind: 'read', data: { loaded: expect.arrayContaining(['workflow']) } })
  expect(end.workflow?.status, diagnostic).toBe('completed')
  expect(end.status, diagnostic).toBe('completed')
  expect(requests, diagnostic).toHaveLength(authorTurns + files.length)
  expect(end.requests).toHaveLength(authorTurns)
  for (const child of requests.slice(authorTurns)) {
    expect(child.tools ?? []).toHaveLength(0)
    const prompt = JSON.stringify(child.messages)
    for (const input of ['请做一个签到工具', shared, '计划在星期五发布', '丙,14']) expect(prompt.split(input)).toHaveLength(2)
  }
  expect(await readFile(join(workspaceRoot, 'test.js'), 'utf8')).toContain('n = 14')
  expect(await readFile(join(workspaceRoot, 'guide.md'), 'utf8')).toContain('十四名')
})

it.each([false, true])('shares the delegated entry and isolates the unsaved note (later edit: %s)', async edited => {
  const html = '<!doctype html><link rel="stylesheet" href="style.css"><button id="lamp">灯</button><script src="app.js"></script>'
  const instruction = '给灯加上交互和样式，另按便笺写简介。'
  const files = [
    { path: 'style.css', task: '设计点亮效果' },
    { path: 'app.js', task: '绑定开关事件' },
    { path: 'guide.md', task: '整理活动简介', materials: ['note.md'] },
  ]
  const output = ['#lamp.on { color: gold }', "lamp.onclick = () => lamp.classList.toggle('on')", '周五开灯']
  const { host, workspaceRoot, send, requests } = await creationWorkspace((turn, request) => {
    if (turn === 1) return { name: 'produce', input: { action: 'create', to: 'index.html', reply: true, sources: [] } }
    if (turn === 2) return html
    if (turn === 3) {
      expect(JSON.stringify(request.messages)).toContain('网页缺少本地资源')
      return JSON.stringify([{ old: '>灯</button>', text: '>开灯</button>' }])
    }
    if (turn === 4) return loadWorkflow
    if (turn === 5) return { name: 'workflow', input: { files, materials: ['index.html'], finish: true } }
    const prompt = JSON.stringify(request.messages)
    return output[files.findIndex(file => prompt.includes(file.task))] ?? '结束'
  }, async (_, __, saved) => {
    if (edited && saved === 'guide.md') await changeNote(draft.revision, '改到周六')
  }, true, preview, true)
  await host.files.registerRoot(workspaceRoot)
  const path = join(workspaceRoot, 'note.md')
  await writeFile(path, '原定周四')
  const { documentId, epoch, revision } = await host.internalAPI.open(path)
  const changeNote = (baseRevision: number, source: string) => host.internalAPI.dispatch({
    documentId, epoch, baseRevision, actor: 'human', operationId: 'manual-' + baseRevision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source } },
  })
  await changeNote(revision, '改到周五')
  const draft = await host.internalAPI.read(documentId)
  const end = await send(instruction, [], [{ documentId, epoch, revision: draft.revision, pinned: true, writable: [] }])
  expect(end.status, JSON.stringify(end.tools.map(t => [t.call.name, t.result?.kind === 'error' && t.result.message]))).toBe(edited ? 'partial' : 'completed')
  if (edited) expect(end.remainingGoal?.join()).toContain('当前稿已变化')
  expect(end.workflow?.status).toBe('completed')
  expect(requests).toHaveLength(5 + files.length)
  const prompts = requests.slice(5).map(r => JSON.stringify(r.messages))
  const prefixes = []
  for (const [i, file] of files.entries()) {
    const prompt = prompts.find(value => value.includes(file.task))!
    expect(prompt.split(instruction)).toHaveLength(2)
    expect(prompt).not.toContain('原定周四')
    if (file.path === 'guide.md') {
      expect(prompt).toContain('改到周五')
      expect(prompt).not.toContain('doctype html')
    } else {
      expect(prompt).not.toContain('改到周五')
      expect(prompt.split('doctype html')).toHaveLength(2)
      prefixes.push(prompt.slice(0, prompt.indexOf(file.task)))
    }
    expect(await readFile(join(workspaceRoot, file.path), 'utf8')).toBe(output[i])
  }
  expect(prefixes[0]).toContain('doctype html')
  expect(prefixes[0]).toBe(prefixes[1])
  expect(await readFile(path, 'utf8')).toBe('原定周四')
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: edited ? '改到周六' : '改到周五' } })
})

it('overlaps explicitly requested authors and passes all three saved sources to the dependent entry', async () => {
  const sources = [
    { path: 'data.js', task: '提供库存', text: 'window.stock = 17' },
    { path: 'style.css', task: '突出数字', text: '#count { font-weight: 700 }' },
    { path: 'app.js', task: '显示库存', text: "document.querySelector('#count').textContent = window.stock" },
  ]
  const entry = { path: 'index.html', task: '组装入口', after: sources.map(file => file.path) }
  const files = [...sources.map(({ path, task }) => ({ path, task })), entry]
  const shared = '在 #count 显示 window.stock。'
  const html = '<!doctype html><link rel="stylesheet" href="style.css"><p id="count"></p><script src="data.js"></script><script src="app.js"></script>'
  let active = 0, peak = 0, authorMs = 0, completed = 0, completedBeforeEntry = 0
  const { workspaceRoot, send, requests } = await creationWorkspace(async (turn, request) => {
    if (turn === 1) return loadWorkflow
    if (turn === 2) return { name: 'workflow', input: { files, shared, finish: true } }
    const prompt = JSON.stringify(request.messages)
    const source = sources.find(file => prompt.includes(file.task))
    const start = performance.now()
    if (source) peak = Math.max(peak, ++active)
    else completedBeforeEntry = completed
    // Leave headroom for the real host's journal and file I/O while measuring the entire run.
    await delay(source ? 2500 : 100)
    authorMs += performance.now() - start
    if (source) { active--; completed++ }
    return source?.text ?? html
  })
  const start = performance.now()
  const end = await send('请做一个库存看板。')
  const elapsedMs = performance.now() - start
  console.info('workflow authors', { peak, authorMs, elapsedMs })
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(end.workflow?.status).toBe('completed')
  expect(end.requests).toHaveLength(2)
  expect(writtenPages(end)).toEqual([join(workspaceRoot, entry.path)])
  expect(end.tools.some(t => t.call.name === 'view.observe')).toBe(false)
  expect(requests[0].tools?.map(tool => tool.name)).not.toContain('workflow')
  expect(requests[1].tools?.map(tool => tool.name)).toContain('workflow')
  expect(requests).toHaveLength(2 + files.length)
  expect(peak).toBeGreaterThanOrEqual(2)
  expect(elapsedMs).toBeLessThan(authorMs * 0.85)
  expect(completedBeforeEntry).toBe(sources.length)
  for (const child of requests.slice(2)) {
    expect(child.tools ?? []).toHaveLength(0)
    expect(JSON.stringify(child.messages).split(shared)).toHaveLength(2)
  }
  const entryPrompt = JSON.stringify(requests.at(-1)!.messages)
  expect(entryPrompt).toContain(entry.task)
  for (const { path, text } of sources) {
    expect(entryPrompt.split(text)).toHaveLength(2)
    expect(await readFile(join(workspaceRoot, path), 'utf8')).toBe(text)
  }
  expect(await readFile(join(workspaceRoot, entry.path), 'utf8')).toBe(html)
}, 15000)

it.each([true, false])('observes the workflow page once and leaves follow-up to the author (finish: %s)', async finish => {
  const html = '<!doctype html><p>原文</p>'
  const { send, requests, host, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return finish ? loadWorkflow : { name: 'tools.load', input: { names: ['workflow', 'document.export'] } }
    if (turn === 2) return { name: 'workflow', input: { files: [{ path: 'index.html', task: '做交互' }], finish } }
    return turn === 3 ? html : '已交件'
  }, undefined, true, preview, true)
  const end = await send(finish ? '做一个新网页。' : '做一个新网页，完成后我还要提问。')
  expect(end.status, JSON.stringify(end.failure ?? end.remainingGoal)).toBe('completed')
  expect(requests).toHaveLength(finish ? 3 : 4)
  const path = join(workspaceRoot, 'index.html')
  expect(writtenPages(end)).toEqual([path])
  const page = host.registry.list().find(s => s.binding.kind === 'file' && s.binding.path === path)
  expect(page).toMatchObject({ dirty: false, model: { source: html } })
  expect(end.tools.filter(t => t.call.name === 'view.observe')).toMatchObject([{
    origin: 'host', callId: expect.stringMatching(/:assembled$/), call: { input: { path, detail: 'state' } },
    result: { kind: 'read', data: { identity: { documentId: page!.documentId, epoch: page!.epoch, revision: page!.revision } } },
  }])
  if (finish) return
  expect(requests[3].tools?.map(t => t.name)).toContain('file.read')
  expect(requests[3].tools?.find(t => t.name === 'document.export')?.description)
    .toMatch(/format="html-offline".*内嵌.*CSS.*JS.*图片.*单文件 HTML.*无需.*Python/)
  expect(requests[3].tools?.map(t => t.name)).not.toContain('delegate.agent')
  expect(JSON.stringify(requests[3].messages)).toContain('已保存 index.html')
  expect(JSON.stringify(requests[3].messages)).not.toContain('needsReview=true')
})

it('hands the final script patch and delivered workflow page back in one receipt', async () => {
  const source = 'window.stock = 17'
  const html = '<!doctype html><title>库存</title><script src="data.js"></script>'
  const files = [{ path: 'data.js', task: '提供库存' }, { path: 'index.html', task: '显示库存', after: ['data.js'] }]
  const { send, requests, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return loadWorkflow
    if (turn === 2) return { name: 'workflow', input: { files, finish: false } }
    if (turn === 3) return source
    if (turn === 4) return html
    if (turn === 5) return { name: 'file.patch', input: { path: 'data.js', oldText: '17', newText: '28',
      deliver: true, destination: 'reader.html', finish: true } }
    return '已收到。'
  }, undefined, true, preview, true)
  const end = await send('做库存页和数据脚本，交件前把库存更新成 28。')
  const detail = JSON.stringify([end.remainingGoal, end.failure, end.tools.map(t => [t.call.name,
    t.result?.kind === 'error' || t.call.name === 'file.save' ? t.result : t.result?.kind])])
  expect(end.status, detail).toBe('completed')
  expect(requests, detail).toHaveLength(6)
  const receipt = JSON.stringify(requests[5].messages)
  expect(receipt).toContain('工作流回执')
  expect(receipt).toContain('reader.html')
  const entry = join(workspaceRoot, 'index.html')
  expect(end.tools.find(t => t.call.name === 'file.patch')?.revisionDelivery, detail).toMatchObject({ path: entry })
  expect(end.tools.filter(t => t.call.name === 'document.export'), detail).toHaveLength(1)
  expect(await readFile(join(workspaceRoot, 'data.js'), 'utf8')).toBe('window.stock = 28')
  expect(await readFile(entry, 'utf8')).toBe(html)
  expect(await readFile(join(workspaceRoot, 'reader.html'), 'utf8')).toMatch(/window\.stock\s*=\s*28/)
})

it('accepts an ordinary single-page submission after optional authors have finished', async () => {
  const { send, requests, workspaceRoot } = await creationWorkspace(n => {
    if (n === 1) return loadWorkflow
    if (n === 2) return { name: 'workflow', input: { files: [{ path: 'notes.md', task: '写说明' }] } }
    if (n === 3) return '操作说明'
    if (n === 4) return { name: 'produce', input: { action: 'create', to: 'demo.html' } }
    if (n === 5) return '<!doctype html><p>演示</p>'
    return '已保存'
  }, undefined, true, preview)
  const end = await send('做一个带说明的演示。')
  expect(end.status, JSON.stringify(end.remainingGoal)).toBe('completed')
  expect(end.tools[0].result).toMatchObject({ kind: 'read', data: { loaded: ['workflow'] } })
  expect(requests[1].tools?.map(tool => tool.name)).toEqual(expect.arrayContaining([...authoring, 'workflow']))
  expect(writtenPages(end)).toEqual([join(workspaceRoot, 'demo.html')])
  expect(requests).toHaveLength(5)
  const receipt = String(end.messages.findLast(m => String(m.content).startsWith('工作流回执'))?.content)
  expect(receipt).toContain('工作流回执')
  expect(receipt).toContain('demo.html')
})

it('exposes export on the first request after a direct page write following a partial delivery', async () => {
  const { send, requests } = await creationWorkspace(n => {
    if (n === 1) return loadWorkflow
    if (n === 2) return { name: 'workflow', input: { files: [{ path: 'guide.md', task: '写说明' }] } }
    if (n === 3) return '操作说明'
    if (n === 4) return { name: 'produce', input: { action: 'create', to: 'demo.html', reply: true } }
    if (n === 5) return '<!doctype html><p>演示</p>'
    return '已保存'
  }, undefined, true, undefined, true)
  const end = await send('做一个带说明的演示。')
  expect(end.status).toBe('completed')
  expect(requests[5].tools?.map(t => t.name)).toContain('document.export')
  expect(writtenPages(end).map(file => file.split(/[\\/]/).at(-1))).toEqual(['demo.html'])
})

it('returns a skipped same-batch follow-up to the author without replaying it', async () => {
  const { send, requests } = await creationWorkspace(turn => {
    if (turn === 1) return loadWorkflow
    if (turn === 2) return load('workflow', 'file.read')
    if (turn === 3) return [{ name: 'workflow', input: { files: [{ path: 'notes.md', task: '写介绍' }], finish: true } },
      { name: 'file.read', input: { path: 'notes.md' } }]
    return turn === 4 ? '正文' : '收到'
  })
  const end = await send('写一份介绍并查看。')
  expect(requests[2].tools?.map(t => t.name)).toEqual(expect.arrayContaining(['workflow', 'file.read']))
  expect(end.tools.find(t => t.call.name === 'file.read')?.notInvokedReason).toBe('workflow')
  expect(requests).toHaveLength(5)
  expect(requests[4].tools?.map(t => t.name)).toContain('file.read')
})

it('returns a partial delivery to the author who can add a dependent file without repeating the first', async () => {
  const { send, workspaceRoot, requests } = await creationWorkspace(n => {
    if (n === 1) return loadWorkflow
    if (n === 2) return { name: 'workflow', input: { files: [{ path: 'guide.md', task: '写说明' }] } }
    if (n === 3) return '示例共十步'
    if (n === 4) return { name: 'workflow', input: { files: [{ path: 'demo.html', task: '做演示', after: ['guide.md'] }], finish: true } }
    if (n === 5) return '<!doctype html><p>示例</p>'
    return '收到'
  })
  const end = await send('请制作可运行的演示并附使用说明。')
  expect(requests[3].tools?.map(t => t.name)).toEqual(expect.arrayContaining(['workflow', 'file.patch', 'produce']))
  expect(JSON.stringify(requests[3].messages)).toContain('已保存 guide.md')
  expect(end.workflow?.status, JSON.stringify(end.tools.map(t => t.result?.kind === 'error' && t.result.message))).toBe('completed')
  expect(requests).toHaveLength(5)
  expect(requests[4].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(requests[4].messages)).toContain('示例共十步')
  expect(await readFile(join(workspaceRoot, 'demo.html'), 'utf8')).toContain('<p>示例</p>')
})

it.each([true, false])('keeps full plans available after explicit discovery (coordination: %s)', async enabled => {
  const plan = { tasks: [{ name: '简介', task: '写简介', output: { path: 'intro.md', format: 'text' } }] }
  const { send, requests, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return loadWorkflow
    if (turn === 2) return { name: 'workflow', input: { action: 'start', plan } }
    return '一份简介'
  }, undefined, enabled)
  const end = await send('写一份简介。')
  expect(JSON.stringify(requests[1].tools?.find(t => t.name === 'workflow')?.inputSchema)).toContain('"plan"')
  expect(end.workflow?.status).toBe('completed')
  expect(await readFile(join(workspaceRoot, 'intro.md'), 'utf8')).toBe('一份简介')
})

it('offers discovery in both arms and never converts chat prose to a write', async () => {
  for (const enabled of [true, false]) {
    const { send, requests } = await creationWorkspace(() => '<html>示例</html>', undefined, enabled)
    const end = await send('只解释网页的含义')
    expect(end.tools).toEqual([])
    expect(requests[0].tools?.some(t => t.name === 'workflow')).toBe(false)
    expect(requests[0].tools?.map(t => t.name)).toEqual(expect.arrayContaining(['write', 'read']))
    expect(JSON.stringify(requests[0].messages)).not.toContain('先 file.write')
    expect(requests[0].tools?.map(t => t.name)).toContain('tools.load')
  }
})
