// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { continuedWorkingNote, initialWorkingNote, prepareTaskNote, taskNoteInputSchema } from '../../src/core/tools/TaskNoteTools'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import type { ExecutionRunRecord, ExperienceFlowDecision } from '../../src/shared/workbench/execution'

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))) })

function run(): ExecutionRunRecord {
  return { schemaVersion: 1, runId: 'experience-flow-run', version: 3, status: 'running', createdAt: 1, updatedAt: 1,
    input: { conversationId: 'flow-conversation', taskId: 'flow-task', instruction: '制作两份可使用的作品，保留各自体验。',
      selection: { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
        baseURL: 'https://fixture.invalid', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
        billing: { kind: 'unknown' }, capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unknown' } } },
      documents: [], permission: 'workspace', workspaceRoot: path.resolve(os.tmpdir(), 'experience-flow-fixture') },
    messages: [], initialMessageCount: 0, requests: [], tools: [
      { callId: 'observed', providerCallId: 'provider-observed', requestId: 'request-1', state: 'returned',
        call: { name: 'view.observe', input: {} }, result: { kind: 'read', data: { observed: true } } },
    ] }
}

it.each<ExperienceFlowDecision['mode']>(['designed', 'existing', 'open'])('accepts %s as an advisory choice without adding required work', mode => {
  const record = run(), before = structuredClone(record)
  const prepared = prepareTaskNote(record, { experienceFlow: { mode, summary: '由内容动作推进，或保留开放探索。' } }, record.version,
    { experienceFlowDocumentId: 'host-work-a' })
  expect(prepared.note.experienceFlows).toEqual([{ documentId: 'host-work-a', mode, summary: '由内容动作推进，或保留开放探索。' }])
  expect(prepared.note.remaining).toEqual([])
  expect(prepared.result).toMatchObject({ kind: 'read', data: { authority: 'advisory-run-note' } })
  expect(record).toEqual(before)
})

it('keeps document identity host owned and accepts one choice per call', () => {
  const record = run(), experienceFlow = { mode: 'open', summary: '自由游玩，无需线性下一步；选择关闭宿主兜底。' }
  expect(taskNoteInputSchema.safeParse({ experienceFlow }).success).toBe(true)
  expect(taskNoteInputSchema.safeParse({ experienceFlow: { ...experienceFlow, documentId: 'model-supplied-id' } }).success).toBe(false)
  expect(taskNoteInputSchema.safeParse({ experienceFlows: [experienceFlow] }).success).toBe(false)
  expect(taskNoteInputSchema.safeParse({ experienceFlow: { ...experienceFlow, status: 'done' } }).success).toBe(false)
  expect(() => prepareTaskNote(record, { experienceFlow }, record.version)).toThrow(/宿主确认当前工程/)
  const prepared = prepareTaskNote(record, { experienceFlow: { ...experienceFlow, target: 'issued-work-handle' } }, record.version,
    { experienceFlowDocumentId: 'host-work-a' })
  expect(prepared.note.experienceFlows?.[0]).not.toHaveProperty('target')
  expect(prepared.note.experienceFlows?.[0]?.documentId).toBe('host-work-a')
  expect(prepared.note.remaining).toEqual([])
})

it('upserts only the selected work and retains choices when remaining is explicitly emptied', () => {
  const record = run()
  record.workingNote = prepareTaskNote(record, { experienceFlow: { mode: 'designed', summary: '完成实验触发下一场景。' },
    remaining: ['完成当前内容'] }, record.version, { experienceFlowDocumentId: 'work-a' }).note
  record.workingNote = prepareTaskNote(record, { experienceFlow: { mode: 'existing', summary: '沿用模板已有目录和返回路径。' } },
    record.version, { experienceFlowDocumentId: 'work-b' }).note
  record.workingNote = prepareTaskNote(record, { experienceFlow: { mode: 'open', summary: '自由探索，只保留必要玩法操作。' }, remaining: [] },
    record.version, { experienceFlowDocumentId: 'work-a' }).note
  expect(record.workingNote).toMatchObject({ remaining: [], experienceFlows: [
    { documentId: 'work-a', mode: 'open', summary: '自由探索，只保留必要玩法操作。' },
    { documentId: 'work-b', mode: 'existing', summary: '沿用模板已有目录和返回路径。' },
  ] })
  const later = prepareTaskNote(record, { remaining: [], followUps: ['可选色彩精修'] }, record.version).note
  expect(later.experienceFlows).toEqual(record.workingNote.experienceFlows)
  record.workingNote = later
  expect(continuedWorkingNote(record, record.input)).toMatchObject({ experienceFlows: later.experienceFlows,
    remaining: [], followUps: ['可选色彩精修'] })
})

it('normalizes known parent citations and keeps invalid references advisory for both note sections', () => {
  const record = run()
  const prepared = prepareTaskNote(record, {
    decisions: [{ text: '保留已有内容', sourceRefs: ['missing-decision'] }],
    experienceFlow: { mode: 'existing', summary: '已检查的模板路径可直接沿用。',
      sourceRefs: ['task:instruction', 'provider-observed', 'tool:observed', 'missing-flow'] },
  }, record.version, { experienceFlowDocumentId: 'work-a' })
  expect(prepared.note.experienceFlows?.[0]?.sourceRefs).toEqual(['task:instruction', 'tool:observed'])
  expect(prepared.note.decisions).toEqual([{ text: '保留已有内容', sourceRefs: [] }])
  expect(prepared.result).toMatchObject({ kind: 'read', data: { diagnostics: [
    expect.stringContaining('missing-decision'), expect.stringContaining('missing-flow'),
  ] } })
})

it('leaves old notes unchanged and persists scoped choices through the existing run checkpoint', async () => {
  const record = run()
  record.workingNote = initialWorkingNote(record.input)
  expect(prepareTaskNote(record, { remaining: [] }, record.version).note).not.toHaveProperty('experienceFlows')
  expect(continuedWorkingNote(record, record.input)).not.toHaveProperty('experienceFlows')
  const directory = await mkdtemp(path.join(os.tmpdir(), 'experience-flow-note-'))
  directories.push(directory)
  const store = new ExecutionRunStore(directory)
  await store.save(record)
  record.workingNote = prepareTaskNote(record, { experienceFlow: { mode: 'open', summary: '单场景开放游戏。' } }, record.version,
    { experienceFlowDocumentId: 'work-a' }).note
  record.version++
  await store.save(record)
  const restored = await new ExecutionRunStore(directory).read(record.runId)
  expect(restored?.workingNote).toEqual(record.workingNote)
  expect(restored?.workingNote?.remaining).toEqual([])
})
