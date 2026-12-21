// @vitest-environment node
import { expect, it } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { readHtmlAuthoringRecords, patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { mapHtmlAuthorFieldTarget, prepareExecutionContentOutput, readEditableTargetContent, targetFootprint } from '../../src/core/tools/ToolTargets'
import type { ToolTarget } from '../../src/shared/workbench/tools'
import { JSDOM } from 'jsdom'

it('preserves dynamic HTML if the rendered field cannot be located in editable source', () => {
  const original = '<body><div id="app"></div><script>app.textContent="Original"</script></body>'
  expect(() => patchHtmlAuthoringRecords(original, { a: {
    kind: 'text', scope: { item: 'one' }, binding: { kind: 'dom', baseline: 'Original',
      path: [{ tag: 'body', index: 1 }, { tag: 'div', index: 0, attributes: { id: 'app' } }] },
    overrides: { text: 'Ambiguous', geometry: { translateX: 70 } },
  } })).toThrow('无法确定唯一可写的源码位置')
  expect(readHtmlAuthoringRecords(original)).toEqual({})
})

it('applies an authorized HTML reply without losing concurrent geometry, a second field or script source', async () => {
  const driver = new TextDriver(), original = '<!doctype html><html><body><div id="app">Original</div><p>Static B</p><script>const aux = "untouched"</script></body></html>'
  const registry = new DocumentRegistry({ drivers: [driver], createId: () => crypto.randomUUID(), bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('unused') } } })
  const session = await registry.create(driver.load(new TextEncoder().encode(original)), 'dynamic.html')
  const gateway = new DocumentToolGateway(registry, [driver], () => crypto.randomUUID())
  const target: Extract<ToolTarget, { kind: 'html-author-field' }> = { kind: 'html-author-field', authorKey: 'a', field: 'text',
    source: { from: original.indexOf('Original'), to: original.indexOf('Original') + 8 },
    record: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'div', index: 0, attributes: { id: 'app' } }], baseline: 'Original' }, overrides: {} } }
  const before = session.read()
  const contentOutput = prepareExecutionContentOutput(before, target)!
  expect(contentOutput.target).toEqual(target)
  expect(readEditableTargetContent(before.model, target)).toEqual({ text: 'Original', format: 'text' })
  expect(session.read().revision).toBe(0)
  await gateway.beginRun({ runId: 'html-ai', actor: 'agent', documents: [{ documentId: session.documentId, writable: [target] }], contentOutput })
  const handle = await gateway.issueTarget('html-ai', session.documentId, target)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve }).then(() => gateway.execute('html-ai', 'reply', {
    name: 'text.replace', input: { target: handle, content: 'AI </script> & "continued"' },
  }))
  const moved = patchHtmlAuthoringRecords(original.replace('Static B','Human static B'), {
    a: { ...target.record, overrides: { geometry: { translateX: 70, width: 260 } } },
  })
  expect(await session.execute({ documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision,
    operationId: 'human', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: moved } } }))
    .toMatchObject({ status: 'applied' })
  release()
  const result = await pending
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const current = session.read()
  if (current.model.kind !== 'text') throw new Error('Expected text')
  const edited = new JSDOM(current.model.source).window.document
  const element = edited.getElementById('app')!
  expect(element.textContent).toBe('AI </script> & "continued"')
  expect(element.style.width).toBe('260px')
  expect(element.style.translate).toContain('70px')
  expect(edited.querySelector('p')!.textContent).toBe('Human static B')
  expect(edited.querySelector('script')!.textContent).toBe('const aux = "untouched"')
  expect(driver.load(driver.serialize(current.model))).toEqual(current.model)
  const updated = mapHtmlAuthorFieldTarget(moved, current.model.source, mapHtmlAuthorFieldTarget(original, moved, target), true)
  const stale = await gateway.issueTarget('html-ai', session.documentId, updated)
  expect(await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
    operationId: 'human-same', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace',
      source: current.model.source.replace('AI ', 'Human ') } } })).toMatchObject({ status: 'applied' })
  expect(await gateway.execute('html-ai', 'stale', { name: 'text.replace', input: { target: stale, content: 'Stale AI' } })).toMatchObject({ kind: 'error', code: 'target-conflict' })
})

