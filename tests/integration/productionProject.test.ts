// @vitest-environment node
import { mkdir, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { executionDisplay } from '../../src/core/tools/executionDisplay'
import { productionOperations } from '../../src/main/workbench/execution/productionWorkflow'
import type { ModelEvent, ModelRequest } from '../../src/shared/workbench/modelProvider'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

// Only model responses and preview state are scripted. The workspace, file
// services, offline HTML builder and export destination checks are real.
const preview: HostToolServices['htmlActions'] = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
  }),
  readResource: async () => { throw Error('No images requested') },
}
const project = (action: 'create' | 'edit') => ({
  name: 'produce', input: { action, project: true, to: 'index.html', offline: 'show.html' },
})
const entry = '<!doctype html><meta charset=utf-8><h1>展板初稿</h1><script src="app.js"></script>'
const script = 'document.title = "晚场六点"'
const source = '<<<file app.js>>>\n' + script + '\n<<<file index.html>>>\n' + entry
const brief = '交展板分件原稿，入口 index.html，另交独立页 show.html。'

function handoff(request: ModelRequest, exported: string) {
  const messages = request.messages.map(m => m.content).join('\n')
  expect(messages).toContain('工作流回执')
  expect(messages).toContain(exported)
  expect(messages).not.toMatch(/<h1>|document\.title|<<<file|<<<patch/)
}

const cut = '<<<file index.html>>>\n' + entry.slice(0, entry.indexOf('src='))
function broken({ requestId }: ModelRequest, text = cut) {
  const events: ModelEvent[] = [
    { requestId, sequence: 1, type: 'text.delta', text: '正在写原件', nonDelivery: 'commentary' },
    { requestId, sequence: 2, type: 'text.delta', text },
    { requestId, sequence: 3, type: 'response.failed', failure: {
      kind: 'transport', outcome: 'unknown', code: 'chatgpt-transport', message: '读取中断' } },
  ]
  return { events }
}

it('continues only the interrupted author text, keeps the first batch and exports once', async () => {
  const { provider, send, requests, workspaceRoot } = await creationWorkspace((turn, request) => {
    if (turn === 1) return project('create')
    if (turn === 2) return '<<<file app.js>>>\n' + script + '\n<<<more>>>'
    if (turn === 3) return broken(request)
    if (turn === 4) return cut.slice(-48).trimStart() + entry.slice(entry.indexOf('src='))
    return '已交付。'
  }, undefined, true, preview, true)
  Object.assign(provider, { retrySafety: 'pure-generation' })
  const run = await send(brief)
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  expect(run.requests[2]).toMatchObject({ state: 'failed', authorDraft: cut, failure: { outcome: 'unknown' } })
  expect(run.requests[2].usage).toBeUndefined()
  expect(requests).toHaveLength(5)
  expect(requests[3].tools).toEqual([])
  expect(requests[3].messages.at(-2)?.content).toBe(cut)
  handoff(requests[4], join(workspaceRoot, 'show.html'))
  expect(await readFile(join(workspaceRoot, 'index.html'), 'utf8')).toBe(entry)
  expect(await readFile(join(workspaceRoot, 'show.html'), 'utf8')).toContain('晚场六点')
  expect(run.tools.filter(t => t.call.name === 'document.export')).toHaveLength(1)
})

