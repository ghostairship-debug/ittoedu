// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { boundedModelValue, modelJsonBytes, modelJsonFits, modelTextEnd } from '../../src/core/tools/modelDeliveryBudget'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import { glxProjectGateway } from '../helpers/glxProjectGateway'

describe('bounded tool delivery prepares only what can be delivered', () => {
  it('matches JSON UTF-8 byte boundaries including escaping, lone surrogates and toJSON', () => {
    const values: unknown[] = [undefined, null, true, false, 0, -0, 1e21, Infinity, '😀\n\\"\u0001\ud800中',
      [undefined, null, 'é😀'], { one: undefined, two: '\t中', three: ['😀'] },
      new Date('2026-10-22T00:00:00Z'), { value: { toJSON: () => undefined } }, { toJSON: () => undefined }]
    for (const value of values) {
      const size = modelJsonBytes(value)
      expect(modelJsonFits(value, size)).toBe(true)
      expect(modelJsonFits(value, size - 1)).toBe(false)
    }
  })

  it('stops counting at the budget before reading later values and preserves source continuation', () => {
    let lateReads = 0
    const source = { body: '大正文😀\n\\"'.repeat(100_000), get late() { lateReads++; return 'unneeded' } }
    expect(modelJsonFits(source, 1024)).toBe(false)
    expect(lateReads).toBe(0)
    const page = boundedModelValue(source.body, { maxBytes: 1500, offset: 37 })
    expect(modelJsonBytes(page)).toBeLessThanOrEqual(1500)
    expect(page.value).toBe(source.body.slice(37, page.nextOffset))
    expect(page.nextOffset).toBeGreaterThan(37)
    expect(String(page.value)).not.toMatch(/[\uD800-\uDBFF]$/u)
  })

  it('finds the largest exact non-split text range without encoding a growing prefix', () => {
    const source = 'a😀\n中\\"\u0001tail'
    for (const budget of [2, 3, 6, 7, 13, 25, 100]) {
      let expected = 0
      for (let end = 0; end <= source.length; end++) {
        if (/[\uD800-\uDBFF]/u.test(source[end - 1] ?? '') && /[\uDC00-\uDFFF]/u.test(source[end] ?? '')) continue
        if (modelJsonBytes(source.slice(0, end)) <= budget) expected = end
      }
      expect(modelTextEnd(source, 0, source.length, budget)).toBe(expected)
    }
  })
})

const source = 'project'
const path = '本页/示例.html', other = '它页/大文件.js'
const original = '<main>第一处，第二处</main>'

it('reads the requested source once without accessing unrelated files in the same capture', async () => {
  const h = await glxProjectGateway({ [path]: original, [other]: '独立源码' })
  const capture = h.snapshot(), read = vi.fn(() => original)
  const unrelated = vi.fn(() => { throw Error('不应加载另页源码') })
  Object.defineProperty(capture.files, path, { enumerable: true, get: read })
  Object.defineProperty(capture.files, other, { enumerable: true, get: unrelated })
  const session = { ...h.session, snapshot: vi.fn(() => capture) }
  const result = await executeGlxSourceTool(session, { name: 'file.read', input: { source, path } })
  expect(result).toMatchObject({ kind: 'read', data: { content: original, path } })
  expect(session.snapshot).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
  expect(unrelated).not.toHaveBeenCalled()
})

it('uses one source capture and one session commit across all edits and returns the committed version', async () => {
  const h = await glxProjectGateway({ [path]: original, [other]: '保留' })
  const session = { ...h.session, snapshot: vi.fn(h.session.snapshot), commit: vi.fn(h.session.commit) }
  const input = { source, path, edits: [{ oldText: '第一处', newText: '一' }, { oldText: '第二处', newText: '二' }] }
  const result = await executeGlxSourceTool(session, { name: 'file.patch', input })
  expect(session.snapshot).toHaveBeenCalledOnce()
  expect(session.commit).toHaveBeenCalledOnce()
  expect(h.owner.read()).toMatchObject({ revision: 1, undoDepth: 1 })
  const current = await h.readSource(path)
  expect(current.content).toBe('<main>一，二</main>')
  expect(result).toMatchObject({ kind: 'read', data: { path, beforeRevision: 0, revision: 1, version: current.version, status: 'applied' } })
  expect(h.snapshot().files[other]).toBe('保留')
  expect((await h.history('undo')).files[path]).toBe(original)
})

it.each([true, false])('keeps scoped and complete directory requests independent on a shared snapshot, scoped first=%s', async scopedFirst => {
  const h = await glxProjectGateway({ [path]: original, [other]: '独立源码' })
  const capture = h.snapshot(), session = { ...h.session, snapshot: () => capture }
  for (const scoped of [scopedFirst, !scopedFirst]) {
    const result = await executeGlxSourceTool(session, { name: 'file.list', input: { source, ...(scoped && { path: '本页' }) } })
    if (result.kind !== 'read') throw Error(JSON.stringify(result))
    const listed = result.data as { files: { path: string }[]; total: number }
    const expected = scoped ? [path] : Object.keys(capture.files).sort()
    expect(listed.total).toBe(expected.length)
    expect(listed.files.map(entry => entry.path)).toEqual(expected)
  }
})
