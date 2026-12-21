// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { boundedModelValue, MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../src/core/tools/modelDeliveryBudget'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { contextReadSchema, readContextMessage } from '../../src/main/workbench/execution/ContextReadTool'
import { projectFinalDeliveryContext } from '../../src/main/workbench/execution/ExecutionContextProjection'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import type { ModelProvider } from '../../src/shared/workbench/modelProvider'

it('continues the delivered file text at its own offset while a live cursor still checks the file version', async () => {
  const root = await mkdtemp(join(tmpdir(), 'read-offset-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }))
  const workspaceRoot = join(root, 'workspace'), path = '读本.html'
  const host = new DocumentHostService(join(root, 'journal'))
  const source = '<body>' + '晨'.repeat(1000) + '"第一行"\r\n' + '雾'.repeat(4500) + '“再见”😀\n\\' + '海'.repeat(3500) + '</body>'
  await mkdir(workspaceRoot)
  await writeFile(join(workspaceRoot, path), source)
  let turn = 0, preview = '', cursor = ''
  const provider: ModelProvider = { async *stream(request) {
    let call: { tool: string; input: object } | undefined
    if (++turn === 1) call = { tool: 'file.read', input: { path, view: 'author' } }
    if (turn === 2) {
      const receipt = JSON.parse(String(request.messages.find(item => item.role === 'tool')!.content))
      preview = receipt.data.text
      cursor = receipt.data.nextCursor
      call = receipt.modelDelivery.omitted.find((item: { path: string[] }) => item.path.join('.') === 'data.text').read
      await writeFile(join(workspaceRoot, path), '<body>已经更换</body>')
    }
    if (turn === 3) call = { tool: 'file.read', input: { path, view: 'author', cursor } }
    const calls = call ? [{ id: 'call-' + turn, type: 'function' as const, function: { name: call.tool, arguments: JSON.stringify(call.input) } }] : []
    yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'response-' + turn, actualModel: 'fixture',
      nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls: calls.map(item => ({ id: item.id, name: item.function.name,
        argumentsText: item.function.arguments })), assistant: { role: 'assistant', content: call ? '' : '存档与当前版本不同。', ...(call && { tool_calls: calls }) } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: new AgentFileService(host),
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }) })
  const started = await engine.start({ conversationId: 'c', taskId: 'read', instruction: '回读作者原文', documents: [], workspaceRoot,
    selection: { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1',
      accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
      capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } } })
  const run = await engine.wait(started.runId)
  expect(run.tools.map(tool => tool.call.name)).toEqual(['file.read', 'file.read', 'file.read'])
  expect(run.tools[1]!.call.input).toMatchObject({ source: 'history' })
  expect(cursor).toBeTruthy()
  const first = run.tools[0]!.result, rest = run.tools[1]!.result
  expect(first).toMatchObject({ kind: 'read', data: { view: 'author', nextCursor: cursor } })
  expect(rest).toMatchObject({ kind: 'read', data: { offset: preview.length, truncated: false, path: ['data', 'text'] } })
  const full = (first as { data: { text: string } }).data.text
  expect(full).toBe(source.slice(0, full.length))
  expect(preview + (rest as { data: { text: string } }).data.text).toBe(full)
  expect(run.tools[2]!.result).toMatchObject({ kind: 'error', message: expect.stringContaining('版本已改变') })

  // A very small window may have room only for the path and the whole-message read.
  const index = run.messages.findIndex(message => message.role === 'tool')
  const message = run.messages[index]!
  const tiny = projectFinalDeliveryContext(run.runId, run.messages, undefined, new Set(), 1024, true)
  const { read } = JSON.parse(String(tiny[index]!.content)).modelDelivery
  expect(read).toEqual({ tool: 'file.read', input: { source: 'history', sourceId: `run:${run.runId}:${index}` } })
  const saved = readContextMessage(message, contextReadSchema.parse(read.input))
  expect(JSON.parse(saved.data.text).data.text).toBe(preview)

  // Force a second cut while retaining a text excerpt, independent of the scratch path length.
  const squeezed = projectFinalDeliveryContext(run.runId, run.messages, Buffer.byteLength(String(message.content)) - 1, new Set(), undefined, true)
  const again = JSON.parse(String(squeezed[index]!.content))
  expect(again.data.text.length).toBeGreaterThan(0)
  expect(again.data.text.length).toBeLessThan(preview.length)
  expect(again.modelDelivery.omitted).toContainEqual(expect.objectContaining({
    path: ['data', 'text'], total: full.length, read: { tool: 'file.read', input: { source: 'history',
      sourceId: (rest as { data: { sourceId: string } }).data.sourceId, offset: again.data.text.length } },
  }))
})