it('conflicts a delayed HTML reply after undo removes the human text edit', async () => {
  const driver = new TextDriver(), original = '<body><div id="app">Original</div></body>'
  const registry = new DocumentRegistry({ drivers: [driver], createId: () => crypto.randomUUID(), bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('unused') } } })
  const session = await registry.create(driver.load(new TextEncoder().encode(original)), 'undo-dynamic.html')
  const target: Extract<ToolTarget, { kind: 'html-author-field' }> = { kind: 'html-author-field', authorKey: 'a', field: 'text',
    record: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'div', index: 0, attributes: { id: 'app' } }], baseline: 'Original' },
      overrides: { text: 'Human prior', geometry: { translateX: 40 } } } }
  const before = session.read()
  expect(await session.execute({ documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision, operationId: 'human-text', actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: patchHtmlAuthoringRecords(original, { a: target.record }) } } })).toMatchObject({ status: 'applied' })
  const edited = session.read().model
  if (edited.kind !== 'text') throw new Error('Expected text')
  const changedTarget: typeof target = { ...target, record: { ...target.record,
    binding: { ...target.record.binding, baseline: 'Human prior' }, overrides: {} },
    source: { from: edited.source.indexOf('Human prior'), to: edited.source.indexOf('Human prior') + 11 } }
  const gateway = new DocumentToolGateway(registry, [driver], () => crypto.randomUUID())
  await gateway.beginRun({ runId: 'undo-ai', actor: 'agent', documents: [{ documentId: session.documentId, writable: [changedTarget] }] })
  const handle = await gateway.issueTarget('undo-ai', session.documentId, changedTarget), human = session.read()
  expect(await session.execute({ documentId: human.documentId, epoch: human.epoch, baseRevision: human.revision, operationId: 'undo-human', actor: 'human',
    mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  const undone = session.read()
  const initialTarget: typeof target = { ...target, record: { ...target.record, overrides: {} },
    source: { from: original.indexOf('Original'), to: original.indexOf('Original') + 8 } }
  expect(readEditableTargetContent(undone.model, initialTarget)).toEqual({ text: 'Original', format: 'text' })
  expect(await gateway.execute('undo-ai', 'stale-reply', { name: 'text.replace', input: { target: handle, content: 'AI stale' } }))
    .toMatchObject({ kind: 'error', code: 'target-conflict' })
  expect(session.read().revision).toBe(undone.revision)
  expect(session.read().model).toEqual(driver.load(new TextEncoder().encode(original)))
  // A fresh first edit remains legal and must not resurrect the undone geometry.
  await gateway.beginRun({ runId: 'fresh-ai', actor: 'agent', documents: [{ documentId: session.documentId, writable: [initialTarget] }] })
  const fresh = await gateway.issueTarget('fresh-ai', session.documentId, initialTarget)
  expect(await gateway.execute('fresh-ai', 'fresh-reply', { name: 'text.replace', input: { target: fresh, content: 'Fresh edit' } }))
    .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const current = session.read()
  if (current.model.kind !== 'text') throw new Error('Expected text')
  const app = new JSDOM(current.model.source).window.document.getElementById('app')!
  expect(app.textContent).toBe('Fresh edit')
  expect(app.style.translate).toBe('')
})

it('does not treat an ambiguous static sibling as the content of a dynamic scoped field', () => {
  const driver = new TextDriver(), source = '<body><p>Original</p><p>Static B</p><script>document.querySelector("p").dataset.itemId="one"</script></body>'
  const target: Extract<ToolTarget, { kind: 'html-author-field' }> = { kind: 'html-author-field', authorKey: 'a', field: 'text',
    record: { kind: 'text', scope: { 'dom:0:data-item-id': 'one' }, binding: { kind: 'dom',
      path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], baseline: 'Original' }, overrides: {} } }
  const model = driver.load(new TextEncoder().encode(source))
  expect(targetFootprint(driver.load(new TextEncoder().encode(source.replace('Static B', 'Human B'))), target)).toBe(targetFootprint(model, target))
  expect(targetFootprint(driver.load(new TextEncoder().encode(source.replace('="one"', '="two"'))), target)).not.toBe(targetFootprint(model, target))
})

