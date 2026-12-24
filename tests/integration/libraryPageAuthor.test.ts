// @vitest-environment node
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { createNativeTaskRequirementsSource } from '../../src/main/workbench/delegation/nativeTaskRequirements'
import { studioMaterialViews } from '../../src/shared/workbench/studioPlan'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { hostTool, langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4z8AARwjWfwYGAG+qB/l/O6VpAAAAAElFTkSuQmCC'
const source = 'private-directory/ink.png'
const html = '<img src="cw-result:image1"><button>报名</button>'
const steps = [{ action: 'click', target: { label: '报名', within: '周六' } }]

async function run(reply: string, opts: { version?: string; large?: boolean; truncated?: boolean } = {}) {
  const copyRoot = resolve('fixture')
  const parent = langGraphHostRecord(copyRoot, [hostTool('seed')], 'parent')
  const materials = studioMaterialViews([
    { slot: '图', source, id: 'private-id', sourceVersion: 'png-v1' },
    { slot: '复用', source, id: 'private-id', sourceVersion: 'png-v1' },
    { slot: '日期表', workbook: 'private.xlsx', id: 'table', sourceVersion: 'v1', keyColumn: '场次',
      records: [{ 场次: '周六', 日期: opts.large ? 'X'.repeat(20000) : '2027-01-16' }] },
  ], true)
  const requirements = createNativeTaskRequirementsSource(parent, {
    current: { id: 'n', task: '创作互动页', textProduct: 'signup.html', singlePass: true,
      inputs: { dependencies: {}, provided: { materials } } }, context: { mode: 'isolated' },
  })
  const image = { source, name: 'ink.png', mimeType: 'application/octet-stream', version: opts.version ?? 'png-v1', bytes: Buffer.from(png, 'base64') }
  let sent: string | undefined, child: ExecutionRunRecord | undefined
  const engine: NativeExecutionEnginePort = {
    read: async id => id === 'parent' ? parent : child ?? null,
    start: async (input, _, _prepared, options) => {
      sent = options?.singlePass
      child = { ...parent, input, workflow: undefined, runId: 'child', delegatedBy: options?.delegatedBy,
        status: 'completed', messages: [{ role: 'assistant', content: reply }],
        requests: [{ requestId: 'one', state: 'completed', finishReason: opts.truncated ? 'length' : 'stop', assistantMessageIndex: 0 }] }
      return child
    },
    wait: async () => child!, subscribe: () => () => {}, stop: async () => null,
    message: async () => parent, resume: async () => { throw new Error('unexpected resume') },
  }
  const runner = new NativeTaskRunner({ engine: () => engine })
  const request = { runId: parent.runId, taskId: 'task', jobId: 'job', copyRoot }
  const result = await runner.run({ ...request, permission: 'workspace', sources: [image, requirements], requirements,
    intent: { goal: '创作互动页', delivery: 'text', sources: [source] } })
  return { result, sent, recover: () => runner.settleExisting({ ...request, childRunId: 'child', delivery: 'text' }) }
}

it('sends slot values and dimensions once, packs the frozen image and keeps actions outside the HTML', async () => {
  const { result, sent, recover } = await run(JSON.stringify({ content: html, steps }))
  expect(sent).toContain('2027-01-16')
  expect(sent).toContain('"ref":"cw-result:image1","width":4,"height":2')
  expect(sent).not.toMatch(/private|png-v1|base64|iVBOR/)
  expect(result).toMatchObject({ status: 'verified', candidateComplete: true, pageSteps: steps,
    textDelivery: { text: html.replace('cw-result:image1', 'ink.png'), complete: true } })
  expect(await recover()).toMatchObject({ status: 'unknown', candidateComplete: false })
})

it('accepts pure SVG-in-HTML and ignores a malformed optional steps value', async () => {
  const content = '<svg><image href="cw-result:image1"/></svg>'
  for (const reply of [content, JSON.stringify({ content, steps: 'bad' })]) {
    const { result } = await run(reply)
    expect(result.textDelivery?.text).toContain('href="ink.png"')
    expect(result.pageSteps).toBeUndefined()
  }
})

it('rejects a replaced input before sending, and never seals an unused or unknown image', async () => {
  const changed = await run(html, { version: 'png-v2' })
  expect(changed.sent).toBeUndefined()
  expect(changed.result.reason).toContain('版本')
  for (const reply of ['<p>cw-result:image1</p>', '<img src="cw-result:image2">']) {
    const { result } = await run(reply)
    expect(result.status).toBe('failed')
    expect(result.textDelivery).toBeUndefined()
  }
})

it('uses the complete frozen projection even when the tool brief was shortened, and rejects a truncated reply', async () => {
  const large = await run(html, { large: true })
  expect(large.sent).toContain('X'.repeat(20000))
  expect(large.sent).not.toMatch(/private|png-v1|base64|iVBOR/)
  expect((await run(html, { truncated: true })).result.textDelivery).toBeUndefined()
})
