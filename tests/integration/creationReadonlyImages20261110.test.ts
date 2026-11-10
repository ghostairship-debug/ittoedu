// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ReadonlyTaskRunner } from '../../src/main/workbench/delegation/ReadonlyTaskRunner'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jc1kAAAAASUVORK5CYII=', 'base64')
const selected = (): ModelSelection => ({ model: 'fixture-only', connection: { id: 'original', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'http://127.0.0.1:1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'unread-fixture' }, billing: { kind: 'unknown' },
  capabilities: { vision: 'supported', tools: 'supported', stream: 'supported', reasoning: 'supported' } } })
async function fixture(vision: 'supported' | 'unsupported' = 'supported') {
  const copyRoot = await mkdtemp(path.join(tmpdir(), 'creation-readonly-image-'))
  cleanups.push(() => rm(copyRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const requests: ModelRequest[] = [], selection = selected(); selection.connection.capabilities.vision = vision
  const provider: ModelProvider = { async *stream(request) {
    requests.push(request)
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: 'fake-result',
      assistant: { role: 'assistant', content: '{"candidateId":"candidate:exact","verdict":"pass","checked":["visual"],"issues":[]}' },
      toolCalls: [], finishReason: 'stop', nativeResponse: {}, usage: { inputTokens: 4, outputTokens: 5, totalTokens: 9, raw: { fixture: true } } }
  } }
  const runner = new ReadonlyTaskRunner({ provider, parentSelection: () => selection })
  const request = { runId: 'parent', taskId: 'checker', copyRoot, intent: { goal: '只判断candidate:exact的冻结截图。', sources: ['image'] },
    sources: [{ source: 'original-snapshot', name: 'shot.png', mimeType: 'image/png', bytes: new Uint8Array(png), version: 'scope-sha256' }] }
  return { runner, request, requests, selection, copyRoot }
}

it('sends exact frozen image bytes in one tool-free independent request and keeps provider usage with its result', async () => {
  const h = await fixture(), result = await h.runner.run(h.request)
  expect(result).toMatchObject({ status: 'verified', candidateComplete: true, connectionId: 'original', usage: { totalTokens: 9 } })
  expect(h.requests).toHaveLength(1)
  expect(h.requests[0]).toMatchObject({ selection: h.selection, tools: [] })
  expect(h.requests[0]!.messages).toHaveLength(2)
  expect(h.requests[0]!.messages[1]!.content).toEqual(expect.arrayContaining([
    { type: 'image_url', image_url: { url: 'data:image/png;base64,' + png.toString('base64'), detail: 'auto' } },
  ]))
  const report = await readFile(path.join(h.copyRoot, 'report.md'), 'utf8')
  expect(report).toContain('scope-sha256'); expect(report).not.toContain(png.toString('base64'))
})

it('does not silently omit required images or change the frozen model when it explicitly cannot consume them', async () => {
  const h = await fixture('unsupported'), result = await h.runner.run(h.request)
  expect(result).toMatchObject({ status: 'unconfigured', candidateComplete: false, configuredModel: 'fixture-only' })
  expect(result.reason).toContain('不支持图片输入')
  expect(h.requests).toHaveLength(0)
})