it('uses the advertised source on every page of an escaped string and keeps whole-message offsets intact', () => {
  const key = '栏目/序~号%', text = '中文"引号"😀\n\\'.repeat(2000)
  const message = { role: 'tool' as const, tool_call_id: 'test', content: JSON.stringify({ data: [{ [key]: text }] }) }
  const receipt = JSON.parse(String(projectFinalDeliveryContext('archived', [message], undefined, undefined, undefined, true)[0]!.content))
  const { input } = receipt.modelDelivery.omitted[0].read
  let joined = receipt.data[0][key], next = input
  do {
    const { data } = readContextMessage(message, contextReadSchema.parse({ ...next, maxChars: 997 }))
    expect(data.offset).toBe(joined.length)
    expect(data.total).toBe(text.length)
    joined += data.text
    next = data.truncated && { sourceId: data.sourceId, offset: data.nextOffset }
  } while (next)
  expect(joined).toBe(text)
  const offset = message.content.indexOf('\\n')
  const raw = readContextMessage(message, contextReadSchema.parse({ sourceId: 'run:archived:0', offset, maxChars: 2 }))
  expect(raw.data.text).toBe('\\n')
})

it('reads every captured control across operation pages and keeps oversized fields addressable', () => {
  const path = ['data', 'fullObservation', 'elements'], maxBytes = MODEL_DELIVERY_BYTES - 2048
  const controls = Array.from({ length: 180 }, (_, i) => ({ handle: String(i), tag: 'button',
    text: `第${i}项：` + '甲乙丙丁'.repeat(16), role: 'button', label: '查看', rect: { x: 22, y: i, width: 80, height: 40 } }))
  const joined: unknown[] = []
  let offset = 0
  while (offset < controls.length) {
    const page = boundedModelValue(controls, { path, offset, maxBytes })
    expect(modelJsonBytes(page)).toBeLessThanOrEqual(maxBytes)
    joined.push(...page.value as unknown[])
    expect(joined.length).toBeGreaterThan(offset)
    if (page.complete) break
    expect(page.nextOffset).toBe(joined.length)
    offset = page.nextOffset!
  }
  expect(joined).toEqual(controls)

  const large = [controls[0], { text: '控件'.repeat(maxBytes) }, controls[2]]
  const first = boundedModelValue(large, { path, maxBytes })
  expect(first).toMatchObject({ value: [controls[0]], nextOffset: 1 })
  const second = boundedModelValue(large, { path, offset: first.nextOffset, limit: 2, maxBytes })
  expect(second.omitted).toContainEqual(expect.objectContaining({ path: [...path, 1, 'text'], type: 'string' }))
  expect(second.nextOffset).toBe(2)
  expect(modelJsonBytes(second)).toBeLessThanOrEqual(maxBytes)
})

it('advances the history cursor by the text actually sent alongside the captured image index', () => {
  const images = Array.from({ length: 13 }, (_, index) => ({ index, resourceId: 'preview-' + index + '-' + 'a'.repeat(56),
    width: 1400, height: 800, mimeType: 'image/png', byteLength: 52255 }))
  const elements = Array.from({ length: 180 }, (_, index) => ({ handle: 'button-' + index, label: '图文'.repeat(45) }))
  const message = { role: 'tool' as const, content: JSON.stringify({ data: { fullObservation: { elements } } }) }
  const sourceId = 'run:preview:tool:click#/data/fullObservation/elements'
  let text = ''
  do {
    const input = contextReadSchema.parse({ sourceId, offset: text.length })
    const { data } = readContextMessage(message, input, modelJsonBytes(images))
    const sent = modelToolResult('file.read', { kind: 'read', data: { ...data, images } })
    expect(sent).not.toHaveProperty('modelDelivery')
    text += data.text
    if (!data.truncated) break
    expect(data.nextOffset).toBe(text.length)
  } while (true)
  expect(JSON.parse(text)).toEqual(elements)
})
