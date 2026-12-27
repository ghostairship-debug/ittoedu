// @vitest-environment node
import { expect, it } from 'vitest'
import { parseOrdinaryInput } from '../../src/core/tools/ordinaryInput'
import { ordinaryTools, standaloneHtmlExport, withPageDelivery } from '../../src/core/tools/ordinaryTools'
import { authorWrite, resolveAuthorWrite } from '../../src/main/workbench/execution/authorWrite'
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
