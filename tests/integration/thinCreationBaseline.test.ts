// @vitest-environment node
import { JSDOM } from 'jsdom'
import { join } from 'node:path'
import { workflowSaveNode } from '../../src/shared/workbench/workflow'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import { DOMMatrix, ImageData, Path2D } from '@napi-rs/canvas'
import { PDFDocument } from 'pdf-lib'
import { expect, it, onTestFinished, vi } from 'vitest'
import { extractAttachmentMaterial } from '../../src/renderer/workbench/attachments/materialExtractionWorker'
import { conversationHistoryIndex } from '../../src/main/workbench/execution/ConversationHistoryIndex'
import { captureVideoHtml } from '../../src/main/workbench/video/videoSource'
import { wavDuration } from '../../src/main/workbench/admittedMediaResource'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import { diagramPng, MATERIAL_TEXT, r19LessonMaterials } from '../fixtures/r19LessonMaterials'
import { wavFixture } from '../helpers/glxMediaResources'

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'pdfjs-dist/build/pdf.worker.min.mjs' }))
const to = 'story.html'
const produce = { name: 'produce', input: { action: 'create', mode: 'animation', to, offline: 'offline.html' } }
const read = (from: string) => ({ name: 'read', input: { from, start: 0 } })
const ref = ({ id, representations }: { id: string; representations: { id: string }[] }) =>
  ({ attachmentId: id, representationId: representations[0]!.id, delivery: 'source' as const, role: 'reference' as const })

it('binds only authored URLs to the original image and voice for save, offline and movie capture', async () => {
  const tags = ['<img src="photo.png" class="a">', '<audio data-at="0" src="voice.wav" class="a"></audio>']
  const html = '<!doctype html><main>photo.png</main>' + tags.join('')
  const changes = tags.map(old => ({ old, text: old.replace('class="a"', 'class="b"') }))
  const f = await creationWorkspace(turn => [
    produce, { name: 'write', input: { to, text: html } }, { name: 'patch', input: { to, changes } },
    read(to), { name: 'patch', input: { to, changes: [{ old: changes[0]!.text, text: '<img src="photo.png" class="c">' }], done: true } },
  ][turn - 1] ?? '完成', undefined, true, undefined, true)
  const refs = []
  for (const [name, bytes] of [['photo.png', diagramPng()], ['voice.wav', wavFixture()]] as const) {
    await writeFile(join(f.workspaceRoot, name), 'untouched')
    refs.push(ref(await f.materials.receiveBytes({ name, bytes, source: { kind: 'drop' } })))
  }
  const run = await f.send('使用附件', [], [], refs)
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  const receipt = run.tools.find(t => t.call.name === 'read')!.result
  expect(receipt).toMatchObject({ kind: 'read', data: { text: html.replaceAll('class="a"', 'class="b"') } })
  expect(JSON.stringify(f.requests)).not.toContain(';base64,')
  expect(await readdir(f.workspaceRoot)).toHaveLength(4)
  const draft = await f.host.open(join(f.workspaceRoot, to))
  expect(draft.model.source).toContain('class="c"')
  expect(draft.model.source).toContain('class="b"')
  await f.host.operate({ type: 'close', documentId: draft.documentId })
  const cold = await f.host.open(join(f.workspaceRoot, to))
  expect(cold.model.source).toEqual(draft.model.source)
  const video = await captureVideoHtml(f.host, cold, new AbortController().signal)
  for (const page of [draft.model.source, await readFile(join(f.workspaceRoot, 'offline.html'), 'utf8'), video.html]) {
    expect(page).toContain('<main>photo.png</main>')
    expect(page).toContain('data:image/png;base64,' + Buffer.from(diagramPng()).toString('base64'))
    const wav = /data:audio\/[\w.+-]+;base64,([\w+/=]+)/.exec(page)
    expect(wavDuration(Buffer.from(wav![1]!, 'base64'))).toBe(1)
  }
  for (const file of ['photo.png', 'voice.wav']) expect(await readFile(join(f.workspaceRoot, file), 'utf8')).toBe('untouched')
})

