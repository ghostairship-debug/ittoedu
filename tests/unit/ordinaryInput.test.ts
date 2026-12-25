// @vitest-environment node
import { expect, it } from 'vitest'
import { parseOrdinaryInput } from '../../src/core/tools/ordinaryInput'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'

it('accepts an empty workspace directory as root only for listing', () => {
  expect(parseOrdinaryInput('file.list', { path: '', query: 'css' })).toEqual({ query: 'css' })
  expect(() => parseOrdinaryInput('file.read', { path: '' })).toThrow()
  expect(parseOrdinaryInput('file.read', { target: 'open', maxChars: 2400 })).toEqual({ target: 'open', limit: 2400 })
  expect(() => parseOrdinaryInput('file.grep', { target: 'open', path: 'other.txt', query: 'x' })).toThrow()
})

it('explains unsupported workspace fields without discarding them or restricting other sources', () => {
  const path = 'page.html'
  const read = { source: 'workspace', path, view: 'author', offset: 40, limit: 30 }
  for (const key of ['full', 'refresh']) {
    expect(() => parseOrdinaryInput('file.read', { ...read, [key]: true })).toThrow(new RegExp(key + '.*cursor'))
  }
  expect(parseOrdinaryInput('file.read', read)).toEqual(read)
  expect(() => parseOrdinaryInput('file.list', { query: path, refresh: true })).toThrow(/refresh.*query/)
  expect(() => parseOrdinaryInput('file.read', { path: 'data.xlsx', representation: 'text' })).toThrow(/representation.*path.*Office/)
  const project = { source: 'project', path, full: true, refresh: true }
  expect(parseOrdinaryInput('file.read', project)).toEqual(project)
  const attachment = { source: 'material', sourceId: 'book', representation: 'text' }
  expect(parseOrdinaryInput('file.read', attachment)).toEqual(attachment)
})

it.each(['compute.run', 'local.run'])('%s distinguishes starting, querying and cancelling jobs', name => {
  const job = name === 'compute.run' ? 'compute-one' : 'delegate-one'
  const start = name === 'compute.run' ? { code: 'print(1)' } : { command: 'fixture' }
  expect(ordinaryTools.find(t => t.name === name)?.inputSchema).toMatchObject({ properties: { cancel: { const: true } } })
  for (const input of [{ job }, { job, cancel: false }, { ...start, job, cancel: true }])
    expect(() => parseOrdinaryInput(name, input)).toThrow(/file\.read.*jobs.*cancel=true/)
  expect(parseOrdinaryInput(name, start)).toEqual(start)
  expect(parseOrdinaryInput(name, { job, cancel: true })).toEqual({ job, cancel: true })
})
