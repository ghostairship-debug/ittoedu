// @vitest-environment node
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { HostDeliveryCoordinator } from '../../src/main/workbench/execution/thin/HostDeliveryCoordinator'
import { WorkflowLibraryStore } from '../../src/main/workbench/WorkflowLibraryStore'
import { libraryPlan } from '../../src/shared/workbench/workflowComposition'
import { compileStudioPlan, freezeStudioSubmission, studioDeliverySelection, studioInstruction, type StudioPlan } from '../../src/shared/workbench/studioPlan'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import { diagramPng } from '../fixtures/r19LessonMaterials'

const goal = '制作课堂投票'
const html = '<!doctype html><button onclick="this.textContent=1">投票</button>'
const write = (to: string, text: string) => ({ name: 'write', input: { to, text, done: true } })
const quick = async (root: string) => (await new WorkflowLibraryStore(root).list('local', true))[0]!
function freeze(plan: StudioPlan) {
  return freezeStudioSubmission(plan, studioInstruction(plan)).workflow!
}

it.each(['supported', 'unsupported'] as const)('delivers direct HTML with no provider tool declaration (%s)', async tools => {
  const f = await creationWorkspace(() => html)
  const picture = await f.materials.receiveBytes({ name: '参考.png', bytes: diagramPng(), source: { kind: 'drop' } })
  const plan: StudioPlan = { name: '直出', brief: goal, nodes: [
    { id: 'npage', kind: 'html', label: '投票', needs: [], singlePass: true, task: goal, targetFile: 'vote.html' },
  ] }
  plan.delivery = studioDeliverySelection(plan)
  const run = await f.send(goal, [], [], [{ attachmentId: picture.id, representationId: picture.representations[0].id,
    delivery: 'inline', role: 'reference' }], [], undefined, freeze(plan), { tools, vision: 'supported' })
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal])).toBe('completed')
  expect(f.requests).toHaveLength(1)
  expect(run.requests).toHaveLength(1)
  expect(run.initialPayload?.delivery.status).toBe('sent')
  expect(f.requests[0].tools).toEqual([])
  expect(JSON.parse(serializeModelPayload(f.requests[0]))).not.toHaveProperty('tools')
  expect(JSON.stringify(f.requests[0].messages)).toContain('data:image/png;base64,')
  expect(await readFile(join(f.workspaceRoot, 'vote.html'), 'utf8')).toContain('投票')
})

it.each(['syntax', 'asset', 'report', 'fixed'])('bounds technical repair and never grants observation (%s)', async kind => {
  const frames = vi.fn()
  const f = await creationWorkspace(n => {
    if (n > 3) throw Error('超过两次重修')
    const bad = kind === 'asset' ? '<img src="missing.png">' : '<script>let x = ;</script>'
    return write('work.html', kind === 'fixed' && n === 3 ? html : '<main>' + n + '</main>' + bad)
  }, undefined, true, undefined, true, frames)
  const plan = libraryPlan(await quick(f.workspaceRoot), goal)
  plan.nodes[0].targetFile = 'work.html'
  if (kind === 'report') plan.nodes[0].author!.reportOnly = true
  const run = await f.send(goal, [], [], [], [], undefined, compileStudioPlan(plan), { vision: 'supported' })
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal])).toBe(kind === 'fixed' ? 'completed' : 'partial')
  expect(f.requests, JSON.stringify(run.remainingGoal)).toHaveLength(kind === 'report' ? 1 : 3)
  expect(run.requests.length).toBe(f.requests.length)
  for (const request of f.requests) expect(request.tools?.map(t => t.name)).not.toContain('observe')
  for (const request of f.requests.slice(1)) expect(JSON.stringify(request.messages)).toContain('按宿主事实修复')
  expect(frames).not.toHaveBeenCalled()
  if (kind === 'fixed') expect(await readFile(join(f.workspaceRoot, 'work.html'), 'utf8')).toBe(html)
})

