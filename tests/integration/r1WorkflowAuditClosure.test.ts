// @vitest-environment node
import { join } from 'node:path'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { WorkflowLibraryStore } from '../../src/main/workbench/WorkflowLibraryStore'
import { ConversationStore } from '../../src/main/workbench/conversations/ConversationStore'
import { insertLibraryItem, libraryPlan } from '../../src/shared/workbench/workflowComposition'
import { compileStudioPlan, freezeStudioSubmission, isUnboundAuthorPlan, studioDeliverySelection, studioInstruction, type StudioPlan } from '../../src/shared/workbench/studioPlan'
import { connect, makeBoard, setInputNeed } from '../../src/renderer/workbench/studio/board'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const freeze = (plan: StudioPlan) => {
  const copy = { ...plan, delivery: studioDeliverySelection(plan) }
  return freezeStudioSubmission(copy, studioInstruction(copy)).workflow!
}

it('C1/C2: locked built-in workflow lets main session create, edit preserving human edits, and explicitly create a second file', async () => {
  let step = 0
  const f = await creationWorkspace((_n, req) => {
    step++
    if (step === 1) {
      // Main session locks workflow — produce schema must NOT offer workflow/rounds/reportOnly
      const produceTool = req.tools?.find(t => t.name === 'produce')
      expect(produceTool).toBeTruthy()
      const props = (produceTool!.inputSchema as { properties?: Record<string, unknown> }).properties ?? {}
      expect(props).not.toHaveProperty('workflow')
      return { name: 'produce', input: { action: 'create', mode: 'html', to: 'invite.html' } }
    }
    if (step === 2) return { name: 'write', input: { to: 'invite.html', text: '<!doctype html><h1>春风</h1><p>北门 14:00</p>', done: true } }
    if (step === 3) {
      expect(JSON.stringify(req.messages)).toContain('已有作者上下文：invite.html')
      return { name: 'produce', input: { action: 'edit', mode: 'html', to: 'invite.html' } }
    }
    if (step === 4) return { name: 'patch', input: { to: 'invite.html', changes: [{ old: '春风', text: '春日相约' }], done: true } }
    if (step === 5) return { name: 'produce', input: { action: 'create', mode: 'html', to: 'poster.html' } }
    return { name: 'write', input: { to: 'poster.html', text: '<!doctype html><h1>新海报</h1>', done: true } }
  }, undefined, true, undefined, true)

  const quick = (await new WorkflowLibraryStore(f.workspaceRoot).list('local', true))[0]!
  expect(isUnboundAuthorPlan(quick.plan)).toBe(true)
  const locked1 = insertLibraryItem(null, quick, {}, '做一张邀请函')
  expect(freezeStudioSubmission(locked1, '做一张邀请函').lockedWorkflow).toBeTruthy()

  // Turn 1: create invite.html
  const r1 = await f.send('做一张邀请函', [], [], [], [], undefined, undefined, { vision: 'supported' }, locked1)
  expect(r1.status, JSON.stringify(r1.remainingGoal)).toBe('completed')

  // Human edits invite.html
  const invitePath = join(f.workspaceRoot, 'invite.html')
  const doc = await f.host.open(invitePath)
  const withHuman = doc.model.source + '<footer>手改页脚</footer>'
  await f.host.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
    operationId: crypto.randomUUID(), baseRevision: doc.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: withHuman } } })

  // Turn 2: edit invite.html via same locked workflow
  const r2 = await f.send('只把标题改成春日相约', [invitePath], [], [], [], undefined, undefined, { vision: 'supported' }, locked1)
  expect(r2.status, JSON.stringify(r2.remainingGoal)).toBe('completed')
  expect(await readFile(invitePath, 'utf8')).toBe('<!doctype html><h1>春日相约</h1><p>北门 14:00</p><footer>手改页脚</footer>')

  // Turn 3: explicitly create a new poster without touching invite.html
  const r3 = await f.send('另做一份海报', [invitePath], [], [], [], undefined, undefined, { vision: 'supported' }, locked1)
  expect(r3.status, JSON.stringify(r3.remainingGoal)).toBe('completed')
  expect((await readdir(f.workspaceRoot)).sort()).toEqual(['invite.html', 'poster.html'])
  expect(await readFile(invitePath, 'utf8')).toContain('春日相约')
})

it('C1 lightweight session default workflow persists and clears cleanly in ConversationStore', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'conv-default-wf-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const store = new ConversationStore({ directory: dir })
  const ws = await store.registerWorkspace({ workspaceId: 'local', rootPath: dir, managed: true, authorization: 'managed' })
  const conv = await store.createConversation({ workspaceId: ws.workspaceId, title: '默认测试' })
  const updated = await store.setDefaultWorkflow({ workspaceId: ws.workspaceId, conversationId: conv.conversationId,
    defaultWorkflow: { id: 'builtin:single', revision: 1, name: '成稿核查一次' } })
  expect(updated.defaultWorkflow).toEqual({ id: 'builtin:single', revision: 1, name: '成稿核查一次' })
  const reloaded = await new ConversationStore({ directory: dir }).readConversation({ workspaceId: ws.workspaceId, conversationId: conv.conversationId })
  expect(reloaded?.defaultWorkflow).toEqual({ id: 'builtin:single', revision: 1, name: '成稿核查一次' })
  const cleared = await store.setDefaultWorkflow({ workspaceId: ws.workspaceId, conversationId: conv.conversationId, defaultWorkflow: null })
  expect(cleared.defaultWorkflow).toBeUndefined()
})

