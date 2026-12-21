// @vitest-environment jsdom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { executionAuditWarnings } from '../../src/main/workbench/execution/executionOutcome'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionTimeline } from '../../src/renderer/workbench/ExecutionTimeline'
import type { ModelProvider, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const selection: ModelSelection = { model: 'fixture-model', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture-account', auth: { kind: 'api-key', credentialRef: 'fixture-secret-ref' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'supported' } } }

const tool = 'file.read'
const source = '<h1>原文</h1>'
it.each([
  { input: { path: 'missing.html' }, expected: { kind: 'error', code: 'not-found' }, failed: true },
  { input: { path: 'index.html' }, expected: { kind: 'read', data: { content: source } }, failed: false },
  { input: { path: 'index.html', version: 'old' }, expected: { kind: 'error', code: 'version-conflict' }, failed: true },
])('projects the actual GLX $input read outcome separately from completion of the task', async ({ input, expected, failed }) => {
  vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer))
  const directory = await mkdtemp(path.join(tmpdir(), 'glx-tool-status-'))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  let turn = 0
  const provider: ModelProvider = { async *stream(request) {
    expect(request.tools?.map(t => t.name)).toContain(tool)
    const calls = turn++ === 0 ? [{ id: 'read-call', name: tool, argumentsText: JSON.stringify({ source: 'project', ...input }) }] : []
    yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'fixture-response', actualModel: 'fixture-model',
      nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
      assistant: { role: 'assistant', content: calls.length ? '' : '检查结束。', ...(calls.length ? { tool_calls: calls.map(call => ({ id: call.id, type: 'function' as const,
        function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
  } }
  const events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events })
  try {
    const { documentId } = await host.createGlx(createGlxModel({ title: '示例', files: { 'index.html': Buffer.from(source) } }))
    const started = await engine.start({ conversationId: 'conversation', taskId: 'task', instruction: '检查当前工程网页', selection,
      permission: 'workspace', workspaceRoot: directory, documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    const run = await engine.wait(started.runId)
    expect(run.tools.map(item => item.result)).toMatchObject([expected])
    expect(run.status).toBe('completed')
    expect(host.registry.get(documentId).read()).toMatchObject({ revision: 0, undoDepth: 0 })
    const projection = await events.snapshot('conversation')
    const event = projection.items.find(item => item.type === 'tool' && item.data.toolName === tool)
    expect(event?.data.status).toBe(failed ? 'failed' : 'completed')
    const warnings = executionAuditWarnings(run)
    expect(warnings).toHaveLength(failed ? 1 : 0)
    if (failed) {
      expect(warnings[0]).toMatchObject({ name: tool, status: 'failed', callId: run.tools[0]!.callId })
      expect('text' in event!.data ? event!.data.text : undefined).not.toBe('已收到正式结果')
    }
    render(<ExecutionTimeline projection={projection} />)
    for (const group of screen.getAllByRole('article', { name: '工具组' })) {
      const details = group.querySelector('details')!
      act(() => { details.open = true; fireEvent(details, new Event('toggle')) })
    }
    const card = screen.getByRole('article', { name: '工具执行' })
    expect(card.querySelector('summary span')?.textContent).toContain(failed ? '失败' : '已完成')
    const details = card.querySelector('details')!
    act(() => { details.open = true; fireEvent(details, new Event('toggle')) })
    expect(within(card).getByText(failed ? '执行失败' : '已运行')).toBeInTheDocument()
    expect(within(card).queryByText('文档应用')).toBeNull()
    expect(screen.getByRole('article', { name: '任务结果' })).toHaveTextContent('本轮已结束')
  } finally {
    await engine.shutdown()
    await closeTestDocuments(host)
    await rm(directory, { recursive: true, force: true })
  }
})