it.each(['mismatch', 'second cut', 'complete', 'unfinished note', 'file envelope'])('shows only an unsubmitted single-file body on the timeline (%s)', async mode => {
  const body = '<!doctype html><p>可取回的原稿' + '正文'.repeat(9000)
  const note = '<delivery-note>随稿说明'
  const prefix = mode === 'unfinished note' ? note : mode === 'file envelope' ? cut : note + '</delivery-note>\n' + body
  const work = await creationWorkspace((turn, request) => {
    if (turn === 1) return { name: 'produce', input: { action: 'create', to: 'index.html' } }
    if (turn === 2) return broken(request, prefix)
    if (turn === 3) return mode === 'complete' ? prefix.slice(-48) + '</p>'
      : mode === 'second cut' ? broken(request, '第二次断流') : '没有接上'
    return '交稿完毕'
  }, undefined, true, preview, true)
  Object.assign(work.provider, { retrySafety: 'pure-generation' })
  const run = await work.send('请创作一份网页 index.html')
  await work.events.flushPending()
  const { events } = await work.events.readPage({ conversationId: run.input.conversationId })
  const drafts = events.filter(event => event.type === 'text' && event.data.status === 'interrupted')
  if (mode === 'complete') {
    expect(run.status).toBe('completed')
    expect(await readFile(join(work.workspaceRoot, 'index.html'), 'utf8')).toBe(body + '</p>')
  } else {
    expect(work.requests).toHaveLength(3)
    expect(await readdir(work.workspaceRoot)).toEqual([])
    expect(JSON.stringify([run.messages, executionDisplay(run)])).not.toContain('可取回的原稿')
  }
  if (mode === 'mismatch' || mode === 'second cut') {
    expect(drafts).toHaveLength(1)
    const { label, textRef } = drafts[0]!.data
    expect(label).toContain('未写入的原稿片段')
    expect(Buffer.from(await work.events.readBlob(run.input.conversationId, textRef!)).toString()).toBe(body)
  } else expect(drafts).toHaveLength(0)
})

it('uses only one continuation across batches even after a successful seam and more', async () => {
  const first = '<<<file app.js>>>\ndocument.title = '
  const { provider, send, requests, workspaceRoot } = await creationWorkspace((turn, request) => {
    if (turn === 1) return project('create')
    if (turn === 2) return broken(request, first)
    if (turn === 3) return first + '"晚场六点"\n<<<more>>>'
    if (turn === 4) return broken(request)
    return '不应再次续写'
  }, undefined, true, preview, true)
  Object.assign(provider, { retrySafety: 'pure-generation' })
  const run = await send(brief)
  expect(requests).toHaveLength(4)
  expect(requests.slice(1).filter(request => !request.tools?.length)).toHaveLength(1)
  expect(requests[2].messages.at(-2)?.content).toBe(first)
  expect(requests[3].messages.at(-1)?.content).toContain('已收到前批原件')
  expect(run.requests[3]).toMatchObject({ state: 'failed', authorDraft: cut })
  expect(run.failure?.code).toBe('chatgpt-transport')
  expect(run.tools.some(t => t.call.name === 'file.write')).toBe(false)
  expect(await readdir(workspaceRoot)).toEqual([])
})

it.each(['mismatch', 'second cut', 'refusal', 'tool', 'ended'] as const)('does not write an unsafe continuation (%s)', async reason => {
  const { provider, send, requests, workspaceRoot } = await creationWorkspace((turn, request) => {
    if (turn === 1) return project('create')
    if (turn === 2) {
      const result = broken(request)
      if (reason === 'ended') Object.assign(result.events.at(-1)!, { outputEnded: true })
      if (reason === 'refusal') result.events.splice(1, 1, { type: 'text.delta', nonDelivery: 'refusal', text: cut, requestId: request.requestId, sequence: 2 })
      if (reason === 'tool') result.events.splice(2, 0, { type: 'tool.delta', index: 0, argumentsDelta: '{', requestId: request.requestId, sequence: 3 })
      return result
    }
    if (turn === 3 && reason === 'second cut') return broken(request, '再次中断')
    return '原文未接上。'
  }, undefined, true, preview, true)
  Object.assign(provider, { retrySafety: 'pure-generation' })
  const run = await send(brief)
  expect(await readdir(workspaceRoot)).toEqual([])
  expect(run.requests.filter(r => r.kind === 'file-author')).toHaveLength(['mismatch', 'second cut'].includes(reason) ? 2 : 1)
  expect(requests.length).toBe(['mismatch', 'second cut'].includes(reason) ? 3 : 2)
  if (reason === 'mismatch') expect(run.failure?.code).toBe('author-continuation-mismatch')
})

