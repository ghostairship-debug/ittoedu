// @vitest-environment node
import { expect, it } from 'vitest'
import { parseOrdinaryInput } from '../../src/core/tools/ordinaryInput'
import { applyTextPatches, matchTextPatches, type FilePatch } from '../../src/core/tools/textPatchMatch'
import { readPassages } from '../../src/main/workbench/execution/authorRead'
import { PatchMismatch, planVersionedPatch } from '../../src/core/tools/patchCorrection'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { ordinaryTools, standaloneHtmlExport, withPageDelivery } from '../../src/core/tools/ordinaryTools'
import { authorCorrection, authorWrite, resolveAuthorWrite } from '../../src/main/workbench/execution/authorWrite'
import { creationWriteRequest, withRevisionDelivery } from '../../src/main/workbench/execution/creationEntry'
import { directPageEntry } from '../../src/main/workbench/execution/htmlCreation'

const file = ordinaryTools.find(t => t.name === 'file.write')!
const patch = ordinaryTools.find(t => t.name === 'file.patch')!
const create = withPageDelivery(file, true)
const tools = [create, withRevisionDelivery(patch, false, true), directPageEntry, standaloneHtmlExport]
const context = { targets: new Set(['current']) }
const write = (input: unknown) => resolveAuthorWrite(input, tools, context)
const to = 'index.html', body = '<p>保留空白</p>\r\n'
const edit = { old: '保留', text: '留下' }
const done = { finish: true, note: '可以改文字。' }

it('offers only authorized write forms and rejects hidden native fields', () => {
  expect(authorWrite([standaloneHtmlExport])).toBeUndefined()
  expect(authorWrite([file])?.inputSchema.properties).toMatchObject({ body: { type: 'string' } })
  expect(authorWrite([patch])?.inputSchema.properties).toMatchObject({ body: { type: 'array' } })
  expect(authorWrite([file, patch])?.inputSchema.properties).not.toHaveProperty('offline')
  expect(Object.keys(authorWrite(tools)!.inputSchema.properties as object).sort()).toEqual(['body', 'finish', 'note', 'offline', 'to'])
  expect(() => resolveAuthorWrite({ to, body }, [patch], context)).toThrow()
  expect(() => resolveAuthorWrite({ to, body, offline: 'show.html' }, [file], context)).toThrow()
  expect(() => resolveAuthorWrite({ to, body: [edit], offline: true }, [create, patch], context)).toThrow()
  expect(() => write({ to, body, mode: 'replace' })).toThrow()
  expect(() => write({ to, body: [{ ...edit, target: 'other' }] })).toThrow()
  expect(() => write({ to, body, note: '已交' })).toThrow()
})

it('creates by path, continues by default and only replaces an issued target', () => {
  const input = { mode: 'create', path: to, content: body }
  expect(write({ to, body })).toStrictEqual({ call: { name: 'file.write', input } })
  expect(write({ to, body, finish: false }).call.input).toEqual({ ...input, finish: false })
  expect(write({ to, body, ...done })).toEqual({ ...done, call: { name: 'file.write', input: { ...input, ...done } } })
  const replace = write({ to: 'current', body }).call
  expect(parseOrdinaryInput(replace.name, replace.input)).toEqual({ mode: 'replace', target: 'current', content: body })
})

it('only a standalone new page path binds raw source on the next request', () => {
  expect(write({ to }).call).toEqual({ name: 'html.create', input: { path: to } })
  expect(() => write({ to, finish: true })).toThrow()
  expect(() => write({ to: 'app.js' })).toThrow()
  expect(() => write({ to: 'current' })).toThrow()
})

it('keeps bound edits and multiple exact replacements on the same manuscript', () => {
  const first = { oldText: edit.old, newText: edit.text }
  expect(() => write({ body: [edit] })).toThrow()
  const bound = resolveAuthorWrite({ body: [edit], finish: false }, tools, { ...context, bound: true })
  expect(bound).toEqual({ finish: false, call: { name: 'file.patch', input: first } })
  const group = write({ to: 'current', body: [edit, { old: '空白', text: '' }], ...done })
  expect(group.finish).toBe(true)
  expect(parseOrdinaryInput(group.call.name, group.call.input)).toEqual({ target: 'current',
    edits: [first, { oldText: '空白', newText: '' }] })
})

it('carries export and finish independently on creates and member patches', () => {
  const offline = 'show.html'
  const fresh = write({ to, body, offline })
  expect(creationWriteRequest(fresh.call.input as object, create, process.cwd())).toMatchObject({
    write: { path: to, content: body }, delivery: { destination: offline, finish: undefined } })
  expect(write({ to: 'end.js', body: '', offline: true }).call.input).toMatchObject({ content: '', reuseDestination: true })
  const member = { to: 'a.js', body: [edit] }
  expect(write({ ...member, offline: true, ...done }).call.input).toEqual({
    path: member.to, oldText: edit.old, newText: edit.text, deliver: true, reuseDestination: true, ...done })
  expect(write({ ...member, offline: { entry: to, to: offline } })).toMatchObject({
    entry: to, offline, call: { name: 'file.patch', input: { path: member.to, deliver: true, destination: offline } } })
})

