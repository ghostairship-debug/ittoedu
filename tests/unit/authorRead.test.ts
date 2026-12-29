// @vitest-environment node
import { expect, it } from 'vitest'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { authorRead, authorReadReceipts, resolveAuthorRead } from '../../src/main/workbench/execution/authorRead'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'

const context = { root: process.cwd(), targets: new Set(['draft']), materials: new Set(['attachment']) }
const read = (input: unknown, bound?: string) => resolveAuthorRead(input, ordinaryTools, { ...context, bound })

it('exposes only native read choices and requires a source unless a draft is bound', async () => {
  const tools = ordinaryTools.filter(t => t.name === 'file.read')
  expect(authorRead([])).toBeUndefined()
  expect(Object.keys(authorRead(ordinaryTools)!.inputSchema.properties!)).toEqual(['from', 'find', 'range'])
  expect(authorRead(ordinaryTools)!.inputSchema.properties).toMatchObject({ find: { description: expect.stringContaining('range') } })
  expect(authorRead(tools)!.inputSchema.properties).not.toHaveProperty('find')
  await expect(resolveAuthorRead({ from: '.', find: ['a'] }, tools, context)).rejects.toThrow()
  await expect(resolveAuthorRead({ from: '.' }, tools, context)).rejects.toThrow()
  await expect(read({})).rejects.toThrow('from')
  await expect(read({ from: 'draft', path: 'other' })).rejects.toThrow()
  expect(await read({}, 'draft')).toEqual({ name: 'file.read', input: { target: 'draft' } })
  expect(await read({}, 'page.html')).toEqual({ name: 'file.read', input: { path: 'page.html' } })
})

it('routes the exact requested file, directory, Office object or material to its native reader', async () => {
  for (const path of ['.', 'tests/unit'])
    expect(await read({ from: path })).toEqual({ name: 'file.list', input: { path } })
  expect(await read({ from: 'notes.md' })).toEqual({ name: 'file.read', input: { path: 'notes.md' } })
  expect(await read({ from: '工作表.XLSX' })).toEqual({ name: 'file.read', input: { path: '工作表.XLSX', detail: 'object' } })
  expect(await read({ from: 'attachment', range: [3] })).toEqual({
    name: 'file.read', input: { source: 'material', sourceId: 'attachment', offset: 3 },
  })
})

it('keeps literal terms and the original UTF-16 view and offsets', async () => {
  const find = ['a.*b', ' 文字 ']
  expect(await read({ from: 'app.js', find })).toEqual({ name: 'file.grep', input: { path: 'app.js', query: find } })
  expect(await read({ find }, 'draft')).toEqual({ name: 'file.grep', input: { target: 'draft', query: find } })
  expect(await read({ find, range: [3] }, 'draft')).toEqual({ name: 'file.grep', input: { target: 'draft', query: find, offset: 3 } })
  expect(await read({ from: 'draft', range: [3, 8] })).toEqual({ name: 'file.read', input: { target: 'draft', offset: 3, limit: 5 } })
  expect(await read({ range: [3, 8] }, 'page.HTM')).toEqual({ name: 'file.read', input: { path: 'page.HTM', view: 'raw', offset: 3, limit: 5 } })
  await expect(read({ from: 'app.js', range: [8, 3] })).rejects.toThrow('range')
  await expect(read({ from: 'app.js', find, range: [0, 5] })).rejects.toThrow()
})

it('resumes the original page or search from a returned cursor, subject to current tools', async () => {
  const receipt = (call: ExecutionToolRecord['call'], result: ExecutionToolRecord['result']): ExecutionToolRecord =>
    ({ call, result, callId: 'call', providerCallId: 'provider', requestId: 'request', state: 'returned' })
  const query = ['作者']
  const refs = authorReadReceipts([
    receipt(await read({ from: 'page.html', range: [512] }), { kind: 'read', data: { nextCursor: 'html' } }),
    receipt({ name: 'file.read', input: { target: 'draft', offset: 8 } },
      { kind: 'read', data: { target: 'current' }, nextCursor: 'page' }),
    receipt({ name: 'file.grep', input: { path: 'page.html', query, view: 'author' } },
      { kind: 'read', data: { nextCursor: 'more' } }),
  ])
  expect(await resolveAuthorRead({ from: 'html' }, ordinaryTools, refs)).toEqual({
    name: 'file.read', input: { path: 'page.html', view: 'raw', cursor: 'html' },
  })
  expect(await resolveAuthorRead({ from: 'current' }, ordinaryTools, refs)).toEqual({ name: 'file.read', input: { target: 'current' } })
  expect(await resolveAuthorRead({ from: 'page' }, ordinaryTools, refs)).toEqual({ name: 'file.read', input: { target: 'draft', cursor: 'page' } })
  expect(await resolveAuthorRead({ from: 'more' }, ordinaryTools, refs)).toEqual({
    name: 'file.grep', input: { path: 'page.html', query, view: 'author', cursor: 'more' },
  })
  await expect(resolveAuthorRead({ from: 'more' }, ordinaryTools.filter(t => t.name !== 'file.grep'), refs)).rejects.toThrow()
})