it('creates originals, exports once, then reads and revises a linked script in the same conversation', async () => {
  const { host, requests, send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return project('create')
    if (turn === 2) return source
    if (turn === 4) return project('edit')
    if (turn === 5) return { name: 'read', input: { from: 'app.js' } }
    if (turn === 6) return '<<<patch app.js>>>\n[{"old":"晚场六点","text":"晚场七点"}]'
    return '已更新。'
  }, undefined, true, preview, true)
  const page = join(workspaceRoot, 'index.html'), app = join(workspaceRoot, 'app.js'), output = join(workspaceRoot, 'show.html')
  const initial = await send(brief)
  expect(initial.status, JSON.stringify([initial.failure, initial.remainingGoal, initial.tools])).toBe('completed')
  expect(requests).toHaveLength(3)
  expect(requests[0].tools?.map(t => t.name)).toContain('produce')
  expect(requests[1].tools?.map(t => t.name)).toEqual(['read'])
  expect(initial.tools.some(t => t.call.name === 'file.read')).toBe(false)
  handoff(requests[2], output)
  expect(initial.tools.filter(t => t.call.name === 'document.export').map(t => t.result))
    .toMatchObject([{ data: { status: 'written', path: output } }])
  expect(await readFile(page, 'utf8')).toBe(entry)
  expect(await readFile(app, 'utf8')).toBe(script)
  const first = await readFile(output, 'utf8')
  expect(first).toContain('展板初稿')
  expect(first).toContain('晚场六点')

  for (const { documentId } of host.registry.list())
    await host.operate({ type: 'close', documentId, discardDirty: false })
  const hand = entry.replace('展板初稿', '手改横幅')
  const manuallyEdited = script + '\ndocument.body.dataset.owner = "手改标记"'
  await writeFile(page, hand)
  await writeFile(app, manuallyEdited)
  await writeFile(join(workspaceRoot, 'poster.txt'), '其他作品的正文不应自动进入本次任务')
  const updated = await send('保留手改，晚场改到七点，更新原稿和独立页。')
  expect(updated.status, JSON.stringify([updated.failure, updated.remainingGoal, updated.tools])).toBe('completed')
  expect(requests).toHaveLength(7)
  expect(requests[3].tools?.map(t => t.name)).toContain('produce')
  expect(requests[4].tools?.map(t => t.name)).toEqual(['read'])
  const author = JSON.stringify(requests[4].messages)
  expect(author).toContain('poster.txt')
  expect(author).not.toContain('其他作品的正文')
  expect(JSON.stringify(requests[5].messages.filter(m => m.role === 'tool'))).toContain('手改标记')
  handoff(requests[6], output)
  expect(requests[6].messages.map(m => m.content).join('\n')).not.toContain('固定材料 index.html 已变化')
  expect(updated.tools.filter(t => t.call.name === 'document.export').map(t => t.result))
    .toMatchObject([{ data: { status: 'written', path: output } }])
  expect(await readFile(page, 'utf8')).toBe(hand)
  expect(await readFile(app, 'utf8')).toBe(manuallyEdited.replace('晚场六点', '晚场七点'))
  const final = await readFile(output, 'utf8')
  expect(final).toContain('手改横幅')
  expect(final).toContain('手改标记')
  expect(final).toContain('晚场七点')
  expect(final).not.toContain('晚场六点')
})

it('exports a new project from its written entry when an older reference page is open', async () => {
  const { host, send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'produce', input: { ...project('create').input, sources: ['old.html'] } }
    if (turn === 2) return source
    return '已交付。'
  }, undefined, true, preview, true)
  const old = join(workspaceRoot, 'old.html')
  const reference = '<!doctype html><h1>上期展板</h1>'
  await writeFile(old, reference)
  const { documentId, epoch, revision } = await host.open(old)
  const run = await send('参考上期展板另做新版。' + brief, undefined,
    [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(run.tools.find(t => t.revisionDelivery)?.revisionDelivery?.path).toBe(join(workspaceRoot, 'index.html'))
  expect(await readFile(old, 'utf8')).toBe(reference)
  const delivered = await readFile(join(workspaceRoot, 'show.html'), 'utf8')
  expect(delivered).toContain('展板初稿')
  expect(delivered).toContain('晚场六点')
  expect(delivered).not.toContain('上期展板')
})

it('clears a refused export after the same entry is delivered to its requested path', async () => {
  const { send, workspaceRoot } = await creationWorkspace(async turn => {
    if (turn === 1) return project('create')
    if (turn === 2) return source
    if (turn === 3) {
      await rmdir(output)
      return { name: 'write', input: { to: 'index.html', offline: 'show.html' } }
    }
    return '已核对交件。'
  }, undefined, true, preview, true)
  const output = join(workspaceRoot, 'show.html')
  await mkdir(output)
  const run = await send(brief)
  expect(run.tools.filter(t => t.call.name === 'document.export').map(t => t.result)).toMatchObject([
    { kind: 'error', code: 'delivery-rejected' }, { data: { status: 'written', path: output } },
  ])
  expect(await readFile(output, 'utf8')).toContain('晚场六点')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
})

