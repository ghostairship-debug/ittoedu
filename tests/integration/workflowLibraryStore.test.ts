// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { WorkflowLibraryStore } from '../../src/main/workbench/WorkflowLibraryStore'
import { insertLibraryItem, libraryDraft } from '../../src/shared/workbench/workflowComposition'
import { compileStudioPlan } from '../../src/shared/workbench/studioPlan'
import type { ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import type { WorkflowLibraryDraft, WorkflowLibraryItem } from '../../src/shared/workbench/workflowLibrary'

it('reopens workspace definitions without publishing private drafts or changing frozen versions', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'studio-library-'))
  const service = new ExecutionDesktopService({ directory, documents: new DocumentHostService(path.join(directory, 'documents')),
    settings: new ExecutionSettingsStore({ directory: path.join(directory, 'settings'), encryption: {
      isEncryptionAvailable: () => false, encryptString: () => { throw Error() }, decryptString: () => { throw Error() },
    } }), authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }) })
  onTestFinished(async () => {
    await service.shutdown()
    await rm(directory, { recursive: true, force: true })
  })
  const workspaceId = ((await service.operate({ type: 'workspace', root: null })) as ExecutionWorkspace).workspace.workspaceId
  const invoke = (request: object) => service.operate({ type: 'workflow-library', workspaceId, request })
  const store = new WorkflowLibraryStore(directory)
  expect(await store.hasEnabled(workspaceId)).toBe(false)
  const draft: WorkflowLibraryDraft = {
    plan: { name: '面向家长的简报', brief: '', nodes: [{ id: 'nout', kind: 'docx', label: '简报', task: '只用核查过的资料', needs: [] }] },
    inputs: [{ id: 'nfacts', label: '已核查资料', targets: ['nout'], positions: [0], kind: 'worker' }],
    outputs: ['nout'], aliases: ['沟通稿'], favorite: false, enabled: false,
  }
  const first = await invoke({ action: 'save', draft }) as WorkflowLibraryItem
  expect(await store.list(workspaceId)).toEqual([first])
  expect(await store.enabled(workspaceId)).toEqual([])
  expect(await store.list('other')).toEqual([])
  const enabled = await store.save(workspaceId, { ...draft, favorite: true, enabled: true }, first)
  expect(enabled.revision).toBe(first.revision)
  expect(await service.workflowLibrary.hasEnabled(workspaceId)).toBe(true)
  const [snapshot] = await service.workflowLibrary.enabled(workspaceId)
  expect(snapshot).toEqual(enabled)
  await expect(store.save(workspaceId, draft, first)).rejects.toMatchObject({ code: 'workflow-changed' })
  await expect(store.remove('other', enabled)).rejects.toMatchObject({ code: 'workflow-changed' })
  const edited = await store.save(workspaceId, { ...draft, plan: { ...draft.plan, brief: '学期总结' } }, enabled)
  expect(edited.revision).toBe(first.revision + 1)
  expect(snapshot!.plan.brief).toBe('')
  expect(await invoke({ action: 'list' })).toEqual([edited])
  await invoke({ action: 'remove', previous: { id: edited.id, revision: edited.revision } })
  expect(await store.list(workspaceId)).toEqual([])

  const source = await store.save(workspaceId, { ...draft, inputs: [], replaceBrief: true,
    plan: { name: '读取公开材料', brief: '', nodes: [{ id: 'nout', kind: 'webpage', label: '网址', task: '{{需求}}', needs: [] }] } })
  const blank = { name: '', brief: '', nodes: [{ id: 'n0', kind: 'worker' as const, label: '', task: '', needs: [] }] }
  const use = (url: string) => compileStudioPlan(insertLibraryItem(blank, source, {}, url))
  expect(use('https://fixture.invalid').nodes[0]).toMatchObject({ call: { name: 'web.open', input: { url: 'https://fixture.invalid/' } } })
  expect(() => use('file:///documents')).toThrow(/HTTP/)
})

it('keeps immutable factory recipes, workspace favorites and personal copies in one catalog', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'workflow-factory-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const store = new WorkflowLibraryStore(directory)
  const entries = await store.list('local', true)
  expect(entries.map(row => row.plan.name)).toEqual(['快速创作', '成稿核查一次', '边做边看'])
  expect(entries.map(row => row.plan.nodes[0].author?.observation)).toEqual(['none', 'single', 'multi'])
  for (const item of entries) expect(item).toMatchObject({ builtin: true, summary: expect.any(String),
    input: expect.any(String), output: expect.any(String), whenToUse: expect.any(String), observation: expect.any(String) })
  const first = entries[0]
  const { id, updatedAt, revision, builtin, ...draft } = first
  const starred = await store.save('local', { ...draft, favorite: true }, first)
  expect(starred).toEqual({ ...first, favorite: true })
  const fork = await store.save('local', { ...draft, plan: { ...draft.plan,
    nodes: draft.plan.nodes.map(node => ({ ...node, deliver: false })) } }, first)
  expect(fork.builtin).toBeUndefined()
  expect(fork.id).not.toBe(id)
  expect(fork.forkedFrom).toBe(id)
  expect(fork.outputs).toEqual(first.outputs)
  expect(fork.plan.nodes[0].deliver).toBe(false)
  expect(await new WorkflowLibraryStore(directory).list('local', true)).toEqual([fork, starred, ...entries.slice(1)])
  const board = insertLibraryItem(null, first, {}, '课堂投票')
  board.nodes[0].deliver = false
  const saved = await store.save('local', libraryDraft(board))
  expect(saved).toMatchObject({ forkedFrom: first.id, outputs: first.outputs, plan: { name: '快速创作 · 我的' } })
  expect(await store.list('other', true)).toEqual(entries)
  expect(await store.enabled('local')).toEqual([])
})