it('C3: edits an explicitly granted untitled non-empty draft via frozen fast workflow without writing to workspace', async () => {
  let to = ''
  const source = '<h1>朝霞</h1><button>计算</button>'
  const f = await creationWorkspace(n => n === 1
    ? { name: 'patch', input: { to, changes: [{ old: '朝霞', text: '晨光' }], done: true } }
    : '完成', undefined, true, undefined, true)
  const doc = await f.host.internalAPI.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '未命名.html')
  const quick = (await new WorkflowLibraryStore(f.workspaceRoot).list('local', true))[0]!
  const plan = libraryPlan(quick, '只把朝霞改成晨光')
  const workflow = freezeStudioSubmission(plan, studioInstruction(plan)).workflow!
  const authorNode = workflow.nodes.find(n => n.kind === 'host' && n.hostKind === 'author')!
  to = authorNode.payload.to
  const run = await f.send('只把朝霞改成晨光', [], [{ documentId: doc.documentId, writable: [{ kind: 'document' }], selection: [] }],
    [], [], undefined, workflow, { vision: 'supported' })
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal])).toBe('completed')
  expect(await readdir(f.workspaceRoot)).toEqual([])
  expect((await f.host.internalAPI.read(doc.documentId)).model.source).toBe('<h1>晨光</h1><button>计算</button>')
})

it('C3: frozen edit workflow modifying only linked style.css saves style.css cleanly to disk', async () => {
  let i = 0
  const f = await creationWorkspace(() => {
    if (++i === 1) return { name: 'read', input: { from: 'style.css', start: 0 } }
    if (i === 2) return { name: 'patch', input: { to: 'style.css', changes: [{ old: 'tomato', text: 'gold' }], done: true } }
    return '完成'
  }, undefined, true, undefined, true)
  await writeFile(join(f.workspaceRoot, 'draft.html'), '<link rel="stylesheet" href="style.css"><h1>标题</h1>')
  await writeFile(join(f.workspaceRoot, 'style.css'), 'h1{color:tomato}')
  const wf = freeze({ name: '续改', brief: '只改样式', nodes: [
    { id: 'na', kind: 'html', label: '样式', needs: [], task: '只改样式',
      author: { action: 'edit', mode: 'html', observation: 'none', memory: 'work' }, targetFile: 'draft.html' },
  ] })
  const run = await f.send('只把 style.css 改成 gold', [], [], [], [], undefined, wf, { vision: 'supported' })
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(await readFile(join(f.workspaceRoot, 'style.css'), 'utf8')).toBe('h1{color:gold}')
})

it('C4: continuous author passes committed draft text to downstream zero-tool worker without saving to disk, and deduplicates reverse direct handoff', async () => {
  const testPage = '<!doctype html><meta charset=utf-8><main>候选原文77125</main>'
  const f = await creationWorkspace(n => n === 1
    ? { name: 'write', input: { to: 'draft.html', text: testPage, done: true } }
    : '已读到 77125', undefined, true, undefined, true)
  const wf = freeze({ name: '创作再读', brief: '读上一份草稿', nodes: [
    { id: 'na', kind: 'html', label: '初稿', needs: [], task: '生成邀请函', deliver: false,
      author: { action: 'create', mode: 'html', observation: 'none', memory: 'work' }, targetFile: 'draft.html' },
    { id: 'nb', kind: 'worker', label: '核对标题', needs: ['na'], task: '读上游正文，输出标题。', singlePass: true },
  ] })
  const run = await f.send('读上一份草稿', [], [], [], [], undefined, wf, { tools: 'supported', vision: 'supported' })
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(await readdir(f.workspaceRoot)).toEqual([])
  expect(f.requests).toHaveLength(2)
  expect(f.requests[1].tools).toEqual([])
  expect(JSON.stringify(f.requests[1].messages)).toContain('候选原文77125')
})

it('C5: reconnecting a wire on a board with inputNeeds restores data flow so image stays image.edit', () => {
  const plan: StudioPlan = { name: '改图', brief: '测试', nodes: [
    { id: 'n1', kind: 'image', label: '原图', needs: [], task: '画猫' },
    { id: 'n2', kind: 'image', label: '改图', needs: ['n1'], inputNeeds: ['n1'], task: '加帽子' },
  ] }
  let b = makeBoard(plan)
  b = connect(b, 'n1', 'n2') // disconnect
  expect(b.plan.nodes[1].needs).toEqual([])
  b = connect(b, 'n1', 'n2') // reconnect
  expect(b.plan.nodes[1].needs).toEqual(['n1'])
  expect(b.plan.nodes[1].inputNeeds).toEqual(['n1'])
  const compiled = compileStudioPlan(b.plan)
  const n2 = compiled.nodes.find(n => n.id === 'n2')!
  expect(n2.kind === 'tool' && n2.call.name).toBe('image.edit')
  // Intentional wait-only via setInputNeed
  const waitOnly = setInputNeed(b, 'n1', 'n2', false)
  expect(waitOnly.plan.nodes[1].inputNeeds).toEqual([])
  const compiledWait = compileStudioPlan(waitOnly.plan)
  expect(compiledWait.nodes.find(n => n.id === 'n2')!.kind === 'tool' && (compiledWait.nodes.find(n => n.id === 'n2') as { call: { name: string } }).call.name).toBe('image.generate')
})

