import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import WorkflowStudio from '../../src/renderer/workbench/studio/WorkflowStudio'
import { ExecutionSubmissionStore, type StoredExecutionSubmission } from '../../src/main/workbench/execution/ExecutionSubmissionStore'
import { resolvePinnedStudioPlan } from '../../src/main/workbench/execution/studioExecution'
import { createWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import { parseExecutionCommand } from '../../src/shared/workbench/execution'
import { freezeStudioSubmission, studioInstruction, type StudioPlan } from '../../src/shared/workbench/studioPlan'
import { insertLibraryItem } from '../../src/shared/workbench/workflowComposition'
import type { WorkflowLibraryItem } from '../../src/shared/workbench/workflowLibrary'
import type { WorkflowMaterialLookup } from '../../src/shared/workbench/workflowDiscovery'
import { hostTool, langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'

const desktop = window.desktopAPI
afterEach(() => { cleanup(); localStorage.clear(); window.desktopAPI = desktop })
const item: WorkflowLibraryItem = {
  id: 'poster', revision: 3, aliases: [], enabled: false, favorite: false, updatedAt: 1, inputs: [], outputs: ['n1'],
  plan: { name: '活动宣传', brief: '', nodes: [{
    id: 'n1', label: '制作海报', kind: 'html', needs: [], task: '{{需求}}', targetFile: 'poster.html',
    materials: [{ slot: '排期', kind: 'fields', fields: ['日期'] }, { slot: '插图', kind: 'image' }],
  }] },
}
const lookup: WorkflowMaterialLookup = (_, slot) => slot === '排期'
  ? { id: 'sheet', kind: 'fields', sourceVersion: 'v2', fields: { 日期: '周日', 电话: '私人号码' }, authorizationId: 'r' }
  : { id: 'image', kind: 'image', sourceVersion: 'v1', source: 'poster.png', authorizationId: 'r' }

it('runs an explicitly selected library version without enabling discovery or putting sources on the board', async () => {
  window.desktopAPI = { ...desktop, workflowLibrary: { list: async () => [item], save: vi.fn(), remove: vi.fn() } }
  const onRun = vi.fn<(plan: StudioPlan) => void>()
  const props = { workspaceId: 'pinned', draft: '', route: 'fixture', onClose: vi.fn(), onRun }
  const view = render(<WorkflowStudio {...props}/>)
  fireEvent.click(screen.getByRole('button', { name: '流程库' }))
  fireEvent.click(await screen.findByText('活动宣传'))
  fireEvent.change(screen.getByLabelText('本次要求'), { target: { value: '制作展览海报' } })
  fireEvent.click(screen.getByText('从此新建'))
  fireEvent.click(screen.getByText('制作海报', { selector: '.studio-node-body strong' }))
  expect(screen.getByLabelText('执行方式')).toBeDisabled()
  fireEvent.click(screen.getByText('运行流程'))
  fireEvent.click(screen.getByText('确认运行'))
  const [plan] = onRun.mock.calls[0]!
  const id = plan.nodes[0].id
  expect(plan.nodes[0]).toMatchObject({ origin: { id: item.id, revision: 3, node: 'n1' }, materials: item.plan.nodes[0].materials })
  expect(freezeStudioSubmission(plan, studioInstruction(plan))).toEqual({ pendingStudioPlan: plan })
  const { definition } = resolvePinnedStudioPlan(plan, [item], lookup)
  expect(definition.nodes).toMatchObject([
    { id, task: '制作展览海报', shared: '制作展览海报', inputs: { materials: [{ fields: { 日期: '周日' } }, { id: 'image' }] },
      delegation: { sources: ['poster.png'] } },
    { call: { name: 'file.save', input: { destination: 'poster.html' } } },
  ])
  expect(JSON.stringify(definition)).not.toContain('私人号码')
  const workflow = createWorkflow(definition)
  workflow.nodes[id].status = workflow.nodes[id + ':save'].status = 'succeeded'
  view.rerender(<WorkflowStudio {...props} runningPlan={plan} workflow={workflow}/>)
  expect(screen.getByText('已保存')).toBeVisible()
})

it('keeps the queued canvas paired and refuses changed methods or unavailable materials before dispatch', async () => {
  const plan = insertLibraryItem(null, item, {}, '制作海报')
  const text = studioInstruction(plan)
  const workspace = await mkdtemp(join(tmpdir(), 'studio-pinned-'))
  onTestFinished(() => rm(workspace, { recursive: true, force: true }))
  const { input } = langGraphHostRecord(workspace, [hostTool('n1')])
  const entry: StoredExecutionSubmission = {
    schemaVersion: 1, digest: 'pinned-board', submissionId: input.taskId, workspaceId: 'w', conversationId: input.conversationId,
    mode: 'queue', state: 'queued', createdAt: 1, updatedAt: 1, permission: 'workspace', orchestration: 'workflow',
    text, studioPlan: plan, documents: [], attachments: [], attachmentIds: [],
    model: { provider: 'fixture', model: 'fixture', accountId: 'fixture', billing: 'unknown' },
    start: { ...input, ...parseExecutionCommand(text), originalInstruction: text, ...freezeStudioSubmission(plan, text) },
  }
  const store = new ExecutionSubmissionStore(workspace)
  entry.start.pendingStudioPlan!.nodes[0].origin!.revision++
  await expect(store.create(entry)).rejects.toThrow('不一致')
  entry.start.pendingStudioPlan!.nodes[0].origin!.revision--
  await store.create(entry)
  const frozen = (await new ExecutionSubmissionStore(workspace).read(input.taskId))!.start.pendingStudioPlan!
  expect(frozen).toEqual(plan)
  expect(() => resolvePinnedStudioPlan(frozen, [{ ...item, revision: 4 }], lookup)).toThrow('版本')
  expect(() => resolvePinnedStudioPlan(frozen, [item], () => undefined)).toThrow('缺少「排期」')
})
