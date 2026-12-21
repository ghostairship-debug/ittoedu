// @vitest-environment node
import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { parseDocumentMarkdown } from '../../src/shared/document/markdown'
import { mapDocumentSelectionToSource } from '../../src/shared/document/markdownSourceMap'
import { textSelectionTarget } from '../../src/core/tools/ToolTargets'
import type { ToolTarget } from '../../src/shared/workbench/tools'
import type { DocumentPoint } from '../../src/shared/document/ports'
import { firstPage, otherPage, openTaskProject } from '../helpers/glxTaskProject'

it.each(['<svg viewBox="0 0 10 10"><text>图形</text></svg>', '<canvas id="live"></canvas><script>draw()</script>'])(
  'preserves active HTML graphics and the unselected sibling on an exact GLX source edit: %s', async graphic => {
    const { run, tools, session, humanEdit, close } = await openTaskProject()
    try {
      await humanEdit({ [firstPage]: Buffer.from(graphic + '<p>原文</p>') })
      const before = session.read()
      const result = await tools.execute(run, randomUUID(), { name: 'file.patch', input: {
        source: 'project', path: firstPage, oldText: '原文', newText: '新文',
      } })
      expect(result.kind).not.toBe('error')
      const current = session.read()
      expect(current.undoDepth).toBe(before.undoDepth + 1)
      expect(Buffer.from(current.model.resources.assets[firstPage]).toString()).toBe(graphic + '<p>新文</p>')
      expect(current.model.resources.assets[otherPage]).toEqual(before.model.resources.assets[otherPage])
      await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
        operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
      expect(session.read().model).toEqual(before.model)
    } finally { await close() }
  })

it.each([
  { source: '甲\n\n乙', next: '新甲\n\n新乙', expected: '新甲\n\n新乙' },
  { source: '- 甲\n- 乙', next: '观察结果\n说明理由', expected: '- 观察结果\n- 说明理由' },
  { source: '前 甲**乙**丙[丁](https://example.org) 后', next: '天地玄黄宇宙', expected: '前 天地**玄**黄宇[宙](https://example.org) 后' },
  { source: '甲\n\n乙', next: '甲乙', expected: '甲乙' },
  { source: '- 甲\n- 乙', next: '甲乙', expected: '- 甲乙' },
  { source: '前 甲**乙**丙[丁](https://example.org) 后', next: '新', expected: '前 **新** 后' },
  { source: '前 甲**乙**丙[丁](https://example.org) 后', next: '', expected: '前  后', continueText: '继续*', continued: '前 继续\\* 后' },
])('rewrites every visible Markdown fragment in one transaction while preserving unselected syntax: $source → $next', async ({ source, next, expected, continueText, continued }) => {
  const parsed = parseDocumentMarkdown(source, { target: 'file', createId: () => randomUUID() })
  if (parsed.status !== 'valid') throw new Error(`Fixture parse failed: ${JSON.stringify(parsed.diagnostics)}`)
  const first = parsed.document.content.blocks[0], last = parsed.document.content.blocks.at(-1)!
  const mixed = source.startsWith('前 ')
  const anchor: DocumentPoint = { blockId: first.id, slot: first.type === 'list' ? { kind: 'item', itemId: first.items[0].id } : { kind: 'field', field: 'content' }, offset: mixed ? 2 : 0, affinity: 'after' }
  const head: DocumentPoint = { blockId: last.id, slot: last.type === 'list' ? { kind: 'item', itemId: last.items.at(-1)!.id } : { kind: 'field', field: 'content' }, offset: mixed ? 6 : 1, affinity: 'before' }
  const mapped = mapDocumentSelectionToSource(source, parsed.sourceMap, { kind: 'text', revision: '0', anchor, head })
  if (mapped.status !== 'mapped') throw new Error(mapped.message)
  expect(mapped.ranges.length).toBeGreaterThan(1)
  const driver = new MarkdownDriver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('unused') } } })
  const session = await registry.create(driver.load(new TextEncoder().encode(source)), 'fragment.md')
  const target = textSelectionTarget(session.read().model, mapped.ranges.map(range => ({ kind: 'markdown-range', from: range.from, to: range.to })))
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  await gateway.beginRun({ runId: 'fragments', actor: 'agent', documents: [{ documentId: session.documentId, writable: [target], selection: [target] }],
    contentOutput: { kind: 'content', documentId: session.documentId, target } })
  const observed = await gateway.issueTarget('fragments', session.documentId, target)
  expect(await gateway.execute('fragments', randomUUID(), { name: 'text.replace', input: { content: next } }))
    .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(session.read()).toMatchObject({ model: { source: expected }, undoDepth: 1 })
  expect(new TextDecoder().decode(driver.serialize(session.read().model))).toBe(expected)
  expect(await gateway.previewTarget('fragments', observed, 500)).toMatchObject({ text: next })
  if (continueText !== undefined) {
    expect(await gateway.execute('fragments', randomUUID(), { name: 'text.replace', input: { target: observed, content: continueText } }))
      .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(session.read()).toMatchObject({ model: { source: continued }, undoDepth: 2 })
    expect(await gateway.previewTarget('fragments', observed, 500)).toMatchObject({ text: continueText })
    const current = session.read()
    await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision, operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
    expect(session.read().model).toMatchObject({ source: expected })
  }
  const current = session.read()
  await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision, operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  expect(session.read().model).toMatchObject({ source })
})

