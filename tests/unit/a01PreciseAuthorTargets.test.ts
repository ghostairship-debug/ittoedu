// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { containsTarget, mapHtmlAuthorFieldTarget, readTarget, targetFootprint, type HtmlAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { executionSelectionTargetSchema } from '../../src/shared/workbench/executionDesktop'
import { elementCardKey } from '../../src/renderer/workbench/elementCards/elementCardController'
import { continueDocumentTargets } from '../../src/main/workbench/execution/continuationTargets'
import { readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

const initial = '<h1>Same</h1><p>Same</p>'
const driver = new TextDriver()
const load = (source: string) => driver.load(Buffer.from(source))
type Path = HtmlAuthorFieldTarget['record']['binding']['path']
const field = (source: string, baseline: string, path: Path, from = source.indexOf(baseline), authorKey = 'title'): HtmlAuthorFieldTarget => ({
  kind: 'html-author-field', field: 'text', authorKey, source: { from, to: from + baseline.length },
  record: { kind: 'text', binding: { kind: 'dom', textIndex: 0, baseline, path: [{ tag: 'body', index: 1 }, ...path] }, overrides: {} },
})
const title = field(initial, 'Same', [{ tag: 'h1', index: 0 }])
const tail = field(initial, 'Same', [{ tag: 'p', index: 1 }], initial.lastIndexOf('Same'), 'tail')

async function harness(source = initial, target = title) {
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('No disk access') } } })
  const session = await registry.create(load(source), 'author.html')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  const { documentId, epoch, revision } = session.read()
  const reference = { documentId, epoch, revision, writable: [target] }
  await gateway.beginRun({ runId: 'r', actor: 'agent', documents: [reference] })
  const handle = await gateway.issueTarget('r', documentId, target)
  const replace = (content: string, address = handle) => gateway.execute('r', randomUUID(), { name: 'text.replace', input: { target: address, content } })
  const human = async (source: string) => {
    expect(await session.execute({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source } } })).toMatchObject({ status: 'applied' })
  }
  const html = () => {
    const model = session.read().model
    if (model.kind !== 'text') throw new Error('Expected HTML')
    return model.source
  }
  return { session, gateway, handle, reference, replace, human, html }
}

