// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { StudioRunUsage } from '../../src/renderer/workbench/StudioRunUsage'

afterEach(cleanup)

const run = {
  runId: 'parent', requests: [],
  tools: [{ origin: 'host', state: 'returned', call: { name: 'file.save' } }],
  workflow: {
    definition: { nodes: [{ id: 'write', kind: 'worker' }] },
    nodes: { write: { runId: 'parent', childRunId: 'child', jobId: 'job' } },
  },
} as unknown as ExecutionRunRecord

it('counts direct child usage once and separates host actions and image tools', async () => {
  const read = vi.fn(async () => ({
    delegatedBy: { runId: 'parent', jobId: 'job' },
    requests: [{ usage: { totalTokens: 110, inputTokens: 100, outputTokens: 10, cachedInputTokens: 50 } },
      { inputTokens: 20, outputTokens: 3 }, { state: 'failed' }],
    tools: [{ state: 'returned', call: { name: 'image.generate' } }, { state: 'returned', call: { name: 'file.read' } },
      { state: 'returned', notInvokedReason: 'workflow', call: { name: 'file.save' } }],
  } as unknown as ExecutionRunRecord))
  render(<StudioRunUsage run={run} api={{ run: read }} />)
  expect(await screen.findByText(/3 次模型请求/)).toHaveTextContent('已报告 133 token（部分） · 模型调用工具 1 次 · 软件操作 1 次 · 生图及改图 1 次')
  expect(read.mock.calls).toEqual([['child']])
})

it('does not present missing worker usage as a zero-model workflow', async () => {
  render(<StudioRunUsage run={run} api={{ run: async () => null }} />)
  expect(await screen.findByText(/模型请求数未知/)).toHaveTextContent('未计入 1 个子任务')
})