it('passes a named re-export to the delivery owner without submitting a synthetic edit', () => {
  const offline = 'show.html'
  expect(write({ to, offline, ...done })).toEqual({ ...done, entry: to, offline,
    call: { name: 'document.export', input: { format: 'html-offline', destination: offline } } })
  expect(write({ offline: { entry: to, to: offline } })).toMatchObject({ entry: to, offline, call: { name: 'document.export' } })
  expect(() => resolveAuthorWrite({ to, offline }, [create], context)).toThrow()
  expect(() => write({ offline: true })).toThrow()
  expect(() => write({ to, offline: { entry: 'other.html', to: offline } })).toThrow()
})

it('keeps ordinary edits when an obsolete correction number labels a no-op', () => {
  const placeholder = { old: 'function paint', text: 'function paint', fix: 1 }
  expect(write({ to, body: [edit, placeholder] })).toEqual(write({ to, body: [edit] }))
  expect(() => write({ to, body: [edit, { ...placeholder, text: 'function render' }] })).toThrow()
})

it('keeps the observed version and raw coordinates when the same block also occurs with LF', () => {
  const passage = 'function refresh(){\r\n  draw();\r\n  return count;\r\n}'
  const prefix = '<script>'
  const data = { path: to, text: passage, version: 'v2', offset: prefix.length, truncated: true }
  const received = (text: string, file = to, view = 'raw') => readPassages(file, [{
    callId: 'read-1', providerCallId: 'c1', requestId: 'r', state: 'returned',
    call: { name: 'file.read', input: { path: to } }, result: { kind: 'read', data: { ...data, view } },
  }], [{ role: 'tool', tool_call_id: 'c1', content: JSON.stringify({ data: { ...data, text } }) }])
  const old = { start: 'function refresh()', end: 'count;\n}' }
  const target = 'function refresh(){\n  return draw();\n}'
  const change = (parts: ReturnType<typeof received>) => resolveAuthorWrite({ to, body: [{ old, text: target }] }, tools,
    { ...context, root: process.cwd(), passages: () => parts }).call.input as FilePatch
  const patch = change(received(passage))
  const suffix = '</script><script>' + passage.replace(/\r\n/g, '\n') + '</script>'
  const base = prefix + suffix, live = prefix + passage + suffix
  expect(patch).toMatchObject({ expectedVersion: 'v2', oldText: passage,
    range: { from: prefix.length, to: prefix.length + passage.length } })
  expect(applyTextPatches(live, matchTextPatches(live, patch, true, base))).toEqual(prefix + target + suffix)
  expect(() => matchTextPatches(live.replace('draw();', 'paint();'), patch, true, base)).toThrow()
  expect(() => change(received('index only'))).toThrow()
  expect(() => change(received(passage, 'other.html'))).toThrow()
  expect(() => change(received(passage, to, 'author'))).toThrow()
  expect(() => change([{ ...data, text: passage + passage }])).toThrow()
  const adjacent = '<ol>\n<li>甲</li>\r\n</ol><p>手改</p><ol>\r\n<li>乙</li>\n</ol>'
  expect(() => resolveAuthorWrite({ to, body: [{ old: { start: '<ol>\n<li>', end: '</li>\n</ol>' }, text: '' }] },
    tools, { ...context, root: process.cwd(), passages: () => [{ ...data, text: adjacent }] })).toThrow(/不唯一/)
  expect(() => change([{ ...data, text: passage.slice(0, 20) }, { ...data, text: passage.slice(20) }])).toThrow()
})

it('supplies only failed old text on a version-bound correction, preserving other edits and export', () => {
  const source = '一二三'
  const original = { path: to, edits: [{ oldText: '壹', newText: 'A' },
    { oldText: '二', newText: 'B' }, { oldText: '叁', newText: 'C' }] }
  let failure: PatchMismatch | undefined
  try { planVersionedPatch('attempt', 'v2', source, original, false) }
  catch (error) {
    if (!(error instanceof PatchMismatch)) throw error
    failure = error
  }
  const result = failure!.receipt()
  expect(result.data).toMatchObject({ failed: [1, 3] })
  expect(authorCorrection(result)).toMatchObject({ message: expect.stringContaining('失败顺序') })
  const rejected: ExecutionToolRecord = { call: { name: 'file.patch', input: original }, state: 'returned', callId: 'failed',
    providerCallId: 'c1', requestId: 'r1', result, revisionDelivery: { path: to, destination: 'show.html' } }
  const corrections = [{ old: '一' }, { old: '三' }]
  const repair = (history: ExecutionToolRecord[], body = corrections) =>
    resolveAuthorWrite({ body, finish: true }, tools, { ...context, history })
  const output = repair([rejected])
  expect(output).toMatchObject({ entry: to, offline: 'show.html', finish: true,
    call: { name: 'file.patch', input: { path: to, expectedVersion: 'v2', deliver: true, destination: 'show.html' } } })
  expect(applyTextPatches(source, matchTextPatches(source, output.call.input as FilePatch, false))).toBe('ABC')
  expect(original.edits[0].oldText).toBe('壹')
  expect(() => repair([rejected], corrections.slice(0, 1))).toThrow()
  expect(() => repair([{ ...rejected, callId: 'other' }, rejected])).toThrow()
  expect(() => repair([{ ...rejected, origin: 'host' }])).toThrow()
})
