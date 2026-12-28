// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each([true, false])('only an explicit original submission binds a new non-HTML file (%s)', async original => {
  const path = 'demo.js', source = '  \n  export const ONLY_IN_DEMO = 47\n  '
  const { workspaceRoot, send, requests, runs, materials, host } = await creationWorkspace(n => {
    if (n === 1) return { name: 'tools.load', input: { names: ['file.write'] } }
    if (n === 2) return { name: 'file.write', input: { mode: 'create', path, ...(original && { original, finish: true }) } }
    return original ? source : '只讨论。'
  })
  const material = '排练时长四十七分钟', supplement = '谢幕不计时'
  const file = join(workspaceRoot, '时间.md')
  const attachment = await materials.receiveBytes({ name: '细则.txt', source: { kind: 'file' }, bytes: Buffer.from(supplement) })
  await host.files.registerRoot(workspaceRoot)
  await writeFile(file, '旧稿时长三十分钟')
  const { documentId, epoch, revision } = await host.internalAPI.open(file)
  await host.internalAPI.dispatch({ actor: 'human', documentId, epoch, baseRevision: revision,
    operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: material } } })
  const draft = await host.internalAPI.read(documentId)
  const run = await send('按材料新建一份 demo.js。', [], [
    { documentId, epoch, revision: draft.revision, pinned: true, writable: [] },
  ], [{ attachmentId: attachment.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }])
  expect(requests[1].tools?.map(t => t.name)).toContain('file.write')
  if (!original) {
    expect(requests.every(r => r.tools?.length)).toBe(true)
    expect(await readdir(workspaceRoot)).toEqual(['时间.md'])
    return
  }
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  expect(requests, JSON.stringify(run.tools.map(t => [t.call.name, t.result?.kind === 'error' ? t.result.message : t.result?.kind]))).toHaveLength(3)
  expect(requests[2].tools ?? []).toHaveLength(0)
  expect(requests[2].selection).toEqual(requests[0].selection)
  const message = JSON.stringify(requests[2].messages)
  for (const sourceText of [material, supplement]) expect(message.split(sourceText)).toHaveLength(2)
  expect(message).not.toContain('旧稿时长三十分钟')
  expect(await readFile(file, 'utf8')).toBe('旧稿时长三十分钟')
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: material } })
  expect(JSON.stringify((await runs.read(run.runId))?.messages)).not.toContain('ONLY_IN_DEMO')
  expect(await readFile(join(workspaceRoot, path), 'utf8')).toBe(source)
})

type Wire = { model: string; input: unknown[]; tools?: { name: string; parameters: { properties: Record<string, unknown> } }[]; prompt_cache_key?: string }