it.each(['missing entry', 'existing script'])('never delivers a stale or incomplete project (%s)', async mode => {
  const { send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return project('create')
    if (turn === 2) return mode === 'missing entry' ? '<<<file app.js>>>\n' + script : source
    return '未交齐。'
  }, undefined, true, preview, true)
  const app = join(workspaceRoot, 'app.js')
  if (mode === 'existing script') await writeFile(app, 'document.title = "已有手稿"')
  const run = await send(brief)
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal, run.tools])).toBe('partial')
  expect(await readdir(workspaceRoot)).not.toContain('show.html')
  if (mode === 'existing script') expect(await readFile(app, 'utf8')).toBe('document.title = "已有手稿"')
})

it.runIf(process.platform === 'win32')('checks all batch paths before resolving the first patch version', () => {
  const first = { to: 'src/App.js', body: [{ old: 'before', text: 'after' }] }
  expect(() => productionOperations([first, { ...first, to: 'src/app.js' }],
    { action: 'edit', project: true, to: 'index.html' }, process.cwd(), [], new Map())).toThrow('同一件原稿重复交付：src/app.js')
})

it.runIf(process.platform === 'win32').each([
  ['a.js', 'A.JS', false], ['a.js', 'A.JS', true],
  ['src/App.js', 'src/app.js', false], ['src/App.js', 'src/app.js', true],
] as const)('rejects duplicate deliveries %s and %s before any write (split=%s)', async (first, second, split) => {
  const start = '<<<file ' + first + '>>>\nconst a = 1'
  const end = '<<<file ' + second + '>>>\nconst a = 2\n<<<file index.html>>>\n' + entry
  const { send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return project('create')
    if (turn === 2) return start + '\n' + (split ? '<<<more>>>' : end)
    if (split && turn === 3) return end
    return '已检查'
  }, undefined, true, preview, true)
  const run = await send(brief)
  expect(run.requests.filter(r => r.kind === 'file-author')).toHaveLength(split ? 2 : 1)
  expect(run.tools[0]).toMatchObject({ call: { name: 'produce' }, result: { kind: 'error', code: 'production-incomplete',
    message: (split ? '同一件原稿重复交付：' : '本批重复交件，请合并同一文件的修改：') + second } })
  expect(run.tools.some(t => t.call.name === 'file.write')).toBe(false)
  expect(await readdir(workspaceRoot)).toEqual([])
})

it('continues a project in the same author and writes only after the last batch', async () => {
  let staged: string[] | undefined
  const { send, requests, workspaceRoot } = await creationWorkspace(async turn => {
    if (turn === 1) return project('create')
    if (turn === 2) return '<<<file app.js>>>\n' + script + '\n<<<more>>>'
    if (turn === 3) {
      staged = await readdir(workspaceRoot)
      return '<<<file index.html>>>\n' + entry
    }
    return '已交付。'
  }, undefined, true, preview, true)
  const run = await send(brief)
  expect(staged).toEqual([])
  expect(run.status).toBe('completed')
  expect(requests).toHaveLength(4)
  expect(requests[2].tools?.map(t => t.name)).toEqual(['read'])
  expect(JSON.stringify(requests[2].messages)).toContain('晚场六点')
  handoff(requests[3], join(workspaceRoot, 'show.html'))
  expect(await readFile(join(workspaceRoot, 'show.html'), 'utf8')).toContain('晚场六点')
})

