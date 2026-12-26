import { describe, expect, it } from 'vitest'
import Ajv2020 from 'ajv/dist/2020.js'
import { htmlActionToolRegistrations } from '../../src/core/tools/HtmlActionTools'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { htmlActionToolSchemas, viewCheckInputSchema } from '../../src/core/tools/ViewActionTools'
import { htmlObservationAction } from '../../src/core/tools/ViewObserveTools'
import { viewObserveInputSchema } from '../../src/shared/workbench/viewObservation'

describe('preview tool contract', () => {
  it('offers the same point and handle inspections accepted by the HTML preview', () => {
    const offered = new Ajv2020({ strict: false }).compile(ordinaryTools.find(tool => tool.name === 'view.observe')!.inputSchema)
    const point = { x: 0, y: 82.5 }, control = { handle: 'button' }
    for (const inspect of [point, control]) {
      const request = { path: 'page.html', detail: 'state', inspect }
      expect(offered(request)).toBe(true)
      const action = htmlObservationAction(viewObserveInputSchema.parse(request))
      expect(action.name).toBe('html.observe')
      expect(htmlActionToolSchemas['html.observe'].parse(action.input)).toMatchObject({ detail: 'state', inspect })
    }
    for (const inspect of [{ ...point, ...control }, { x: 0 }, { ...point, y: -1 }, { handle: '' }]) {
      expect(offered({ inspect })).toBe(false)
      expect(viewObserveInputSchema.safeParse({ inspect }).success).toBe(false)
    }
    for (const input of [{ detail: 'errors' }, { cursor: 'next' }])
      expect(viewObserveInputSchema.safeParse({ ...input, inspect: point }).success).toBe(false)
  })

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