it('reads indexed and historical originals without giving the attachment store or a namesake file authority', async () => {
  const calls: ReturnType<typeof read>[] = []
  const f = await creationWorkspace(turn => turn === 1 ? '收到' : turn === 2 ? produce : turn === 3 ? calls : '结束')
  const add = (name: string, text: string) => f.materials.receiveBytes({ name, bytes: Buffer.from(text), source: { kind: 'file' } })
  const past = await add('past.txt', 'history 92347')
  const first = await f.send('留存', [], [], [ref(past)])
  const { context } = await conversationHistoryIndex({ conversationId: 'chat', messages: [
    { messageId: 'u', role: 'user', runId: first.runId, text: '留存', attachmentIds: [past.id], createdAt: 1 },
  ] } as Parameters<typeof conversationHistoryIndex>[0], async () => first)
  const current = await add('材料.html', '<main>attachment 92347</main>')
  const other = await add('hidden.txt', 'private')
  await writeFile(join(f.workspaceRoot, current.name), '<main>workspace</main>')
  calls.push(...[past.id, current.id, current.name, './材料.html', 'material:' + other.id + ':original-text'].map(read))
  const run = await f.send('读取材料', [], [], [ref(current)], context)
  const results = run.tools.filter(t => t.call.name === 'read').map(t => t.result)
  for (const [i, text] of ['history 92347', 'attachment 92347', 'attachment 92347', 'workspace'].entries())
    expect(JSON.stringify(results[i])).toContain(text)
  expect(results[4]).toMatchObject({ kind: 'error' })
  expect(JSON.stringify(f.requests)).not.toContain('private')
})

it('extracts actual Word and PDF text only when read requests it', async () => {
  vi.stubGlobal('DOMParser', new JSDOM().window.DOMParser)
  vi.stubGlobal('DOMMatrix', DOMMatrix)
  vi.stubGlobal('ImageData', ImageData)
  vi.stubGlobal('Path2D', Path2D)
  onTestFinished(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(Uint8Array.prototype, 'toHex')
    Reflect.deleteProperty(Map.prototype, 'getOrInsertComputed')
  })
  // PDF.js uses Chromium's typed array helpers, absent in this Node runtime.
  Object.defineProperty(Uint8Array.prototype, 'toHex', { configurable: true, value(this: Uint8Array) { return Buffer.from(this).toString('hex') } })
  Object.defineProperty(Map.prototype, 'getOrInsertComputed', { configurable: true, value<K, V>(this: Map<K, V>, key: K, make: (k: K) => V) {
    if (!this.has(key)) this.set(key, make(key))
    return this.get(key)
  } })
  const pdf = await PDFDocument.create()
  pdf.addPage().drawText(MATERIAL_TEXT)
  const word = r19LessonMaterials().find(item => item.format === 'docx')!
  const extract = vi.fn(extractAttachmentMaterial)
  const calls: ReturnType<typeof read>[] = []
  const f = await creationWorkspace(turn => turn === 1 ? produce : turn === 2 ? calls : '结束',
    undefined, true, undefined, false, undefined, { extract })
  const refs = []
  for (const { name, bytes } of [word, { name: 'notes.pdf', bytes: await pdf.save() }]) {
    const material = await f.materials.receiveBytes({ name, bytes, source: { kind: 'file' } })
    refs.push(ref(material))
    calls.push(read(material.id))
  }
  const run = await f.send('取正文', [], [], refs)
  expect(extract).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(f.requests.slice(0, 2))).not.toContain(MATERIAL_TEXT)
  const results = run.tools.filter(t => t.call.name === 'read').map(t => t.result)
  expect(results).toHaveLength(2)
  for (const result of results) expect(JSON.stringify(result)).toContain(MATERIAL_TEXT)
})