it.each([true, false])('keeps a transferred standalone intact and offers only an export copy (accepted %s)', async accept => {
  const { send, requests, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return project('edit')
    if (turn === 2) return '<<<patch index.html>>>\n[{"old":"展板初稿","text":"展板新稿"}]'
    if (turn === 3) return accept ? { name: 'exportCopy', input: {} } : '旧版保留，独立页未更新。'
    return '原件已保留，新版已另存。'
  }, undefined, true, preview, true)
  const page = join(workspaceRoot, 'index.html')
  const old = join(workspaceRoot, 'show.html')
  await writeFile(page, entry)
  await writeFile(join(workspaceRoot, 'app.js'), script)
  await writeFile(old, '<p>从其他工作台带来的旧版</p>')
  const run = await send('原稿标题换成展板新稿，同时更新 show.html，' + (accept ? '冲突可另存。' : '禁止另存。'))
  expect(requests[2].tools?.map(t => t.name)).toEqual(['exportCopy'])
  expect(requests).toHaveLength(accept ? 4 : 3)
  expect(run.tools.filter(t => t.call.name === 'file.patch')).toHaveLength(1)
  expect(await readFile(old, 'utf8')).toContain('带来的旧版')
  expect(await readFile(page, 'utf8')).toContain('展板新稿')
  if (!accept) {
    expect(run.status).toBe('partial')
    expect(await readdir(workspaceRoot)).not.toContain('交付副本')
    return
  }
  expect(requests[3].tools ?? []).toHaveLength(0)
  const copy = join(workspaceRoot, '交付副本', 'show.html')
  expect(JSON.stringify(requests[3].messages)).toContain('交付副本')
  expect(await readFile(copy, 'utf8')).toContain('展板新稿')
})

it.each([
  { split: false, allowCopy: true },
  { split: true, allowCopy: true },
  { split: true, allowCopy: false },
])('resolves a direct export conflict without editing the old reader (split $split, allow copy $allowCopy)', async ({ split, allowCopy }) => {
  const patch = { to: 'app.js', body: [{ old: '晚场六点', text: '晚场七点' }] }
  const delivery = { offline: { entry: 'index.html', to: 'show.html' }, finish: true }
  const decision = split ? 3 : 2
  const { host, send, requests, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'write', input: split ? patch : { ...patch, ...delivery } }
    if (split && turn === 2) return { name: 'write', input: delivery }
    if (turn === decision) return allowCopy ? { name: 'exportCopy', input: {} } : '旧版保留，show.html 未更新。'
    return '原版未覆盖，新版在交付副本/show.html。'
  }, undefined, true, preview, true)
  const page = join(workspaceRoot, 'index.html'), app = join(workspaceRoot, 'app.js'), old = join(workspaceRoot, 'show.html')
  await writeFile(page, entry.replace('展板初稿', '手改横幅'))
  await writeFile(app, script)
  await writeFile(old, '<p>外来的旧版</p>')
  const { documentId, epoch, revision } = await host.open(page)
  const instruction = '保留手改横幅，改到晚场七点，同步更新 show.html。' + (allowCopy ? '冲突可另存。' : '禁止另存。')
  const run = await send(instruction, undefined, [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
  const exports = run.tools.filter(t => t.call.name === 'document.export')
  expect(exports[0]?.result).toMatchObject({ code: 'delivery-rejected', data: { destinationConflict: true } })
  expect(requests[decision - 1]?.tools?.map(t => t.name)).toEqual(['exportCopy'])
  expect(JSON.stringify(requests[decision - 1].messages)).toContain(instruction)
  const receipt = (request: ModelRequest) => request.messages.find(m =>
    typeof m.content === 'string' && m.content.startsWith('工作流回执'))?.content
  const saved = '已保存 ' + (split ? 'app.js' : app)
  expect(receipt(requests[decision - 1])).toContain(saved)
  expect(run.tools.filter(t => t.call.name === 'file.patch')).toHaveLength(1)
  expect(await readFile(app, 'utf8')).toContain('晚场七点')
  expect(await readFile(old, 'utf8')).toContain('外来的旧版')
  if (!allowCopy) {
    expect(requests).toHaveLength(decision)
    expect(run.status).toBe('partial')
    expect(run.messages.at(-1)?.content).toContain('show.html 未更新')
    expect(await readdir(workspaceRoot)).not.toContain('交付副本')
    return
  }
  const copy = join(workspaceRoot, '交付副本', 'show.html')
  expect(requests).toHaveLength(decision + 1)
  expect(receipt(requests[decision])).toContain(saved)
  handoff(requests[decision], JSON.stringify(copy))
  expect(exports).toHaveLength(2)
  expect(exports[1].result, JSON.stringify(exports.map(t => [t.call, t.hostExpectedDocument, t.result?.kind === 'error' && t.result.message])))
    .toMatchObject({ data: { status: 'written', path: copy } })
  const reader = await readFile(copy, 'utf8')
  expect(reader).toContain('手改横幅')
  expect(reader).toContain('晚场七点')
  expect(reader).not.toContain('晚场六点')
})

