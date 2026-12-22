// @vitest-environment node
import { expect, it } from 'vitest'
import { z } from 'zod'
import { readFileSync } from 'node:fs'
import { generateContractArtifacts } from '../../scripts/generate-contracts'
import { parseProject, projectDocumentSchemas } from '../../src/core/v2/guolingProject'
import { projectEditJSONSchema } from '../../src/core/v2/projectEdit'
import { parseOrdinaryInput } from '../../src/core/tools/ordinaryInput'

const { files } = generateContractArtifacts()
const schema = (name: string) => JSON.parse(files.get(name + '.schema.json')!)
const accepts = (name: string, input: unknown) => z.fromJSONSchema(schema(name)).safeParse(input).success

it('publishes each GLX relation and the production edit wire schema without embedding original files', () => {
  const project = parseProject({
    manifest: { schemaVersion: 2, projectId: 'demo', title: '原件', entry: 'index.html' },
    deck: { pages: [{ id: 'p', title: '页面', path: 'index.html', width: 800, height: 450 }], toc: [{ pageIds: ['p'] }] },
    canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
    files: { 'index.html': '<h1>原件</h1>' },
  })
  for (const name of Object.keys(projectDocumentSchemas) as (keyof typeof projectDocumentSchemas)[]) {
    expect(accepts('glx-v2.' + name, project[name])).toBe(true)
    expect(accepts('glx-v2.' + name, { ...project[name], files: project.files })).toBe(false)
  }
  expect(schema('project.edit')).toEqual(projectEditJSONSchema)
  expect(accepts('project.edit', { operationId: 'move', operations: [{ op: 'page.move', pageId: 'p', index: 0 }] })).toBe(false)
})

it('keeps the host write grant distinct from visible GLX selection and desktop project protection', () => {
  const context = { documentId: 'demo', epoch: 'current', revision: 7, glxSelection: { pageId: 'p', blockIds: [] } }
  expect(accepts('execution.document-reference', context)).toBe(false)
  expect(accepts('execution.document-reference', { ...context, writable: [{ kind: 'course-surface', surfaceId: 'p' }] })).toBe(true)
  expect(accepts('execution.permission-mode', 'read-only')).toBe(true)
  expect(accepts('desktop.glx-delivery', { type: 'project', passphrase: null })).toBe(true)
  expect(accepts('desktop.glx-delivery', { type: 'reader', profile: 'safe', passphrase: 'secret' })).toBe(false)
})

it('accepts an offset and detail in the published target read contract and the actual parser', () => {
  const input = { target: 'draft', offset: 3, detail: 'object' }
  const file = new URL('../../artifacts/contracts/target.file.read.schema.json', import.meta.url)
  expect(z.fromJSONSchema(JSON.parse(readFileSync(file, 'utf8'))).parse(input)).toEqual(input)
  expect(parseOrdinaryInput('file.read', input)).toEqual(input)
})

it('matches the ordinary file parsers for workspace creation, GLX originals and exact target writes', () => {
  const draft = { mode: 'create', source: 'workspace', path: 'presentation.glx', kind: 'glx-v2' }
  const original = { mode: 'replace', source: 'project', path: 'index.html', content: '<h1>标题</h1>' }
  const exact = { mode: 'replace', target: 'host-selection', content: '文字' }
  const inputs = { workspace: draft, project: original, target: exact }
  for (const [route, value] of Object.entries(inputs)) {
    expect(() => parseOrdinaryInput('file.write', value)).not.toThrow()
    for (const other of Object.keys(inputs)) expect(accepts(other + '.file.write', value)).toBe(other === route)
  }
  expect(accepts('file.save', { source: 'sealed-output' })).toBe(false)
  expect(accepts('artifact.file.save', { source: 'sealed-output' })).toBe(true)
})