it.each([
  { source: '**甲**\n\n**乙**', replacement: '甲乙', expected: '**甲乙**', from: 0, to: 1 },
  { source: '前 **a[](https://example.org)** 后', replacement: '', expected: '前 **[](https://example.org)** 后', from: 2, to: 3 },
  { source: '> **甲\n> 乙**', replacement: '', expected: '', from: 0, to: 3 },
  { source: '> 甲[](https://example.org)', replacement: '', expected: '> [](https://example.org)', from: 0, to: 1, continued: '> 续[](https://example.org)' },
  { source: '**甲**[](https://example.org)\n\n**乙**', replacement: '甲乙', expected: '前言\n\n**甲**[](https://example.org)**乙**', from: 0, to: 1, batchPrefix: '前言\n\n' },
])('applies actual Markdown selection through structural cleanup and precise ACK: $source', async scenario => {
  const { source, replacement, expected, from, to } = scenario
  const parsed = parseDocumentMarkdown(source, { target: 'file', createId: () => randomUUID() })
  if (parsed.status !== 'valid') throw new Error(JSON.stringify(parsed.diagnostics))
  const first = parsed.document.content.blocks[0], last = parsed.document.content.blocks.at(-1)!
  const selected = mapDocumentSelectionToSource(source, parsed.sourceMap, { kind: 'text', revision: '0',
    anchor: { blockId: first.id, slot: { kind: 'field', field: 'content' }, offset: from, affinity: 'after' },
    head: { blockId: last.id, slot: { kind: 'field', field: 'content' }, offset: to, affinity: 'before' } })
  if (selected.status !== 'mapped') throw new Error(selected.message)
  const driver = new MarkdownDriver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('unused') } } })
  const session = await registry.create(driver.load(new TextEncoder().encode(source)), 'structural.md')
  const target = textSelectionTarget(session.read().model, selected.ranges.map(range => ({ kind: 'markdown-range', from: range.from, to: range.to })))
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID), runId = 'structural'
  const prefixTarget: ToolTarget = { kind: 'markdown-range', from: 0, to: 0 }
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [target, ...('batchPrefix' in scenario ? [prefixTarget] : [])] }] })
  const handle = await gateway.issueTarget(runId, session.documentId, target)
  const mutation = { name: 'text.replace', input: { target: handle, content: replacement } }
  const call = 'batchPrefix' in scenario ? { name: 'batch', input: { operations: [
    { name: 'text.replace', input: { target: await gateway.issueTarget(runId, session.documentId, prefixTarget), content: scenario.batchPrefix } }, mutation,
  ] } } : mutation
  expect(await gateway.execute(runId, randomUUID(), call))
    .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(session.read()).toMatchObject({ model: { source: expected }, undoDepth: 1 })
  expect(await gateway.previewTarget(runId, handle, 500)).toMatchObject({ text: replacement })
  expect(new TextDecoder().decode(driver.serialize(session.read().model))).toBe(expected)
  if (scenario.batchPrefix !== undefined) {
    const changes = session.committedChangesSince(0)[0].textChanges!
    expect(changes.aggregateMappings).toEqual([{ before: target, after: { kind: 'text-selection', fragments: [
      { target: { kind: 'markdown-range', from: expected.indexOf('甲'), to: expected.indexOf('甲') + 1 } },
      { target: { kind: 'markdown-range', from: expected.indexOf('乙'), to: expected.indexOf('乙') + 1 } },
    ] }, sourceIndexes: changes.source.slice(1).map((_, index) => index + 1) }])
    expect(changes.source[0]).toEqual({ from: 0, to: 0, inserted: scenario.batchPrefix.length })
  }
  if ('continued' in scenario) {
    expect(await gateway.execute(runId, randomUUID(), { name: 'text.replace', input: { target: handle, content: '续' } }))
      .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(session.read()).toMatchObject({ model: { source: scenario.continued }, undoDepth: 2 })
    expect(await gateway.previewTarget(runId, handle, 500)).toMatchObject({ text: '续' })
    const current = session.read()
    await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision, operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
    expect(session.read()).toMatchObject({ model: { source: expected }, undoDepth: 1 })
  }
  const current = session.read()
  await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision, operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  expect(session.read().model).toMatchObject({ source })
})
