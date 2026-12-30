// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../../../src/main/workbench/execution/AgentFileService'
import { OfficeFileService } from '../../../../src/main/workbench/office/OfficeFileService'
import { applyOfficeContent, inspectOfficeContent } from '../../../../src/main/workbench/office/OfficeContentService'
import { ExecutionChangeReviewService } from '../../../../src/main/workbench/review/ExecutionChangeReviewService'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../../src/shared/workbench/execution'

function run(root: string, tool: ExecutionToolRecord): ExecutionRunRecord {
  return { schemaVersion: 1, runId: 'office-run', version: 1, input: { conversationId: 'conversation', taskId: 'task',
    instruction: 'Revise a paragraph', documents: [], workspaceRoot: root,
    selection: { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
      baseURL: 'http://127.0.0.1:1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
      billing: { kind: 'unknown' }, capabilities: { tools: 'supported', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } } }
  }, status: 'completed', createdAt: 1,
    updatedAt: 2, messages: [], initialMessageCount: 0, requests: [], tools: [tool] }
}

it('reviews a real DOCX edit as saved binary content, restores the original paragraphs and refuses to overwrite a later human edit', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T06-office-'))
  try {
    const workspace = path.join(directory, 'workspace'); await fs.mkdir(workspace)
    const host = new DocumentHostService(path.join(directory, 'documents'))
    const registered = await host.files.registerRoot(workspace)
    const office = new OfficeFileService(host)
    const review = new ExecutionChangeReviewService(host, path.join(directory, 'review'))
    const created = await office.create({ operationId: 'create-docx', workspaceId: registered.workspaceId, targetDirectoryId: registered.rootEntryId, name: 'lesson.docx' },
      { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Original teacher paragraph' }, { type: 'paragraph', text: 'Keep unrelated paragraph' }] })
    const edit = async (callId: string, binding: typeof created.binding) => {
      await review.prepareFileMutation({ runId: 'office-run', callId, name: 'office.edit', paths: [created.binding.path] })
      const saved = await office.edit(binding, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: 'Agent revised paragraph' }] })
      const tool: ExecutionToolRecord = { callId, providerCallId: callId, requestId: 'request', call: { name: 'office.edit', input: {} }, state: 'returned',
        result: { kind: 'read', data: { ...saved, path: saved.binding.path, saved: true } } }
      await review.completeFileMutation({ runId: 'office-run', callId, result: tool.result! })
      return run(workspace, tool)
    }
    const first = await edit('edit-first', created.binding)
    expect((await review.inspect(first)).entries[0]).toMatchObject({ source: 'host-file', status: 'applied', availability: 'ready' })
    expect(await review.rollback(first, 'edit-first', { workspaceRoot: workspace, permission: 'workspace' })).toMatchObject({ status: 'reverted', saved: true })
    const restored = inspectOfficeContent(await fs.readFile(created.binding.path), 'docx')
    if (restored.format !== 'docx') throw new Error('Expected DOCX')
    expect(restored.paragraphs.map(paragraph => paragraph.text)).toEqual(['Original teacher paragraph', 'Keep unrelated paragraph'])
    const current = await host.artifacts.bind(created.binding.path)
    const second = await edit('edit-second', current)
    const human = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Later human paragraph' }] })
    await fs.writeFile(created.binding.path, human.bytes)
    expect((await review.inspect(second)).entries[0]).toMatchObject({ availability: 'conflict' })
    expect(await review.rollback(second, 'edit-second', { workspaceRoot: workspace, permission: 'workspace' })).toMatchObject({ status: 'conflict' })
    const untouched = inspectOfficeContent(await fs.readFile(created.binding.path), 'docx')
    if (untouched.format !== 'docx') throw new Error('Expected DOCX')
    expect(untouched.paragraphs[0].text).toBe('Later human paragraph')
  } finally {
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe fixture cleanup')
    await fs.rm(directory, { recursive: true, force: true })
  }
}, 20_000)

it('undoes the saved AI step after closing a shared DOCX draft, retaining the teacher’s unsaved edits and allowing redo', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T06-office-draft-'))
  try {
    const workspace = path.join(directory, 'workspace'); await fs.mkdir(workspace)
    const owner = path.join(directory, 'documents'), reviews = path.join(directory, 'review')
    const host = new DocumentHostService(owner), files = new AgentFileService(host), office = new OfficeFileService(host)
    const review = new ExecutionChangeReviewService(host, reviews), filename = path.join(workspace, 'lesson.docx')
    const context = { runId: 'office-run', workspaceRoot: workspace, permission: 'workspace' as const }
    const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
      blocks: [{ type: 'paragraph', text: 'Title' }, { type: 'paragraph', text: 'Old note' }] })
    await fs.writeFile(filename, original.bytes)
    const draft = await office.bindWorking(filename, true)
    await office.edit(draft, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 1, text: 'Teacher note' }] },
      { actor: 'human' })
    const file = { path: 'lesson.docx' }
    await files.executeOffice(context, 'office.inspect', file, 'inspect')
    await files.executeOffice(context, 'office.edit', { ...file, content: { format: 'docx',
      edits: [{ type: 'paragraph', index: 0, text: 'AI title' }] } }, 'edit')
    const callId = 'save', name = 'office.save', input = { ...file, action: 'original' }
    const { paths } = await files.preflightOffice(context, name, input)
    await review.prepareFileMutation({ runId: context.runId, callId, name, paths, toolInput: input })
    const { data } = await files.executeOffice(context, name, input, callId)
    const tool: ExecutionToolRecord = { callId, providerCallId: callId, requestId: 'request', call: { name, input },
      state: 'returned', result: { kind: 'read', data } }
    await review.completeFileMutation({ runId: context.runId, callId, result: tool.result! })
    const record = run(workspace, tool)
    const paragraphs = async () => {
      const content = inspectOfficeContent(await fs.readFile(filename), 'docx')
      if (content.format !== 'docx') throw new Error('Expected DOCX')
      return content.paragraphs.map(paragraph => paragraph.text)
    }
    expect(await paragraphs()).toEqual(['AI title', 'Teacher note'])
    expect((await review.inspect(record)).entries[0]).toMatchObject({ availability: 'conflict' })
    await office.closeWorking(filename, false)
    const cold = new DocumentHostService(owner), reopened = new ExecutionChangeReviewService(cold, reviews)
    expect((await reopened.inspect(record)).entries[0]).toMatchObject({ availability: 'ready' })
    expect(await reopened.rollback(record, callId, context)).toMatchObject({ status: 'reverted', saved: true })
    expect(await paragraphs()).toEqual(['Title', 'Teacher note'])
    await cold.artifacts.moveHistory(await cold.artifacts.bind(filename), 'redo')
    expect(await paragraphs()).toEqual(['AI title', 'Teacher note'])
  } finally {
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe fixture cleanup')
    await fs.rm(directory, { recursive: true, force: true })
  }
}, 20_000)
