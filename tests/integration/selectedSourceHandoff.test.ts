// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { readPassages } from '../../src/main/workbench/execution/authorRead'
import { selectedSourceMessage, type SourcePreview } from '../../src/main/workbench/execution/sourceContext'
import { prepareWorkflowMaterials, selectedWorkflowItems } from '../../src/main/workbench/execution/workspaceWorkflowMaterials'
import { sourceDocumentVersion } from '../../src/shared/workbench/document'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { libraryDraft } from '../../src/shared/workbench/workflowComposition'
import { hostTool, langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'selected-source-'))
  const host = new DocumentHostService(join(root, 'documents'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const workspaceRoot = join(root, 'project')
  await mkdir(workspaceRoot)
  await host.files.registerRoot(workspaceRoot)
  const record = langGraphHostRecord(workspaceRoot, [hostTool('seed')])
  const run = { record, permission: 'workspace' as const, controller: new AbortController() }
  return { host, run, workspaceRoot, versions: new Map<string, SourcePreview>() }
}

it('delivers the live selected originals once, without directory results or the previous edition', async () => {
  const { host, run, workspaceRoot, versions } = await fixture()
  const current = join(workspaceRoot, '本届', '说明.md')
  for (const name of ['本届', '上届']) {
    await mkdir(join(workspaceRoot, name))
    await writeFile(join(workspaceRoot, name, '说明.md'), name + '旧文')
  }
  const page = join(workspaceRoot, 'index.html')
  await writeFile(page, '<h1>策展手册</h1>')
  const { documentId, epoch, revision } = await host.internalAPI.open(current)
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
    operationId: 'user', mutation: { type: 'command', command: { type: 'markdown.replace', source: '本届未存更正' } } })
  const live = await host.internalAPI.read(documentId)
  const read = vi.spyOn(host.agentFiles, 'readCurrentMaterial')
  const message = await selectedSourceMessage(run, host.agentFiles,
    [current, '本届/./说明.md', 'index.html'], versions)
  expect(read).toHaveBeenCalledTimes(2)
  expect(String(message?.content).match(/本届未存更正/g)).toHaveLength(1)
  expect(message?.content).not.toMatch(/上届|旧文/)
  expect(message?.content).toContain('<h1>策展手册</h1>')
  expect(versions.get(current)).toEqual({ version: sourceDocumentVersion(live), sampled: false })
  expect(versions.get(page)).toEqual({ version: expect.stringMatching(/^sha256:/), sampled: false })
  expect(await readFile(current, 'utf8')).toBe('本届旧文')
})

it('does not install partial edit versions for missing or non-text selections', async () => {
  const { host, run, workspaceRoot, versions } = await fixture()
  await writeFile(join(workspaceRoot, '小稿.txt'), '已给正文')
  await writeFile(join(workspaceRoot, '原件.txt'), '二进制\0内容')
  await expect(selectedSourceMessage(run, host.agentFiles, ['小稿.txt', '原件.txt'], versions)).rejects.toThrow('普通文本')
  await expect(selectedSourceMessage(run, host.agentFiles, ['小稿.txt', '缺失.txt'], versions)).rejects.toThrow()
  expect(versions.size).toBe(0)
})

it('does not inventory the workspace for unselected or ambiguous methods', async () => {
  const { host, workspaceRoot, run } = await fixture()
  const make = (id: string, label: string) => ({
    ...libraryDraft({ name: label, brief: '', nodes: [{ id: 'n', label, kind: 'html', needs: [], task: label,
      materials: [{ slot: '插画', kind: 'image' }] }] }), id, revision: 1, enabled: true, updatedAt: 1,
  })
  const a = make('a', '公开页'), b = make('b', '公开页'), c = make('c', '说明单')
  const library = [a, b, c]
  const selected = selectedWorkflowItems(library, [{ recipe: '公开页', goal: '发布' }])
  const execute = vi.spyOn(host.agentFiles, 'execute')
  await prepareWorkflowMaterials(host.agentFiles, { workspaceId: 'local', workspaceRoot, signal: run.controller.signal,
    permission: run.permission, runId: run.record.runId, items: selected })
  expect(execute).not.toHaveBeenCalled()
  expect(selectedWorkflowItems(library, [{ goal: '只讨论说明单' }])).toEqual([])
  expect(selectedWorkflowItems(library, [{ goal: '打印', recipe: '说明单' }])).toEqual([c])
  expect(selectedWorkflowItems(library, [{ goal: '发布', use: 'b@1' }])).toEqual([b])
  expect(selectedWorkflowItems(library, [], [{ use: 'a@1' }], [{ use: 'c@1' }])).toEqual([c, a])
})

it('only reuses text actually supplied with raw coordinates from the same revision', () => {
  const path = join(tmpdir(), 'index.html')
  const receipt = (id: string, text: string, version: string): ExecutionToolRecord => ({
    call: { name: 'file.read', input: { path } }, callId: id, providerCallId: id, state: 'returned', requestId: id,
    result: { kind: 'read', data: { path, offset: 0, text, version } },
  })
  const receipts = [receipt('old', '旧文', '1'), receipt('new', '新文', '2'), receipt('hidden', '未交接', '2')]
  const messages = receipts.map(t => ({ role: 'tool' as const, tool_call_id: t.providerCallId!,
    content: JSON.stringify(t.callId === 'hidden' ? { data: { index: '摘要' } } : t.result) }))
  expect(readPassages(path, receipts, messages)).toEqual([{ path, offset: 0, text: '新文', version: '2' }])
})