it('keeps static HTML text and image attributes literal while mapping a concurrent edit before the exact field', async () => {
  const driver = new TextDriver(), source = '<!doctype html><html><body><header>B</header><p>same</p><p>same</p><img src="old.png"></body></html>'
  const registry = new DocumentRegistry({ drivers: [driver], createId: () => crypto.randomUUID(), bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('unused') } } })
  const session = await registry.create(driver.load(new TextEncoder().encode(source)), 'literal.html')
  const gateway = new DocumentToolGateway(registry, [driver], () => crypto.randomUUID())
  const from = source.lastIndexOf('same'), target: Extract<ToolTarget, { kind: 'html-author-field' }> = { kind: 'html-author-field', authorKey: 'selected-second', field: 'text',
    source: { from, to: from + 4 }, record: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 2 }], baseline: 'same' }, overrides: {} } }
  await gateway.beginRun({ runId: 'static', actor: 'agent', documents: [{ documentId: session.documentId, writable: [target] }] })
  const handle = await gateway.issueTarget('static', session.documentId, target), snapshot = session.read()
  expect(await session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, operationId: 'human-b', actor: 'human', baseRevision: snapshot.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: source.replace('<header>B</header>', '<header>Human longer B</header>') } } })).toMatchObject({ status: 'applied' })
  const content = 'show <img src=x> & "fun"'
  expect(await gateway.execute('static', 'literal-text', { name: 'text.replace', input: { target: handle, content } })).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  let current = session.read()
  if (current.model.kind !== 'text') throw new Error('Expected text')
  const dom = new JSDOM(current.model.source)
  expect([...dom.window.document.querySelectorAll('p')].map(node => node.textContent)).toEqual(['same', content])
  expect(dom.window.document.querySelectorAll('img')).toHaveLength(1)
  expect(dom.window.document.querySelector('header')?.textContent).toBe('Human longer B')
  expect(readHtmlAuthoringRecords(current.model.source)).toEqual({})
  const imageFrom = current.model.source.indexOf('old.png'), imageTarget: Extract<ToolTarget, { kind: 'html-author-field' }> = {
    kind: 'html-author-field', authorKey: 'image', field: 'src', source: { from: imageFrom, to: imageFrom + 7, quote: '"' },
    record: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 3 }], baseline: 'old.png' }, overrides: {} },
  }
  await gateway.beginRun({ runId: 'image', actor: 'agent', documents: [{ documentId: session.documentId, writable: [imageTarget] }] })
  const imageHandle = await gateway.issueTarget('image', session.documentId, imageTarget), value = 'photo "quoted" & path.png'
  expect(await gateway.execute('image', 'literal-image', { name: 'text.replace', input: { target: imageHandle, content: value } })).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  current = session.read()
  if (current.model.kind !== 'text') throw new Error('Expected text')
  const reopened = driver.load(driver.serialize(current.model))
  if (reopened.kind !== 'text') throw new Error('Expected text')
  const parsed = new JSDOM(reopened.source).window.document
  expect(parsed.querySelector('img')?.getAttribute('src')).toBe(value)
  expect(parsed.querySelector('img')?.attributes.length).toBe(1)
  expect(parsed.querySelectorAll('p')[1]?.textContent).toBe(content)
})

it('retains a first static drag while a source-field AI reply is in flight and keeps its continuation on that object', async () => {
  const driver = new TextDriver(), source = '<!doctype html><html><body><p>Original</p><p>B</p></body></html>'
  const registry = new DocumentRegistry({ drivers: [driver], createId: () => crypto.randomUUID(), bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('unused') } } })
  const session = await registry.create(driver.load(new TextEncoder().encode(source)), 'first-drag.html')
  const gateway = new DocumentToolGateway(registry, [driver], () => crypto.randomUUID()), from = source.indexOf('Original')
  const target: Extract<ToolTarget, { kind: 'html-author-field' }> = { kind: 'html-author-field', authorKey: 'a', field: 'text', source: { from, to: from + 8 },
    record: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], baseline: 'Original' }, overrides: {} } }
  await gateway.beginRun({ runId: 'static-drag', actor: 'agent', documents: [{ documentId: session.documentId, writable: [target] }] })
  const handle = await gateway.issueTarget('static-drag', session.documentId, target), snapshot = session.read()
  const geometry = { translateX: 40, translateY: 30, width: 250 }
  // Geometry is stored directly in the authored HTML.
  const moved = patchHtmlAuthoringRecords(source.replace('<p>Original', '<p data-cw-author-key="a">Original').replace('<p>B</p>', '<p>Human B</p>'), {
    a: { ...target.record, binding: { ...target.record.binding, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { 'data-cw-author-key': 'a' } }] }, overrides: { geometry } },
  })
  expect(await session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, operationId: 'human-first-drag', actor: 'human', baseRevision: snapshot.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: moved } } })).toMatchObject({ status: 'applied' })
  const result = await gateway.execute('static-drag', 'reply', { name: 'text.replace', input: { target: handle, content: 'AI <safe> & text' } })
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const current = session.read()
  if (current.model.kind !== 'text') throw new Error('Expected text')
  const first = new JSDOM(current.model.source).window.document.querySelector('p')!
  expect(first.style.translate).toBe('40px 30px')
  expect(first.style.width).toBe('250px')
  expect([...new JSDOM(current.model.source).window.document.querySelectorAll('p')].map(node => node.textContent)).toEqual(['AI <safe> & text', 'Human B'])
  const followed = mapHtmlAuthorFieldTarget(moved, current.model.source, mapHtmlAuthorFieldTarget(source, moved, target), true)
  expect(readEditableTargetContent(current.model, followed).text).toBe('AI <safe> & text')
  const fresh = await gateway.issueTarget('static-drag', session.documentId, followed)
  expect(await gateway.execute('static-drag', 'continue', { name: 'text.replace', input: { target: fresh, content: 'Continued' } })).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
})
