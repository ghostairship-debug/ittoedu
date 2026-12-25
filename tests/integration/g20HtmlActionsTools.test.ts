import { describe, expect, it } from 'vitest'
import { htmlActionToolRegistrations } from '../../src/core/tools/HtmlActionTools'
import { viewCheckInputSchema } from '../../src/core/tools/ViewActionTools'
import { htmlObservationAction } from '../../src/core/tools/ViewObserveTools'
import { viewObserveInputSchema } from '../../src/shared/workbench/viewObservation'

describe('preview tool contract', () => {
  it('keeps only navigation as a separate HTML registration and binds observation intent to the host operation', () => {
    expect(htmlActionToolRegistrations.map(tool => tool.name)).toEqual(['html.navigate'])
    expect(htmlActionToolRegistrations[0]!.inputSchema.parse({ index: 2 })).toEqual({ index: 2 })
    expect(htmlObservationAction(viewObserveInputSchema.parse({ target: 'doc', detail: 'errors' })))
      .toEqual({ name: 'html.errors', input: { openIfNeeded: true } })
    expect(htmlObservationAction(viewObserveInputSchema.parse({ detail: 'errors' })))
      .toEqual({ name: 'html.errors', input: {} })
    expect(htmlObservationAction(viewObserveInputSchema.parse({ path: 'one.html', query: '答案', detail: 'high' })))
      .toMatchObject({ name: 'html.observe', input: { query: '答案', detail: 'full' } })
    expect(htmlObservationAction(viewObserveInputSchema.parse({ cursor: 'next' })).input).not.toHaveProperty('detail')
    expect(viewObserveInputSchema.safeParse({ detail: 'errors', cursor: 'next' }).success).toBe(false)
    expect(viewObserveInputSchema.safeParse({ operationId: 'model-picked' }).success).toBe(false)
  })

  it('accepts single actions and enforces the live handle, source and input boundaries in a sequence', () => {
    const target = { handle: 'observed-handle' }
    const step = { action: 'input', target, value: '答案' }
    expect(viewCheckInputSchema.parse({ steps: [step] })).toEqual({ steps: [step] })
    expect(viewCheckInputSchema.safeParse({ steps: [step, { action: 'click', target: { label: '保存' } }] }).success).toBe(true)
    expect(viewCheckInputSchema.safeParse({ project: 'other', path: 'index.html', steps: [step] }).success).toBe(false)
    expect(viewCheckInputSchema.safeParse({ steps: [step, step] }).success).toBe(false)
    for (const field of [{ operationId: 'model-picked' }, { documentId: 'other' }, { value: 'a'.repeat(8193) }])
      expect(viewCheckInputSchema.safeParse({ steps: [{ ...step, ...field }] }).success).toBe(false)
  })
})