// Capture exactly what the Responses adapter would send. No provider usage
// or cache hits are simulated. The workspace, edit and original write paths are real.
async function desktop(answer: (index: number) => string | { name: string; input: object }, enableSave = false) {
  const root = await mkdtemp(join(tmpdir(), 'light-handoff-'))
  const documents = new DocumentHostService(join(root, 'docs'))
  const settings = new ExecutionSettingsStore({ directory: join(root, 'settings'), encryption: {
    isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: data => data.toString(),
  } })
  const { connection } = await settings.saveConnection({ apiKey: 'fixture', connection: {
    provider: 'openai', protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1', accountId: 'fixture',
    authKind: 'api-key', billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' },
  } })
  await settings.saveProfile({ roles: { conversation: { connectionId: connection.id, model: 'gpt-6.3-astra' },
    vision: null, imageGenerate: null, imageEdit: null } })
  const packets: Wire[] = [], raw: string[] = []
  const service = new ExecutionDesktopService({ directory: join(root, 'desktop'), documents, settings,
    authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }),
    fetch: async (_, init) => {
      raw.push(String(init?.body))
      const i = packets.push(JSON.parse(raw.at(-1)!)) - 1
      const call = (name: string, input: object) => ({ type: 'function_call', name: modelToolWireName(name), call_id: 'call-' + i, arguments: JSON.stringify(input) })
      const text = (value: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: value }] })
      const reply = answer(i)
      const item = typeof reply === 'string' ? text(reply) : call(reply.name, reply.input)
      return new Response('data: ' + JSON.stringify({ type: 'response.completed',
        response: { id: 'response-' + i, status: 'completed', output: [item] } }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  onTestFinished(async () => {
    await service.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const { workspace } = await service.operate({ type: 'workspace', root: null }) as ExecutionWorkspace
  const deliveries = enableSave ? new DocumentDeliveryService({
    documents: { read: documents.internalAPI.read, saveWithFact: documents.saveWithFact.bind(documents),
      lookupSave: documents.lookupSave.bind(documents),
      withFileLease: (id, work) => documents.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(join(root, 'delivery')), authorize: async () => {},
    workspaceRoot: () => workspace.rootPath,
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested,
      () => ({ permission: 'workspace', workspaceRoot: workspace.rootPath })),
    resolveExportDestination: async () => null, writer: workbenchExportWriter,
  }) : undefined
  documents.tools.configureHostServices({ deliveries, htmlActions: {
    execute: async (_, { documentId, epoch, revision }) => ({
      source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
      readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
    }),
    readResource: async () => { throw Error('No frame requested') },
  } })
  const { workspaceId, conversationId } = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId }) as ConversationRecord
  const send = async (text: string, extra: Partial<ExecutionSendInput>) => {
    const current = await service.operate({ type: 'conversation', workspaceId, conversationId }) as ConversationRecord
    const sent = await service.operate({ type: 'send', workspaceId, conversationId, submissionId: randomUUID(), text,
      expectedRevision: current.revision, mode: 'queue', permission: 'workspace', documents: [], attachments: [],
      fileContext: { references: [], openFiles: [] }, ...extra }) as ExecutionSendResult
    const run = await service.engine.wait(sent.run!.runId)
    expect(run.status, JSON.stringify(run.failure ?? run.remainingGoal)).toBe('completed')
    return run
  }
  return { workspace, documents, send, packets, raw }
}

it.each(['original', 'inline'])('hands the saved page and human edit to the next Responses turn (%s)', async mode => {
  const path = 'meeting.html', source = '<!doctype html><title>原署名</title><p>南厅 47 席</p><script>\n'
    + '/* intact artwork */\n'.repeat(1500) + 'function greet(){return "hello"}</script>'
  const firstEdit = mode === 'original' ? 2 : 1
  const { workspace, documents, send, packets, raw } = await desktop(i => i === 0
    ? { name: 'write', input: { to: path, ...(mode === 'inline' && { body: source, finish: true }) } }
    : i < firstEdit ? source
    : i === firstEdit ? { name: 'file.patch', input: { path, oldText: '南厅 47 席', newText: '南厅 48 席' } }
    : '已按要求处理。')
  await writeFile(join(workspace.rootPath, 'brief.txt'), '南厅有四十七个座位。')
  const first = await send('新建独立网页 meeting.html。', { fileContext: { openFiles: [],
    references: [{ pinned: true, path: 'brief.txt', scope: 'file' }] } })
  expect(packets).toHaveLength(firstEdit)
  const menu = packets[0].tools!
  expect(menu.map(tool => tool.name)).toEqual(expect.arrayContaining(['produce', 'write', 'read', 'tools.load'].map(modelToolWireName)))
  expect(first.tools.filter(tool => !tool.origin).map(tool => tool.call.name)).toEqual([mode === 'inline' ? 'file.write' : 'html.create'])
  const write = menu.find(tool => tool.name === modelToolWireName('write'))!.parameters.properties
  expect(write).toMatchObject({ to: { type: 'string' }, body: expect.any(Object), finish: { type: 'boolean' }, note: { type: 'string' } })
  expect(write).not.toHaveProperty('destination')
  expect(write).not.toHaveProperty('check')
  expect(raw[0]).toContain('南厅有四十七个座位')
  const filename = join(workspace.rootPath, path)
  expect(await readFile(filename, 'utf8')).toBe(source)
  const session = documents.registry.findOpenFile(filename)!
  const { documentId, epoch, revision } = session.read()
  const hand = source.replace('原署名', '手改保留')
  await documents.internalAPI.dispatch({ actor: 'human', documentId, epoch, baseRevision: revision,
    operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: hand } } })
  const input = () => ({ documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' as const }] }] })
  await send('增加一个名额。仅改当前稿，暂不保存。', input())
  expect(packets[firstEdit].tools?.map(t => t.name)).toContain(modelToolWireName('file.patch'))
  await send('确认现有名额，不改。', input())
  const evidence = packets.map((packet, index) => {
    const prior = packets[index - 1]
    const previousBytes = Buffer.from(raw[index - 1] ?? ''), currentBytes = Buffer.from(raw[index])
    let common = 0
    while (common < previousBytes.length && currentBytes[common] === previousBytes[common]) common++
    return { index, tools: packet.tools?.length ?? 0, toolBytes: Buffer.byteLength(JSON.stringify(packet.tools ?? [])),
      bytes: currentBytes.length, common,
      keyMatch: !!prior?.prompt_cache_key && prior.prompt_cache_key === packet.prompt_cache_key,
      inputPrefix: !!prior && JSON.stringify(packet.input.slice(0, prior.input.length)) === JSON.stringify(prior.input),
      rows: packet.input.length, artwork: raw[index].split('intact artwork').length - 1 }
  })
  if (process.env.HANDOFF_CAPTURE) {
    await writeFile(join(process.env.HANDOFF_CAPTURE, mode + '.json'), JSON.stringify(evidence, null, 2))
    await writeFile(join(process.env.HANDOFF_CAPTURE, mode + '.jsonl'), raw.join('\n'))
  }
  if (mode === 'original') {
    expect(evidence[1]).toMatchObject({ tools: 0, keyMatch: true, inputPrefix: true })
    expect(evidence[firstEdit].keyMatch).toBe(true)
  }
  expect(raw[firstEdit]).toContain('手改保留')
  expect(raw[firstEdit]).toContain('南厅 47 席')
  expect(raw[firstEdit]).toContain('greet')
  expect(raw[firstEdit]).not.toContain('intact artwork')
  expect(await readFile(filename, 'utf8')).toBe(source)
  expect(session.read()).toMatchObject({ dirty: true, model: { source: hand.replace('南厅 47 席', '南厅 48 席') } })
  expect(packets).toHaveLength(firstEdit + 3)
  expect(evidence[firstEdit + 1]).toMatchObject({ keyMatch: true, inputPrefix: true })
  expect(evidence[firstEdit + 2]).toMatchObject({ keyMatch: true, inputPrefix: true })
  if (mode === 'original') expect(JSON.stringify(first.messages)).not.toContain('intact artwork')
})

it('delegates creation then edits the unsaved current page in the same desktop conversation', async () => {
  const path = 'meeting.html', brief = '南厅四十七席，留出校订署名。'
  const source = '<!doctype html><title>原署名</title><p>南厅 47 席</p><script>\n'
    + '/* author-only artwork */\n'.repeat(1400) + 'function greet(){return "hello"}</script>'
  const hand = source.replace('原署名', '保留手改署名')
  const patch = { old: '南厅 47 席', text: '南厅 48 席' }
  const replies = [
    { name: 'produce', input: { action: 'create', to: path } }, source, '已保存原件。',
    { name: 'produce', input: { action: 'edit', to: path } }, JSON.stringify([patch]), '已更新名额并保存。',
  ]
  const { workspace, documents, send, packets, raw } = await desktop(i => replies[i] ?? '收到。', true)
  await writeFile(join(workspace.rootPath, 'brief.txt'), brief)
  const filename = join(workspace.rootPath, path)
  const first = await send('按附件新建独立网页 meeting.html。', { fileContext: { openFiles: [],
    references: [{ pinned: true, path: 'brief.txt', scope: 'file' }] } })
  expect(packets).toHaveLength(3)
  expect(raw[1]).toContain(brief)
  expect(await readFile(filename, 'utf8')).toBe(source)
  const session = documents.registry.findOpenFile(filename)!
  const { documentId, epoch, revision } = session.read()
  await documents.internalAPI.dispatch({ actor: 'human', documentId, epoch, baseRevision: revision,
    operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: hand } } })
  expect(session.read()).toMatchObject({ dirty: true })
  expect(await readFile(filename, 'utf8')).toBe(source)
  const second = await send('南厅增加一个名额，保留刚改的署名，保存 meeting.html。', {
    documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' }] }],
    fileContext: { references: [], openFiles: [{ documentId, path: filename, active: true, format: 'html' }] },
  })
  const names = (i: number) => packets[i].tools?.map(t => t.name) ?? []
  expect(packets, JSON.stringify(second.tools.map(t => t.result?.kind === 'error' ? t.result.message : t.call.name))).toHaveLength(6)
  expect(new Set(packets.map(p => p.model))).toEqual(new Set(['gpt-6.3-astra']))
  for (const i of [0, 3]) {
    expect(names(i)).toEqual(expect.arrayContaining(['produce', 'read', 'write', 'tools.load'].map(modelToolWireName)))
    expect(names(i)).not.toContain(modelToolWireName('run'))
    expect(packets[i].tools!.find(t => t.name === modelToolWireName('produce'))!.parameters.properties).toMatchObject({
      action: { enum: ['create', 'edit', 'repair'] }, to: { type: 'string' },
    })
    expect(names(i + 1)).toHaveLength(0)
    expect(names(i + 2)).toContain(modelToolWireName('produce'))
    expect(names(i + 2)).not.toContain(modelToolWireName('write'))
    expect(raw[i + 2]).toContain('工作流回执')
    expect(raw[i + 2]).toContain('已保存')
    expect(raw[i + 2]).toContain(path)
    expect(raw[i + 2]).not.toMatch(/author-only artwork|保留手改署名|南厅 4[78] 席|原署名/)
  }
  expect(raw[3]).not.toContain('author-only artwork')
  expect(raw[4]).toContain('保留手改署名')
  expect(raw[4]).toContain(patch.old)
  expect(raw[4]).not.toContain('原署名')
  expect(raw[4].split('author-only artwork')).toHaveLength(1401)
  expect(first.tools.filter(t => !t.origin).map(t => t.call.name)).toEqual(['file.write'])
  expect(second.tools.filter(t => !t.origin).map(t => t.call.name)).toEqual(['file.patch'])
  expect(second.tools.filter(t => t.call.name === 'file.save')).toHaveLength(1)
  const updated = hand.replace(patch.old, patch.text)
  expect(session.read()).toMatchObject({ dirty: false, model: { source: updated } })
  expect(await readFile(filename, 'utf8')).toBe(updated)
})