it('C6: singlePass direct node with video attachment sends zero tools and no read_reference_media guide', async () => {
  const clipPath = 'D:/Guoling-Acceptance/workflow-v4-wind-0102/review-render/single.mp4'
  let videoBytes: Uint8Array | undefined
  try { videoBytes = await readFile(clipPath) } catch { /* optional fixture clip */ }
  if (!videoBytes) return
  const f = await creationWorkspace(() => '<!doctype html><main>直出</main>', undefined, true, undefined, true)
  const clip = await f.materials.receiveBytes({ name: 'sample.mp4', bytes: videoBytes, source: { kind: 'drop' } })
  const wf = freeze({ name: '零工具', brief: '做网页', nodes: [
    { id: 'na', kind: 'html', label: '新作', needs: [], task: '照参考做网页', singlePass: true, targetFile: 'new.html' },
  ] })
  const run = await f.send('做网页', [], [], [{ attachmentId: clip.id, representationId: 'original-file', delivery: 'inline', role: 'reference' }],
    [], undefined, wf, { tools: 'supported', vision: 'supported' })
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  expect(f.requests).toHaveLength(1)
  expect(f.requests[0].tools).toEqual([])
  expect(JSON.stringify(f.requests[0].messages)).not.toContain('read_reference_media')
})

it('C7: omitted workflow and explicit create produce identical bounded technical repair rounds', async () => {
  const counts: number[] = []
  for (const quick of [false, true]) {
    const f = await creationWorkspace(n => {
      if (n === 1) return { name: 'produce', input: { mode: 'html', action: 'create', to: 'draft.html', ...(quick && { workflow: 'create' }) } }
      if (n > 6) return '已尽力'
      return { name: 'write', input: { to: 'draft.html', text: '<h1>第' + n + '版</h1><img src="lost.png">', done: true } }
    }, undefined, true, undefined, true)
    const run = await f.send('做网页', [], [], [], [], undefined, undefined, { tools: 'supported', vision: 'supported' })
    expect(run.status).toBe('partial')
    counts.push(f.requests.length)
  }
  expect(counts[0]).toBe(counts[1])
  expect(counts[0]).toBe(4) // 1 main_session + 1 initial write + 2 technical repairs
})

it('C8: non-visual single review reports partial honestly, and observation failure still saves authorized edit', async () => {
  // 1) Non-visual model
  const f1 = await creationWorkspace(() => ({ name: 'write', input: { to: 'draft.html', text: '<!doctype html><main>OK</main>', done: true } }),
    undefined, true, undefined, true)
  const w1 = freeze({ name: '单轮', brief: '核查', nodes: [
    { id: 'na', kind: 'html', label: '初稿', needs: [], task: '写并核查',
      author: { action: 'create', mode: 'html', observation: 'single', memory: 'work' }, targetFile: 'draft.html' },
  ] })
  const r1 = await f1.send('写并核查', [], [], [], [], undefined, w1, { tools: 'supported', vision: 'unsupported' })
  expect(r1.status).toBe('partial')
  expect(r1.remainingGoal?.join('\n')).toContain('不支持视觉输入')
  expect(await readFile(join(f1.workspaceRoot, 'draft.html'), 'utf8')).toContain('OK')

  // 2) Observation capture failure during explicit edit still saves the conflict-free edit
  const f2 = await creationWorkspace(() => ({ name: 'patch', input: { to: 'draft.html', changes: [{ old: '旧', text: '新' }], done: true } }),
    undefined, true, undefined, true, async () => { throw new Error('取帧服务异常') })
  await writeFile(join(f2.workspaceRoot, 'draft.html'), '<!doctype html><main>旧</main>')
  const w2 = freeze({ name: '单轮修', brief: '核查', nodes: [
    { id: 'na', kind: 'html', label: '修稿', needs: [], task: '改并核查',
      author: { action: 'edit', mode: 'html', observation: 'single', memory: 'work' }, targetFile: 'draft.html' },
  ] })
  const r2 = await f2.send('改并核查', [], [], [], [], undefined, w2, { tools: 'supported', vision: 'supported' })
  expect(r2.status).toBe('partial')
  expect(r2.remainingGoal?.join('\n')).toContain('成稿视觉核查未完成')
  expect(await readFile(join(f2.workspaceRoot, 'draft.html'), 'utf8')).toBe('<!doctype html><main>新</main>')
})