it.each([false, true])('keeps untitled edits in one session with the exact grant (selection=%s)', async locked => {
  const source = '<h1>朝霞</h1><button>计算</button>'
  const updated = source.replace('朝霞', '晨光')
  const f = await creationWorkspace((turn, request) => {
    const messages = JSON.stringify(request.messages).replaceAll('\\"', '"')
    const target = messages.match(locked ? /"writableTarget":"([^"]+)"/ : /"target":"([^"]+)"/)?.[1]
    return turn === 1 ? { name: 'text.replace', input: { target, content: locked ? '晨光' : updated } } : '完成'
  })
  const doc = await f.host.internalAPI.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '未命名.html')
  const range = { kind: 'markdown-range' as const, from: 4, to: 6 }
  const run = await f.send('修改标题', [], [{ documentId: doc.documentId, writable: locked ? [range] : [{ kind: 'document' }],
    selection: locked ? [range] : [] }])
  expect(run.tools[0]?.result, JSON.stringify(run.tools[0]?.result)).toMatchObject({ kind: 'document-operation' })
  const live = await f.host.internalAPI.read(doc.documentId)
  expect(run.firstUsableDraftAt).toBeDefined()
  expect(live).toMatchObject({ dirty: true, undoDepth: 1, binding: { kind: 'untitled' }, model: { source: updated } })
  await f.host.internalAPI.dispatch({ documentId: doc.documentId, epoch: live.epoch, actor: 'human',
    operationId: crypto.randomUUID(), baseRevision: live.revision, mutation: { type: 'undo' } })
  expect((await f.host.internalAPI.read(doc.documentId)).model.source).toBe(source)
})

it('records the first syntax-valid commit, excluding a broken draft, and attributes the final reply', async () => {
  const broken = '<!doctype html><script>const n=;</script>'
  const f = await creationWorkspace(turn => turn === 1
    ? { name: 'produce', input: { action: 'create', to, mode: 'html', needReply: true } }
    : turn === 2 ? { name: 'write', input: { to, text: broken, done: true } }
    : turn === 3 ? { name: 'patch', input: { to, changes: [{ old: 'n=;', text: 'n=1;' }], done: true } } : '已修复')
  const run = await f.send('创作')
  expect(run.requests.map(r => r.role)).toEqual(['main_session', 'author', 'author', 'final_reply'])
  const commits = (await f.events.readPage({ conversationId: 'chat' })).events.filter(e => e.type === 'document.commit')
  expect(commits).toHaveLength(2)
  expect(commits[0]!.data.firstUsableDraftAt).toBeUndefined()
  expect(run.firstUsableDraftAt).toBeGreaterThanOrEqual(run.requests[2]!.timing!.completedAt!)
  expect(commits[1]!.data).toMatchObject({ firstUsableDraftAt: run.firstUsableDraftAt, requestId: run.requests[2]!.requestId,
    callId: run.tools.find(t => t.call.name === 'patch')!.callId })
  expect(run.requests[3]!.firstContentWaitMs).toBeDefined()
})

it('keeps explicit workspace paths separate from the attachment in a Studio worker and publication', async () => {
  const tags = ['photo.png', './photo.png', '../photo.png', '/photo.png'].map(url => '<img src="' + url + '">')
  const f = await creationWorkspace(turn => turn === 1 ? [read('notes.txt'), read('private.txt')] : turn === 2
    ? { name: 'write', input: { to, text: '<!doctype html>' + tags.join(''), done: true } } : '完成')
  const photo = await f.materials.receiveBytes({ name: 'photo.png', bytes: diagramPng(), source: { kind: 'drop' } })
  const notes = await f.materials.receiveBytes({ name: 'notes.txt', bytes: Buffer.from('worker 92347'), source: { kind: 'drop' } })
  await writeFile(join(f.workspaceRoot, 'photo.png'), 'workspace')
  const hidden = await f.materials.receiveBytes({ name: 'private.txt', bytes: Buffer.from('not assigned'), source: { kind: 'drop' } })
  const product = { file: to }
  const run = await f.send('根据附件创作', [], [], [ref(photo), ref(notes), ref(hidden)], [], undefined, {
    schemaVersion: 2, name: '创作', nodes: [
      { id: 'art', kind: 'worker', task: '根据附件创作', product, delegation: { outputs: [to], sources: [notes.id, photo.id] } },
      workflowSaveNode('art', '创作', product),
    ],
  })
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(JSON.stringify(run.tools.find(t => t.call.name === 'read')?.result)).toContain('worker 92347')
  expect(run.tools.filter(t => t.call.name === 'read')[1]?.result).toMatchObject({ kind: 'error' })
  expect(JSON.stringify(f.requests)).not.toContain('not assigned')
  expect(await readFile(join(f.workspaceRoot, to), 'utf8')).toBe(
    '<!doctype html><img src="data:image/png;base64,' + Buffer.from(diagramPng()).toString('base64') + '">' + tags.slice(1).join(''))
  expect(await readFile(join(f.workspaceRoot, 'photo.png'), 'utf8')).toBe('workspace')
})