it.each(['new', 'mixed', 'specified'])('keeps two live pins and a stable author environment through assembly (%s)', async mode => {
  const read = mode === 'specified'
  const old = '<!doctype html><title>旧工作坊</title><p>早场</p>'
  const body = '<p>午场</p><script src="./sign.js"></script>'
  const entry = '<!doctype html><title>新工作坊</title>' + body
  const script = 'document.querySelector("p").textContent += "开放"'
  const actions = [
    ...(read ? [{ name: 'read', input: { from: 'archive.html' } }] : []),
    read ? { name: 'write', input: { to: 'archive.html', body: [{ old: '<p>早场</p>', text: body }] } }
      : { name: 'write', input: { to: 'index.html', body: entry } },
    { name: 'write', input: { to: 'sign.js', body: script } },
  ]
  const { workspace, documents, send, packets, raw } = await desktop(i => actions[i] ?? '已交稿。')
  const file = (name: string) => join(workspace.rootPath, name)
  if (mode !== 'new') await writeFile(file('archive.html'), old)
  const pin = async (name: string, text: string, writable: boolean) => {
    await writeFile(file(name), text)
    const { documentId, epoch, revision } = await documents.open(file(name))
    return { documentId, epoch, revision, pinned: true, writable: writable ? [{ kind: 'document' as const }] : [] }
  }
  const note = await pin('brief.txt', '旧说明在磁盘上', false)
  const changed = '仅在第二场开放前厅'
  await documents.internalAPI.dispatch({ documentId: note.documentId, epoch: note.epoch, baseRevision: note.revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: changed } } })
  note.revision = (await documents.internalAPI.read(note.documentId)).revision
  const count = await pin('seats.csv', '区域,座位数\n南厅,23', true)
  const pins = [note, count]
  const active = mode === 'mixed' ? count : note
  const run = await send(read ? '用 archive.html 作入口，改成午场，标题不动。' : '根据两份材料另写一个页面。', {
    documents: pins,
    fileContext: { references: [], openFiles: pins.map(({ documentId, epoch, revision }, i) => ({
      documentId, epoch, revision, active: documentId === active.documentId, path: file(i ? 'seats.csv' : 'brief.txt'), format: i ? 'csv' : 'txt',
    })).reverse() },
  })
  if (process.env.HANDOFF_CAPTURE) await writeFile(join(process.env.HANDOFF_CAPTURE, mode + '.jsonl'), raw.join('\n'))
  expect(run.tools.filter(t => !t.origin).map(t => t.call.name)).toEqual(
    read ? ['file.read', 'file.patch', 'file.write'] : ['file.write', 'file.write'])
  expect(packets).toHaveLength(actions.length + 1)
  const first = JSON.stringify(packets[0].input)
  for (const text of [changed, '南厅,23', note.documentId, count.documentId]) expect(first.split(text), text).toHaveLength(2)
  const material = (packets[0].input as { role: string; content: { text: string }[] }[]).find(item => item.role === 'user')!.content[0].text
  expect(material).toContain(`【${active === note ? '当前打开，' : ''}固定文档1，修订1全文】brief.txt\n${changed}`)
  expect(material).toContain(`【${active === count ? '当前打开，' : ''}固定文档2，修订0全文】seats.csv\n区域,座位数\n南厅,23`)
  expect(material.match(/当前打开/g)).toHaveLength(1)
  expect(first).not.toMatch(/旧说明在磁盘上|旧工作坊/)
  expect(first.includes('根目录仅有')).toBe(mode === 'new')
  expect(raw.at(-1)!.includes('旧工作坊')).toBe(read)
  expect(packets[0].tools?.map(tool => tool.name)).toContain(modelToolWireName('read'))
  for (const [i, packet] of packets.slice(1).entries()) {
    expect(packet.tools).toEqual(packets[i].tools)
    expect(packet.input.slice(0, packets[i].input.length)).toEqual(packets[i].input)
  }
  expect(await readFile(file('brief.txt'), 'utf8')).toBe('旧说明在磁盘上')
  if (!read) expect(await readFile(file('index.html'), 'utf8')).toBe(entry)
  if (mode !== 'new') expect(await readFile(file('archive.html'), 'utf8')).toBe(read ? old.replace('<p>早场</p>', body) : old)
  expect(await readFile(file('sign.js'), 'utf8')).toBe(script)
})