it.each(['stylesheet', 'entry', 'deleted'])('distinguishes removed background links from deleted images (%s)', async mode => {
  const delivery = { offline: { entry: 'index.html', to: 'show.html' }, finish: true }
  const { host, send, workspaceRoot } = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'write', input: { to: 'theme.css',
      body: [{ old: 'url("cover.svg")', text: mode === 'deleted' ? 'gold url("cover.svg")' : 'gold' }],
      ...(mode === 'stylesheet' && delivery) } }
    if (turn === 2 && mode !== 'stylesheet') {
      if (mode === 'deleted') await unlink(cover)
      await host.refreshHtmlFile(host.registry.get(documentId).read(), () => {})
      return { name: 'write', input: { to: 'index.html', body: [{ old: '展板', text: '展板二稿' }], ...delivery } }
    }
    return '已核对。'
  }, undefined, true, preview, true)
  const page = join(workspaceRoot, 'index.html'), style = join(workspaceRoot, 'theme.css'), cover = join(workspaceRoot, 'cover.svg')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>'
  await writeFile(page, '<!doctype html><link rel="stylesheet" href="theme.css"><h1>展板</h1>')
  await writeFile(style, 'body{background:url("cover.svg")}')
  await writeFile(cover, svg)
  const { documentId, epoch, revision } = await host.open(page)
  const run = await send('背景换成纯金色，保留原图并导出独立页 show.html。', undefined,
    [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
  expect(await readFile(style, 'utf8')).toContain('background:gold')
  if (mode === 'deleted') {
    expect(run.status, JSON.stringify([run.remainingGoal, run.tools])).toBe('partial')
    expect(await readdir(workspaceRoot)).not.toContain('show.html')
    return
  }
  expect(await readFile(cover, 'utf8')).toBe(svg)
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal, run.tools])).toBe('completed')
  const reader = await readFile(join(workspaceRoot, 'show.html'), 'utf8')
  if (mode === 'entry') expect(reader).toContain('展板二稿')
  expect(reader).toContain('gold')
  expect(reader).not.toContain('cover.svg')
})

it('reports only the saved sources of the page when export follows separate writes', async () => {
  const { host, events, send, requests, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'write', input: { to: 'notes.txt', body: '另一项工作' } }
    if (turn === 2) return { name: 'write', input: { to: 'app.js', body: [{ old: '晚场六点', text: '晚场七点' }] } }
    if (turn === 3) return { name: 'write', input: { offline: { entry: 'index.html', to: 'show.html' }, finish: true } }
    return '已保存原稿，独立页为 show.html。'
  }, undefined, true, preview, true)
  const page = join(workspaceRoot, 'index.html'), app = join(workspaceRoot, 'app.js')
  await writeFile(page, entry)
  await writeFile(app, script)
  const { documentId, epoch, revision } = await host.open(page)
  const run = await send('另写 notes.txt。把晚场改为七点，再导出 show.html。', undefined,
    [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
  expect(requests).toHaveLength(4)
  expect(run.tools.filter(t => t.call.name === 'document.export')).toHaveLength(1)
  expect(await readFile(join(workspaceRoot, 'notes.txt'), 'utf8')).toContain('另一项工作')
  expect(await readFile(join(workspaceRoot, 'show.html'), 'utf8')).toContain('晚场七点')
  const receipt = requests[3].messages.find(m => typeof m.content === 'string' && m.content.startsWith('工作流回执'))?.content
  expect(receipt).toContain('已保存 app.js')
  expect(receipt).toContain('已导出 ' + join(workspaceRoot, 'show.html'))
  expect(receipt).not.toContain('notes.txt')
  expect(run.messages.at(-1)?.content).toContain('独立页为 show.html')
  const delivered = (await events.readPage({ conversationId: run.input.conversationId })).events.filter(e => e.itemId.endsWith(':delivered'))
  expect(delivered).toHaveLength(0)
})
