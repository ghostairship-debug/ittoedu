// @vitest-environment node
import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { parseDocumentMarkdown } from '../../src/shared/document/markdown'
import { editableReplacementFormat, textSelectionTarget } from '../../src/core/tools/ToolTargets'
import type { DocumentDriver, DocumentModel } from '../../src/shared/workbench/document'
import type { ToolTarget } from '../../src/shared/workbench/tools'

async function fixture(driver: DocumentDriver, model: DocumentModel, writable: ToolTarget[]) {
  let saved: Uint8Array = new Uint8Array()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save(input) { saved = input.bytes.slice();
      if (input.binding.kind !== 'file') throw new Error('file required'); return { ...input.binding, version: 'saved' } } } })
  const session = await registry.create(model, 'format.test')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  await gateway.beginRun({ runId: 'format', actor: 'agent', documents: [{ documentId: session.documentId, writable }] })
  return { session, gateway, saved: () => saved }
}

it('formats ordinary Markdown selected inside existing bold and preserves other styles, formula, CRLF, links and unselected blocks', async () => {
  const tail = '\r\n\r\n- 不动列表\r\n\r\n![原图](../media/old.svg)\r\n'
  const source = '# 不动\r\n\r\n前 **甲选中乙** [链接](https://example.test) $x+1$ 后' + tail
  const range: ToolTarget = { kind: 'markdown-range', from: source.indexOf('选中'), to: source.indexOf('选中') + 2 }
  const driver = new MarkdownDriver(), f = await fixture(driver, driver.load(new TextEncoder().encode(source)), [range])
  const target = await f.gateway.issueTarget('format', f.session.documentId, textSelectionTarget(f.session.read().model, [range]))
  const result = await f.gateway.execute('format', 'markdown-format', { name: 'text.format', input: { target, style: { bold: false, italic: true, color: '#ff0000' } } })
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const after = f.session.read(); if (after.model.kind !== 'markdown') throw new Error('markdown expected')
  expect(after.model.source.startsWith('# 不动\r\n\r\n')).toBe(true)
  expect(after.model.source.endsWith(tail)).toBe(true)
  await f.session.save({ kind: 'file', path: 'format.md', version: null, bindingVersion: 1 })
  const saved = driver.load(f.saved())
  if (saved.kind !== 'markdown') throw new Error('Expected Markdown')
  expect(saved.source).toBe(after.model.source)
  const parsed = parseDocumentMarkdown(saved.source, { target: 'file', createId: () => randomUUID(),
    resolveImage: () => ({ assetId: 'original', source: { kind: 'relative', path: 'media/old.svg' } }) })
  if (parsed.status !== 'valid') throw new Error(JSON.stringify(parsed.diagnostics))
  const body = parsed.document.content.blocks.find(block => block.type === 'paragraph')
  if (body?.type !== 'paragraph') throw new Error('paragraph expected')
  expect(body.content.inlines.find(inline => inline.type === 'text' && inline.text === '选中')).toMatchObject({ style: { bold: false, italic: true, color: '#ff0000' } })
  expect(body.content.inlines.filter(inline => inline.type === 'text' && ['甲', '乙'].includes(inline.text))).toHaveLength(2)
  expect(body.content.inlines.every(inline => inline.type !== 'text' || !['甲', '乙'].includes(inline.text) || inline.style?.bold)).toBe(true)
  expect(body.content.inlines.some(inline => inline.type === 'math' && inline.latex === 'x+1')).toBe(true)
  expect(body.content.inlines.some(inline => inline.type === 'text' && inline.link?.href === 'https://example.test')).toBe(true)
  expect(after.undoDepth).toBe(1)
  await f.session.execute({ documentId: after.documentId, epoch: after.epoch, baseRevision: after.revision,
    operationId: 'undo-format', actor: 'human', mutation: { type: 'undo' } })
  expect(f.session.read().model.source).toBe(source)
})

it('applies one authorized style to linked text and a formula without expanding into adjacent text', async () => {
  const source = '前 [链接](https://example.test) 和 $x+1$ 后'
  const ranges = ['链接', '$x+1$'].map(value => ({ kind: 'markdown-range' as const,
    from: source.indexOf(value), to: source.indexOf(value) + value.length }))
  const driver = new MarkdownDriver(), model = driver.load(new TextEncoder().encode(source))
  const selected = textSelectionTarget(model, ranges)
  const f = await fixture(driver, model, [selected])
  const target = await f.gateway.issueTarget('format', f.session.documentId, selected)
  const result = await f.gateway.execute('format', 'formula-format', { name: 'text.format',
    input: { target, style: { fontSize: 24, color: '#abcdef', italic: true } } })
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const snapshot = f.session.read()
  expect(snapshot.undoDepth).toBe(1)
  const parsed = parseDocumentMarkdown(snapshot.model.source, { target: 'file', createId: () => randomUUID() })
  if (parsed.status !== 'valid') throw new Error(JSON.stringify(parsed.diagnostics))
  const body = parsed.document.content.blocks[0]
  if (body?.type !== 'paragraph') throw new Error('Expected paragraph')
  expect(body.content.inlines.find(run => run.type === 'math')).toMatchObject({
    latex: 'x+1', style: { color: '#abcdef', fontSize: 24 },
  })
  expect(body.content.inlines.find(run => run.type === 'text' && run.text === '链接')).toMatchObject({
    link: { href: 'https://example.test' }, style: { color: '#abcdef', fontSize: 24, italic: true },
  })
  const rest = body.content.inlines.filter(run => run.type === 'text').filter(run => run.text !== '链接')
  expect(rest.map(run => run.text).join('')).toBe('前  和  后')
  expect(rest.every(run => !run.style?.color && !run.style?.italic && !run.style?.fontSize)).toBe(true)
})

it.each([
  ['<strong>新标题</strong>', 'html'], ['标题 &amp; 档案', 'html'], ['新标题', 'text'],
] as const)('keeps the replacement representation of %s in rich text projections', (content, expected) => {
  expect(editableReplacementFormat(content, 'html')).toBe(expected)
  expect(editableReplacementFormat(content, 'text')).toBe('text')
})

it('does not advertise formatting for a plain text file', async () => {
  const driver = new TextDriver(), f = await fixture(driver, driver.load(new TextEncoder().encode('原文')), [{ kind: 'document' }])
  expect((await f.gateway.describeRun('format')).map(tool => tool.name)).not.toContain('text.format')
})