it.each([0, 1])('keeps the original text budget when identifying a live pin (%i extra characters)', async extra => {
  const { workspace, documents, send, packets } = await desktop(() => '已阅。')
  const name = 'note.txt', path = join(workspace.rootPath, name)
  const text = '开场\n'.padEnd(8000 - name.length - 2 + extra, '字') + '尾'
  await writeFile(path, text)
  const { documentId, epoch, revision } = await documents.open(path)
  await send('看一下材料。', {
    documents: [{ documentId, epoch, revision, pinned: true, writable: [] }],
    fileContext: { references: [], openFiles: [{ documentId, path, format: 'txt', active: true }] },
  })
  const first = JSON.stringify(packets[0].input)
  expect(first).toContain('当前打开')
  expect(first.includes('修订0全文')).toBe(!extra)
  expect(first.includes('字尾')).toBe(!extra)
  if (extra) expect(first).toContain('read({from:文件名, range:[3]})')
})

it('sends a pinned live script once when the focused page already contains that version', async () => {
  const { workspace, documents, send, packets, raw } = await desktop(() => '说明完毕。')
  const file = (name: string) => join(workspace.rootPath, name)
  const script = file('status.js'), entry = file('panel.html')
  await writeFile(script, 'document.title = "旧台账"')
  await writeFile(entry, '<!doctype html><title>站点</title><script src="./status.js"></script>')
  const { documentId, epoch, revision } = await documents.open(script)
  const page = await documents.open(entry)
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: 'document.title = "已改台账"' } } })
  await send('解释当前页的标题。', {
    documents: [
      { documentId, epoch, revision: (await documents.internalAPI.read(documentId)).revision, pinned: true, writable: [] },
      { documentId: page.documentId, epoch: page.epoch, revision: page.revision, writable: [{ kind: 'document' }] },
    ],
    fileContext: { references: [], openFiles: [{ documentId: page.documentId, path: entry, active: true, format: 'html' }] },
  })
  if (process.env.HANDOFF_CAPTURE) await writeFile(join(process.env.HANDOFF_CAPTURE, 'linked.jsonl'), raw.join('\n'))
  const first = JSON.stringify(packets[0].input)
  expect(first.split('已改台账')).toHaveLength(2)
  expect(first).not.toContain('旧台账')
  expect(first).toContain('已随当前网页提供全文')
  const messages = packets[0].input as { content: { text: string }[] }[]
  const material = messages.flatMap(item => item.content.map(part => part.text)).join('\n')
  expect(material).toMatch(/"path":"status.js","version":"[^"]+","access":"只读"/)
  expect(material).toMatch(/"path":"panel.html","version":"[^"]+","access":"按工作区权限可改"/)
  expect(material).not.toContain('"currentDocuments"')
  expect(await readFile(script, 'utf8')).toContain('旧台账')
})
