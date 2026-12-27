// @vitest-environment node
import { expect, it } from 'vitest'
import { ordinaryCheckInput } from '../../src/core/tools/ordinaryInput'
import { executeViewCheck, viewCheckInputSchema } from '../../src/core/tools/ViewActionTools'
import { viewObserveInputSchema } from '../../src/shared/workbench/viewObservation'
import type { ToolResult } from '../../src/shared/workbench/tools'

const target = { label: '画板' }
const steps = [
  { action: 'drag', pointer: 'touch', path: [{ x: 10, y: 20 }, { x: 20, y: 40 }], durationMs: 120, target },
  { action: 'click', target, expect: { label: '记录 2' } },
  { action: 'click', target, expect: { label: '记录 3' } },
]

async function run(options: object, interrupt = false) {
  const captures: number[] = [], calls: unknown[] = []
  function observe(n: number, state: boolean): ToolResult {
    if (!state) captures.push(n)
    return { kind: 'read', data: {
      identity: { documentId: 'draft', epoch: 'one', revision: 2 },
      elements: [{ tag: 'canvas', handle: 'board-' + n, label: target.label, role: '', editable: false },
        { tag: 'span', handle: 'readout-' + n, label: '记录 ' + n, role: '', editable: false }],
      ...(n && { actionReceipt: { dispatch: 'dispatched', application: 'applied', goal: 'unverified', observation: 'complete' } }),
    }, ...(!state && { images: [{ kind: 'image', source: 'observation', resourceId: 'image-' + n, mimeType: 'image/png' }] }) }
  }
  const result = await executeViewCheck(viewCheckInputSchema.parse({ path: 'test.html', steps, ...options }),
    async input => observe(0, viewObserveInputSchema.parse(input).detail === 'state'),
    async (index, _, input) => {
      calls.push(input)
      if (interrupt && index === 1) return { kind: 'error', code: 'unknown', message: '动作结果未知',
        data: { actionReceipt: { dispatch: 'dispatched', application: 'unknown', observation: 'failed' } } }
      return observe(index + 1, input.detail === 'state')
    }, () => null)
  return { result, captures, calls }
}

it('uses only the last picture while checking every intermediate reading, including a touch action', async () => {
  const { result, captures, calls } = await run({ detail: 'final' })
  expect(captures).toEqual([3])
  expect(calls[0]).toMatchObject({ detail: 'state', gesture: { action: 'drag', pointer: 'touch' } })
  expect(result).toMatchObject({ kind: 'read', images: [{ resourceId: 'image-3' }],
    data: { check: { status: 'passed', appliedSteps: [0, 1, 2], matchedSteps: [1, 2], observationStep: 2 } } })
})

it('uses the final image for ordinary clicks and inputs while keeping requested frames and motion', async () => {
  const clicks = { steps: [{ action: 'click' }, { action: 'input' }] }
  expect(ordinaryCheckInput(clicks)).toEqual({ ...clicks, detail: 'final' })
  expect(ordinaryCheckInput({ ...clicks, detail: 'all' })).toEqual(clicks)
  expect(ordinaryCheckInput({ ...clicks, detail: 'state' })).toMatchObject({ detail: 'state' })
  const mixed = await run(ordinaryCheckInput({ steps }) as object)
  expect(mixed.captures).toEqual([1, 3])
  expect(mixed.calls[0]).toMatchObject({ gesture: { action: 'drag', pointer: 'touch' } })
  expect(mixed.result).toMatchObject({ data: { check: { status: 'passed', appliedSteps: [0, 1, 2], matchedSteps: [1, 2] } } })
})

it('preserves full visual checks, state-only checks and explicitly timed end frames', async () => {
  expect((await run({})).captures).toEqual([0, 1, 2, 3])
  expect((await run({ detail: 'state' })).captures).toEqual([])
  const frames = { durationMs: 320, clip: { x: 0, y: 0, width: 100, height: 60 } }
  const end = await run({ detail: 'final', frames })
  expect(end.captures).toEqual([3])
  expect(end.calls.at(-1)).toEqual({ handle: 'board-2', expect: { label: '记录 3' }, frames })
})

it('keeps the interrupted step without replaying input or substituting another picture', async () => {
  const { result, captures, calls } = await run({ detail: 'final' }, true)
  expect(captures).toEqual([])
  expect(calls).toHaveLength(2)
  expect(result).not.toHaveProperty('images')
  expect(result).toMatchObject({ data: { check: { status: 'unverified', appliedSteps: [0],
    steps: [{ index: 0 }, { index: 1, result: { code: 'unknown' } }] } } })
})
