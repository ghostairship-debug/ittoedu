import { expect, it } from 'vitest'
import { htmlAuthorRead } from '../../src/core/tools/htmlAuthorRead'
import { prepareHtmlAuthorFieldEdit } from '../../src/core/tools/ToolTargets'
import { ordinaryPage } from '../../src/main/workbench/execution/ordinaryReply'
import { matchHtmlTextPatch } from '../../src/main/workbench/execution/textPatchMatch'
import { legacyHtml } from '../helpers/legacyHtml'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ToolTarget } from '../../src/shared/workbench/tools'

const label = 'Rural Harbour'
const record = { kind: 'text' as const, binding: { kind: 'dom' as const, textIndex: 0, baseline: label,
  path: [{ tag: 'body', index: 0 }, { tag: 'a', index: 0, attributes: { id: 'label' } }] }, overrides: { text: 'Green Quay' } }
const edited = legacyHtml('<html><body><a id="label">' + label + '</a><p id="port"></p></body></html>', { label: record })
const page = (extra: string) => edited.replace('</body></html>', '') + '⚓🌊' + extra + '</body></html>'
const last = (text: string, value: string) => ({ from: text.lastIndexOf(value), to: text.lastIndexOf(value) + value.length })
const picked = (material: string) => JSON.parse(material.split('\n').find(line => line.startsWith('选区 '))!.slice(3))

async function submit(source: string, selection: ToolTarget[], assets: Record<string, Uint8Array> = {}) {
  const snapshot: DocumentSnapshot = { documentId: 'page', epoch: 'e', revision: 1,
    binding: { kind: 'untitled', suggestedName: 'port.html' }, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0,
    model: { kind: 'text', source, resources: { assets, components: {} } } }
  const result = await ordinaryPage({
    conversationId: 'c', taskId: 't', instruction: '改所选文字', selectionSource: { role: 'conversation', reason: 'test' },
    selection: { model: 'local', connection: { id: 'test', provider: 'local', protocol: 'openai-responses', revision: 1,
      accountId: 'test', baseURL: '', auth: { kind: 'api-key', credentialRef: '' }, billing: { kind: 'unknown' },
      capabilities: { tools: 'supported', vision: 'unknown', stream: 'supported', reasoning: 'unknown' } } },
    inputContext: { id: 's', capturedAt: 0, instruction: '改所选文字', context: [], attachments: [] },
    documents: [{ documentId: 'page', selection, writable: selection }],
  }, snapshot, 'test', { registry: { findOpenFile: () => undefined } })
  return result!
}

it('locates a repeated selection beyond playback in both views, without letting an obsolete patch through', async () => {
  const source = page('<footer>' + label + '</footer>')
  const raw = last(source, label), author = last(htmlAuthorRead(source).source, label)
  expect(raw.from).toBeGreaterThan(author.from)
  const result = await submit(source, [{ kind: 'markdown-range', ...raw },
    { kind: 'markdown-range', from: source.indexOf(label), to: raw.to }])
  const [selected, spanning] = picked(result.material)
  expect(selected).toMatchObject({ view: 'author', ...author, value: label, range: raw })
  expect(matchHtmlTextPatch(source, selected.value, 'South', selected.range)).toMatchObject(raw)
  expect(() => matchHtmlTextPatch(' ' + source, selected.value, 'South', selected.range))
    .toThrow(`range [${raw.from}, ${raw.to}) 内的原文与 oldText 不符`)
  expect(spanning.value).toContain('<footer>')
  expect(spanning.range).toBeUndefined()
})

it('projects a script literal onto its own file and keeps the manual display override separate', async () => {
  const script = 'const port={name:"East"};document.getElementById("port").textContent=port.name'
  const dynamic: ToolTarget = { kind: 'html-author-field', authorKey: 'port', field: 'text', record: { ...record, overrides: {},
    binding: { ...record.binding, baseline: 'East', path: [{ tag: 'body', index: 0 }, { tag: 'p', index: 1 }] } } }
  const source = page('<script>' + script + '</script>')
  const result = await submit(source, [dynamic, { kind: 'html-author-field', authorKey: 'label', field: 'text', record,
    source: { from: source.indexOf(label), to: source.indexOf(label) + label.length } }])
  const [caption, override] = picked(result.material)
  const literal = '"East"'
  expect(caption.source).toMatchObject({ file: 'port.html', field: 'name', oldText: literal,
    view: 'author', ...last(htmlAuthorRead(source).source, literal), range: last(source, literal) })
  const next = prepareHtmlAuthorFieldEdit(result.snapshot.model, dynamic, 'West', owner => {
    expect(owner).toEqual({ kind: 'markdown-range', ...caption.source.range })
  })
  expect(next.source === source.replace(literal, '"West"')).toBe(true)
  expect(override.value).toBe('Green Quay')
  expect(override.source?.range).toBeUndefined()
  const external = await submit(page('<script src="port.js"></script>'), [dynamic], { 'port.js': new TextEncoder().encode(script) })
  expect(picked(external.material)[0].source).toMatchObject({ file: 'port.js', field: 'name', range: last(script, literal) })
  expect(() => prepareHtmlAuthorFieldEdit(external.snapshot.model, dynamic, 'West', owner => {
    if (owner.kind === 'source-asset') throw new Error('Only the selected field is writable')
  })).toThrow('Only the selected field is writable')
})

it('separates decoded field text from the exact markup required for a literal patch', async () => {
  const escaped = 'A &amp; B', source = page('<footer>' + escaped + '</footer>')
  const raw = last(source, escaped)
  const result = await submit(source, [{ kind: 'html-author-field', field: 'text', authorKey: 'footer', source: raw,
    record: { ...record, overrides: {}, binding: { ...record.binding, baseline: 'A & B',
      path: [{ tag: 'body', index: 0 }, { tag: 'footer', index: 2 }] } } }])
  expect(picked(result.material)[0]).toMatchObject({ value: 'A & B', source: {
    view: 'author', ...last(htmlAuthorRead(source).source, escaped), range: raw, oldText: escaped } })
})

it('keeps long selections addressable without repeating the body in either material', async () => {
  const code = '/*' + 'x'.repeat(26000) + '*/'
  const source = page('<style>' + code + '</style>'), range = last(source, code)
  const result = await submit(source, [{ kind: 'markdown-range', ...range }])
  const { material: index } = result.indexedMaterial!()!
  expect(picked(index)[0].range).toEqual(range)
  expect(index.includes(code)).toBe(false)
  expect(result.material.split(code)).toHaveLength(2)
})
