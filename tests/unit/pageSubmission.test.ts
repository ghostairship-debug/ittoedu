// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { runPageSubmission } from '../../src/main/workbench/execution/pageSubmission'

it.each([
  ['artwork', ['artwork']],
  ['write', ['artwork', 'write']],
  ['neither', ['artwork', 'write', 'desktop', 'mobile', 'check']],
] as const)('runs once in order and stops only on a failed prerequisite (%s)', async (failure, expected) => {
  const calls: string[] = []
  const step = async (name: string) => { calls.push(name); return name !== failure }
  await runPageSubmission({ preview: 'both',
    artwork: () => step('artwork'), write: () => step('write'),
    observe: async size => { calls.push(size); return false },
    check: () => step('check'),
  }, new AbortController().signal)
  expect(calls).toEqual(expected)
})

it('can start at preview after repair and cancel before the next action', async () => {
  const controller = new AbortController()
  const observe = vi.fn(async (_size: string) => { controller.abort(); return true })
  const check = vi.fn(async () => true)
  await runPageSubmission({ observe: size => observe(size), check, preview: 'both' }, controller.signal)
  expect(observe.mock.calls).toEqual([['desktop']])
  expect(check).not.toHaveBeenCalled()
})

it('does not retry or hide a write with an unknown outcome', async () => {
  const write = vi.fn(async () => { throw new Error('unknown outcome') })
  const observe = vi.fn(async () => true)
  await expect(runPageSubmission({ write, observe }, new AbortController().signal)).rejects.toThrow('unknown outcome')
  expect(write).toHaveBeenCalledOnce()
  expect(observe).not.toHaveBeenCalled()
})
