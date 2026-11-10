// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { ReadonlyTaskRunner } from '../../src/main/workbench/delegation/ReadonlyTaskRunner'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { PreparedTaskSource } from '../../src/shared/workbench/toolPorts'

const directories: string[] = []
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }) })
const selection: ModelSelection = { model: 'local-capture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'unused' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'supported' } } }
const bytes = (text: string) => new TextEncoder().encode(text)
const jobSource = (job: string, name: string, text: string, version: string): PreparedTaskSource => ({
  source: delegationArtifactSource(job, name), name: `jobs/${job}/${name}`, mimeType: 'text/javascript', bytes: bytes(text), version,
})
async function consume(sources: PreparedTaskSource[]) {
  const copyRoot = await mkdtemp(path.join(tmpdir(), 'readonly-source-projection-')); directories.push(copyRoot)
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: 'captured',
      assistant: { role: 'assistant', content: 'Judgment cites source-1 and source-2.' }, nativeResponse: {}, finishReason: 'stop', toolCalls: [] }
  } }
  const runner = new ReadonlyTaskRunner({ provider, parentSelection: () => selection })
  const result = await runner.run({ runId: 'parent', taskId: 'checker', copyRoot,
    intent: { goal: 'Read only the frozen sources and cite their exact identities.', sources: sources.map(source => source.source) }, sources })
  expect(result).toMatchObject({ status: 'verified', candidateComplete: true })
  expect(requests).toHaveLength(1); expect(requests[0]).toMatchObject({ selection, tools: [] })
  const content = requests[0]!.messages.find(message => message.role === 'user')!.content
  const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content as Array<any>
  const text = parts[0].text as string, input = JSON.parse(text)
  const report = await readFile(path.join(copyRoot, 'report.md'), 'utf8')
  const references = JSON.parse(report.split('\n\n来源快照（由宿主附加）：\n').at(-1)!)
  return { input, text, parts, references }
}

it('factors frozen Job locators and identical bodies while retaining exact author code, images and original report references', async () => {
  const firstJob = 'delegate-' + 'a'.repeat(64), otherJob = 'delegate-' + 'b'.repeat(64)
  const file = 'pages/我的建议/custom.dependencies/implementation.view.js'
  const originalText = 'export const authored = "This is custom author code, including its complete final section.";\n'.repeat(80)
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jc1kAAAAASUVORK5CYII=', 'base64')
  const sources: PreparedTaskSource[] = [jobSource(firstJob, file, originalText, 'version-a'),
    jobSource(firstJob, 'pages/另一处/custom.view.js', originalText, 'version-b'),
    jobSource(otherJob, file, 'different code with the same readable filename', 'version-a'),
    { source: delegationArtifactSource(firstJob, 'evidence/page.png'), name: `jobs/${firstJob}/evidence/page.png`,
      mimeType: 'image/png', bytes: new Uint8Array(image), version: 'exact-image' }]
  const before = structuredClone(sources), h = await consume(sources)
  expect(sources).toEqual(before)
  expect(h.input.sourceGroups).toEqual([{ id: 'group-1', kind: 'delegation', job: firstJob },
    { id: 'group-2', kind: 'delegation', job: otherJob }])
  expect(h.input.sources).toHaveLength(sources.length)
  expect(h.input.sources[0]).toEqual({ id: 'source-1', group: 'group-1', name: file, mimeType: 'text/javascript', text: originalText })
  expect(h.input.sources[1]).toMatchObject({ id: 'source-2', group: 'group-1', textFrom: 'source-1' })
  expect(h.input.sources[1]).not.toHaveProperty('text')
  expect(h.input.sources[2]).toMatchObject({ id: 'source-3', group: 'group-2', name: file, text: 'different code with the same readable filename' })
  expect(h.text).not.toContain(sources[0]!.source)
  expect(h.parts.filter(part => part.type === 'image_url')).toEqual([
    { type: 'image_url', image_url: { url: 'data:image/png;base64,' + image.toString('base64'), detail: 'auto' } },
  ])
  for (const [index, source] of sources.entries()) expect(h.references[index]).toMatchObject({ id: `source-${index + 1}`,
    source: source.source, name: source.name, mimeType: source.mimeType, version: source.version,
    byteLength: source.bytes.byteLength, read: { source: source.source, version: source.version } })
  // Same declared versions never substitute for comparing the actual body.
  expect(h.input.sources[2]).not.toHaveProperty('textFrom')
})

it('keeps genuine excerpt continuation and unfamiliar source locators verbatim instead of guessing identity or completeness', async () => {
  const excerpt = 'Only the actual frozen excerpt.'
  const partial = jobSource('delegate-partial', 'notes.txt', 'complete original beyond the excerpt', 'v1')
  partial.modelRepresentation = { text: excerpt, mimeType: 'text/plain',
    read: { source: partial.source, version: 'v1', offset: 64000 } }
  const malformed = { ...jobSource('delegate-unknown', 'script.js', 'Custom body is retained.', 'v2'),
    source: 'delegate-unknown@%ZZ' }
  const renamed = { ...jobSource('delegate-other', 'script.js', 'Another complete author source.', 'v3'), name: 'some-other-copy.js' }
  const h = await consume([partial, malformed, renamed])
  expect(h.input).not.toHaveProperty('sourceGroups')
  expect(h.input.sources[0]).toMatchObject({ source: partial.source, text: excerpt,
    read: partial.modelRepresentation.read, representation: { mimeType: 'text/plain', read: partial.modelRepresentation.read } })
  expect(h.input.sources[0].text).not.toContain('beyond the excerpt')
  expect(h.references[0]).toMatchObject({ source: partial.source, read: partial.modelRepresentation.read })
  expect(h.input.sources[1]).toMatchObject({ source: malformed.source, name: malformed.name, text: 'Custom body is retained.' })
  expect(h.input.sources[2]).toMatchObject({ source: renamed.source, name: renamed.name, text: 'Another complete author source.' })
})