it.each(['missing-duration', 'write-conflict', 'missing-audio'] as const)('only returns technical delivery errors to the author (%s)', async failureCode => {
  const f = await creationWorkspace(n => write('work.html', html + n))
  const plan = libraryPlan(await quick(f.workspaceRoot), goal)
  plan.nodes[0].targetFile = 'work.html'
  const deliver = vi.spyOn(HostDeliveryCoordinator.prototype, 'deliver').mockResolvedValue({
    status: 'partial', missing: ['source'], targets: [{ kind: 'source', destination: 'work.html',
      status: 'failed', error: failureCode, failureCode }],
  })
  try {
    const run = await f.send(goal, [], [], [], [], undefined, freeze(plan))
    expect(run.status).toBe('partial')
    expect(f.requests).toHaveLength(failureCode === 'missing-duration' ? 3 : 1)
    expect(deliver).toHaveBeenCalledTimes(f.requests.length)
  } finally { deliver.mockRestore() }
})

it('keeps the work history and the user’s latest edits across two frozen author runs', async () => {
  const f = await creationWorkspace(n => n === 1 ? write('work.html', html) : {
    name: 'patch', input: { to: 'work.html', changes: [{ old: '投票', text: '举手' }], done: true },
  })
  const plan = libraryPlan(await quick(f.workspaceRoot), goal)
  plan.nodes[0].targetFile = 'work.html'
  const send = () => f.send(plan.brief, [], [], [], [], undefined, freeze(plan))
  expect((await send()).status).toBe('completed')
  const path = join(f.workspaceRoot, 'work.html')
  const doc = await f.host.open(path)
  const manual = html + '<footer>教师手改</footer>'
  await f.host.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
    operationId: crypto.randomUUID(), baseRevision: doc.revision, mutation: { type: 'command',
      command: { type: 'markdown.replace', source: manual } } })
  plan.brief = '只修改按钮文字'
  plan.nodes[0].author!.action = 'edit'
  const edited = await send()
  expect(edited.status, JSON.stringify(edited.remainingGoal)).toBe('completed')
  expect(f.requests).toHaveLength(2)
  expect(JSON.stringify(f.requests[1].messages)).toContain(goal)
  expect(JSON.stringify(f.requests[1].messages.at(-1))).toContain('教师手改')
  expect(await readFile(path, 'utf8')).toBe(manual.replace('投票', '举手'))
})

it.each(['draft', 'single'] as const)('keeps inline syntax validation for draft-only and single-review compiled authors (%s)', async mode => {
  const frameUrl = 'data:image/png;base64,' + Buffer.from(diagramPng()).toString('base64')
  const frames = vi.fn(async (_snapshot: unknown, times: number[], _signal?: AbortSignal, _timing?: unknown, options?: { views?: string[] }) => ({
    warnings: [],
    frames: (options?.views ?? times).map((_, i) => ({ seconds: i, width: 4, height: 3, url: frameUrl, pixelHash: 'fixture' })),
  }))
  const f = await creationWorkspace(n => n === 1
    ? write('work.html', '<script>let x = ;</script>')
    : n === 2 ? write('work.html', html) : '核查无误', undefined, true, undefined, true, frames)
  const plan = libraryPlan(await quick(f.workspaceRoot), goal)
  plan.nodes[0].targetFile = 'work.html'
  if (mode === 'draft') {
    plan.nodes[0].deliver = false
    plan.delivery = { key: 'a'.repeat(12), nodes: [] }
  } else {
    plan.nodes[0].author!.observation = 'single'
  }
  const run = await f.send(goal, [], [], [], [], undefined, compileStudioPlan(plan), { vision: 'supported' })
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal])).toBe('completed')
  expect(f.requests).toHaveLength(mode === 'draft' ? 2 : 3)
  expect(JSON.stringify(f.requests[1].messages)).toContain('syntaxErrors')
  expect(frames).toHaveBeenCalledTimes(mode === 'draft' ? 0 : 1)
})

it('leaves a discussion on the one-request main session', async () => {
  const f = await creationWorkspace(() => '可以先讨论。')
  const run = await f.send('只讨论快速创作的利弊，不制作网页')
  expect(run.status).toBe('completed')
  expect(run.workflow).toBeUndefined()
  expect(run.requests.map(r => r.role)).toEqual(['main_session'])
  expect(run.tools).toEqual([])
})