it('tracks a partial patch that introduces media, including the next patch without another read', async () => {
  const source = '<!doctype html><main>slot</main>' + ' '.repeat(33000) + '<footer>keep</footer>'
  const tag = '<img src="photo.png" class="a">'
  const patch = (old: string, text: string, done = false) => ({ name: 'patch', input: { to, changes: [{ old, text }], done } })
  const f = await creationWorkspace(turn => [
    { name: 'produce', input: { action: 'edit', to, mode: 'html' } },
    { name: 'read', input: { from: to, find: 'slot' } },
    patch('slot', tag), patch(tag, tag.replace('class="a"', 'class="b"'), true),
  ][turn - 1] ?? '完成', undefined, true, undefined, true)
  await writeFile(join(f.workspaceRoot, to), source)
  const photo = await f.materials.receiveBytes({ name: 'photo.png', bytes: diagramPng(), source: { kind: 'drop' } })
  const run = await f.send('替换插图', [], [], [ref(photo)])
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  const saved = await readFile(join(f.workspaceRoot, to), 'utf8')
  expect(saved).toContain('data:image/png;base64,')
  expect(saved).toContain('class="b"')
  expect(saved).toContain('<footer>keep</footer>')
})

it.each(['portable', 'module', 'missing', 'edited'])('Studio HTML publication uses the draft and offline writer (%s)', async kind => {
  const text = '<!doctype html><script type="module">import "' + (kind === 'missing' ? 'guoling/absent' : 'guoling/film') + '"</script>'
  const f = await creationWorkspace(() => ({ name: 'write', input: { to, text, done: true } }))
  const file = join(f.workspaceRoot, to)
  if (kind === 'edited') await writeFile(file, '外部手改')
  const product = { file: to, ...(kind !== 'module' && { portableHtml: true as const }) }
  const run = await f.send('交付', [], [], [], [], undefined, { schemaVersion: 2, name: '作品', nodes: [
    { id: 'art', kind: 'worker', task: '创作', product, delegation: { outputs: [to] } },
    workflowSaveNode('art', '交付', product),
  ] })
  if (kind === 'missing' || kind === 'edited') {
    expect(run.status).toBe('partial')
    expect(JSON.stringify(run.remainingGoal)).toContain(kind === 'missing' ? 'guoling/absent' : '已保留原文件')
    expect(f.host.registry.list().some(doc => doc.dirty && doc.model.source === text)).toBe(true)
    if (kind === 'edited') expect(await readFile(file, 'utf8')).toBe('外部手改')
    else expect(await readdir(f.workspaceRoot)).not.toContain(to)
  } else {
    expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
    expect(await readFile(file, 'utf8')).toContain('"guoling/film":"data:text/javascript;base64,')
    expect(run.tools.find(t => t.call.name === 'file.save')?.result).toMatchObject({
      kind: 'read', data: { format: 'html-offline', status: 'written', exportedRevision: 1 },
    })
  }
})