describe('A01 exact HTML fields', () => {
  it('serializes an exact address and refuses broader or neighboring writes from that field', async () => {
    const h = await harness()
    const model = h.session.read().model
    expect(executionSelectionTargetSchema.parse(title)).toEqual(title)
    expect(elementCardKey('doc', title)).not.toBe(elementCardKey('doc', tail))
    expect(readTarget(model, title)).toBe('Same')
    expect(containsTarget({ kind: 'document' }, title, model)).toBe(true)
    expect(containsTarget(title, { kind: 'document' }, model)).toBe(false)
    expect(containsTarget(title, { ...title, source: tail.source }, model)).toBe(false)
    const other = await h.gateway.issueTarget('r', h.session.documentId, tail)
    expect(await h.replace('No permission', other)).toMatchObject({ kind: 'error' })
    expect(h.html()).toBe(initial)
    expect(h.session.read().undoDepth).toBe(0)
  })

  it('continues on the same styled field after successive literal writes and undo', async () => {
    const source = '<h1 style="translate:8px">Same</h1><p>Same</p>'
    const h = await harness(source, field(source, 'Same', [{ tag: 'h1', index: 0 }]))
    const literal = 'He said "Hello" & <next>\nsecond \\ line'
    const result = await h.replace(literal)
    expect(result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    if (result.kind !== 'document-operation') throw new Error('Expected HTML replacement')
    const continued = await continueDocumentTargets(h.session, h.reference, new Set(['r']))
    expect(readTarget(h.session.read().model, continued.writable[0]!)).toBe(literal)
    expect(h.html()).toContain('&amp; &lt;next&gt;')
    expect(await h.replace('Twice', result.affected[0])).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(h.html()).toBe(source.replace('Same', 'Twice'))
    expect(readHtmlAuthoringRecords(h.html())).toEqual({})
    const { documentId, epoch, revision } = h.session.read()
    await h.session.execute({ documentId, epoch, baseRevision: revision, operationId: 'undo', actor: 'human', mutation: { type: 'undo' } })
    expect(readTarget(h.session.read().model, continued.writable[0]!)).toBe(literal)
  })

  it('keeps reverse-order batch handles current and continues the shifted tail', async () => {
    const h = await harness()
    const { documentId } = h.session
    await h.gateway.beginRun({ runId: 'batch', actor: 'agent', documents: [{ documentId, writable: [title, tail] }] })
    const heading = await h.gateway.issueTarget('batch', documentId, title)
    const ending = await h.gateway.issueTarget('batch', documentId, tail)
    const result = await h.gateway.execute('batch', 'reverse-order', { name: 'batch', input: { operations: [
      { name: 'text.replace', input: { target: ending, content: 'Tail' } },
      { name: 'text.replace', input: { target: heading, content: 'Very long heading' } },
    ] } })
    expect(result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    if (result.kind !== 'document-operation') throw new Error('Expected applied batch')
    expect(h.session.read().undoDepth).toBe(1)
    expect(h.html()).toBe('<h1>Very long heading</h1><p>Tail</p>')
    for (const [index, text] of ['Tail', 'Very long heading'].entries())
      expect(await h.gateway.execute('batch', 'read-' + index, { name: 'read', input: { target: result.affected[index] } }))
        .toMatchObject({ kind: 'read', data: { text } })
    expect(await h.gateway.execute('batch', 'continue-tail', { name: 'text.replace', input: { target: result.affected[0], content: 'Tail2' } }))
      .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(h.html()).toBe('<h1>Very long heading</h1><p>Tail2</p>')
  })

  it('follows a disjoint insertion while rejecting a human rewrite that overlaps the same field', async () => {
    const h = await harness()
    const source = '<!--prefix--><h1>Same</h1><p>Other</p>'
    await h.human(source)
    const mapped = mapHtmlAuthorFieldTarget(initial, source, title)
    expect(targetFootprint(h.session.read().model, mapped)).toBe(targetFootprint(load(initial), title))
    const result = await h.replace('Title')
    expect(result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    if (result.kind !== 'document-operation') throw new Error('Expected HTML replacement')
    expect(h.html()).toBe(source.replace('Same', 'Title'))
    const changed = source.replace('Same', 'My own title')
    await h.human(changed)
    expect(await h.replace('BAD', result.affected[0])).toMatchObject({ kind: 'error', code: 'target-conflict' })
    expect(h.html()).toBe(changed)
  })

  it('renames only the selected label when two controls share the same panel', async () => {
    const button = (label: string) => '<button aria-controls="details"><span>' + label + '</span></button>'
    const source = button('前一场') + button('后一场')
    const h = await harness(source, field(source, '后一场', [
      { tag: 'button', index: 1, attributes: { 'aria-controls': 'details' } }, { tag: 'span', index: 0 },
    ]))
    expect(await h.replace('下一场安排')).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(h.html()).toBe(button('前一场') + button('下一场安排'))
  })

  it.each(['data-id', 'value', 'aria-controls'])('keeps a late edit on the nested control identified by %s', async attribute => {
    const item = (key: string, label = '领取') => '<button ' + attribute + '="' + key + '"><span>' + label + '</span></button>'
    const source = item('late') + item('soon')
    const target = field(source, '领取', [
      { tag: 'button', index: 0, ...(attribute === 'data-id' ? {} : { attributes: { [attribute]: 'late' } }) },
      { tag: 'span', index: 0 },
    ])
    if (attribute === 'data-id') target.record.scope = { 'dom:1:data-id': 'late' }
    const h = await harness(source, target)
    await h.human(item('soon') + item('late'))
    const result = await h.replace('带信赴约')
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(h.html()).toBe(item('soon') + item('late', '带信赴约'))
    const wrapped = item('soon') + item('late').replace('<span>', '<div><span>').replace('</span>', '</span></div>')
    expect(mapHtmlAuthorFieldTarget(source, wrapped, target).source?.from).toBe(wrapped.lastIndexOf('领取'))
    for (const changed of [item('soon'), item('soon') + item('late', '人工改动')])
      expect(() => mapHtmlAuthorFieldTarget(source, changed, target)).toThrow()
  })

  it.each(['新剩余', '剩余席位', '交换两项'])('keeps the whole selected field on its own element after %s', async change => {
    const source = '<main><p id="a">剩余</p><p id="b">剩余</p></main>'
    const h = await harness(source, field(source, '剩余', [{ tag: 'main', index: 0 }, { tag: 'p', index: 0, attributes: { id: 'a' } }]))
    const reordered = change === '交换两项'
    const changed = reordered ? '<main><p id="b">剩余</p><p id="a">剩余</p></main>' : source.replace('剩余', change)
    await h.human(changed)
    const reply = await h.replace('余席')
    if (reordered) {
      expect(reply).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
      expect(h.html()).toBe('<main><p id="b">剩余</p><p id="a">余席</p></main>')
    } else {
      expect(reply).toMatchObject({ kind: 'error', code: 'target-conflict' })
      expect((await h.gateway.prepareQuestionDraft('r', h.handle)).content).toBe(change)
      expect(h.html()).toBe(changed)
    }
  })

  it('does not overwrite a changed child page from a stale field', async () => {
    const frame = (value: string) => '<iframe id="frame" srcdoc="<p id=\'result\'>' + value + '</p>"></iframe>'
    const source = frame('Same')
    const target = field(source, 'Same', [{ tag: 'p', index: 0, attributes: { id: 'result' } }])
    target.record.scope = { 'document:path': 'pending:0:frame' }
    delete target.source
    const h = await harness(source, target)
    await h.human(frame('human'))
    expect(await h.replace('stale')).toMatchObject({ kind: 'error' })
    expect(h.session.read().undoDepth).toBe(1)
    expect(h.html()).toBe(frame('human'))
  })

  it('keeps a moved image on its own src and uses its new quote character', async () => {
    const source = '<img id="a" src="same.svg"><img id="b" src="same.svg">'
    const from = source.indexOf('same.svg')
    const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', authorKey: 'photo', field: 'src',
      source: { from, to: from + 8, quote: '"' }, record: { kind: 'image', overrides: {}, binding: {
        kind: 'dom', baseline: 'same.svg', path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 0, attributes: { id: 'a' } }],
      } } }
    const h = await harness(source, target)
    await h.human(`<img id="b" src="same.svg"><img id="a" src='same.svg'>`)
    expect(await h.replace("teacher's.svg")).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(h.html()).toMatch(/^<img id="b" src="same.svg"><img id="a" src='teacher&(?:apos|#39);s.svg'>$/)
  })

  it('rejects an insertion at the edge of a full anonymous field without widening partial selections', () => {
    const after = initial.replace('Same', 'Same title')
    expect(() => mapHtmlAuthorFieldTarget(initial, after, title)).toThrow()
    const partial = { ...title, source: { from: 5, to: 7 } }
    expect(readTarget(load(after), mapHtmlAuthorFieldTarget(initial, after, partial))).toBe('am')
  })

  it('preserves a selected caption when two ordinary containers with the same text are reordered', async () => {
    const item = (key: string, text = 'Same') => '<section id="' + key + '"><h2>' + text + '</h2></section>'
    const source = item('a') + item('b')
    const h = await harness(source, field(source, 'Same', [
      { tag: 'section', index: 0, attributes: { id: 'a' } }, { tag: 'h2', index: 0 },
    ]))
    await h.human(item('b') + item('a'))
    expect(await h.replace('Title')).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(h.html()).toBe(item('b') + item('a', 'Title'))
  })

  it('does not transfer permission to duplicate ids after a human edit', async () => {
    const source = '<p id="a">Same</p>'
    const h = await harness(source, field(source, 'Same', [{ tag: 'p', index: 0, attributes: { id: 'a' } }]))
    await h.human(source + source)
    expect(await h.replace('Wrong')).toMatchObject({ kind: 'error', code: 'target-conflict' })
    expect(h.html()).toBe(source + source)
  })

  it('does not transfer a pre-existing ambiguous id to another group', async () => {
    const item = (key: string) => '<section id="' + key + '"><p id="title">Same</p></section>'
    const source = item('a') + item('b')
    const h = await harness(source, field(source, 'Same', [
      { tag: 'section', index: 0, attributes: { id: 'a' } }, { tag: 'p', index: 0, attributes: { id: 'title' } },
    ]))
    await h.human(item('b') + item('a'))
    expect(await h.replace('Wrong')).toMatchObject({ kind: 'error', code: 'target-conflict' })
    expect(h.html()).toBe(item('b') + item('a'))
  })

  it('keeps an acknowledged empty field editable without erasing a later manual insertion', async () => {
    const before = '<p id="title">Same</p>', empty = '<p id="title"></p>'
    const target = field(before, 'Same', [{ tag: 'p', index: 0, attributes: { id: 'title' } }])
    const cleared = mapHtmlAuthorFieldTarget(before, empty, target, true)
    expect(readTarget(load(empty), cleared)).toBe('')
    expect(() => mapHtmlAuthorFieldTarget(empty, before, cleared)).toThrow()
    expect(readTarget(load(before), mapHtmlAuthorFieldTarget(empty, before, cleared, true))).toBe('Same')
  })

  it('refuses an ambiguous moved caption while allowing unrelated edits inside a stable group', async () => {
    const section = (key: string) => '<section id="' + key + '"><p>Same</p><p>Same</p></section>'
    const source = section('a') + section('b')
    const target = field(source, 'Same', [{ tag: 'section', index: 0, attributes: { id: 'a' } }, { tag: 'p', index: 0 }])
    const h = await harness(source, target)
    await h.human(section('b') + section('a'))
    expect(await h.replace('Wrong')).toMatchObject({ kind: 'error', code: 'target-conflict' })
    expect(h.html()).toBe(section('b') + section('a'))
    const next = '<!--unrelated-->' + source
    expect(mapHtmlAuthorFieldTarget(source, next, target).source?.from).toBe(next.indexOf('Same'))
  })

  it('keeps an inline neighbor edit while updating the selected text run', async () => {
    const source = '<p id="a">Same<em>first</em></p>'
    const h = await harness(source, field(source, 'Same', [{ tag: 'p', index: 0, attributes: { id: 'a' } }]))
    await h.human(source.replace('first', 'second'))
    expect(await h.replace('Title')).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(h.html()).toBe('<p id="a">Title<em>second</em></p>')
  })
})
