// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { HtmlAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { extractHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

const code = `const places=[{id:"n",title:"北街",note:"路口"},{id:"s",title:"路口",note:"南街"}]
let n=0
function draw(){document.querySelector("h2").textContent=places[n].title}
document.getElementById("next").onclick=()=>{n=(n+1)%places.length;draw()}
draw()`
const title: HtmlAuthorFieldTarget = { kind: 'html-author-field', authorKey: 'sign', field: 'text',
  record: { kind: 'text', binding: { kind: 'dom', baseline: '路口', textIndex: 0,
    path: [{ tag: 'body', index: 1 }, { tag: 'h2', index: 0 }] }, overrides: {} } }

function page(script: string, module: boolean, moved = false) {
  const source = '<html><body><h2></h2><button id="next">走</button>'
    + (module ? '<script type="module" src="scripts/places.js"></script>' : '<script>' + script + '</script>') + '</body></html>'
  return { kind: 'text' as const,
    source: moved ? source.replace('<h2>', '<h2 style="translate: 36px 0px;">') : source,
    resources: { assets: { ...(module && { 'scripts/places.js': new TextEncoder().encode(script) }) }, components: {} } }
}

async function fixture(script: string, module: boolean, scope: 'document' | 'field' | 'file' = 'document') {
  const driver = new TextDriver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('no disk write expected') } } })
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  const session = scope === 'file'
    ? await registry.open({ kind: 'file', path: 'index.html', version: null, bindingVersion: 1 }, async () => page(script, module))
    : await registry.create(page(script, module), '街区.html')
  const { documentId, epoch } = session.read()
  await gateway.beginRun({ runId: 'edit', actor: 'agent', documents: [{ documentId, writable: scope === 'field' ? [title] : [{ kind: 'document' }] }] })
  const target = await gateway.issueTarget('edit', documentId, title)
  const human = (next?: string, moved = false) => {
    const change = next === undefined ? undefined : page(next, module, moved)
    return session.execute({ documentId, epoch, baseRevision: session.read().revision, actor: 'human', operationId: randomUUID(),
      mutation: change ? { type: 'command', command: { type: 'markdown.replace', source: change.source, resources: change.resources } }
        : { type: 'undo' } })
  }
  const replace = (content: string) => gateway.execute('edit', randomUUID(), { name: 'text.replace', input: { target, content } })
  return { session, replace, human }
}

it('edits one dynamic label on an ordinary page, keeping the other stop live on redraw', async () => {
  const { session, replace, human } = await fixture(code, false)
  expect(await replace('南桥 & 河畔')).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const { model, undoDepth } = session.read()
  expect(undoDepth).toBe(1)
  expect(model).toEqual(page(code.replace('title:"路口"', 'title:"南桥 & 河畔"'), false))
  if (model.kind !== 'text') throw new Error('Expected HTML')
  const { window } = new JSDOM(model.source, { runScripts: 'dangerously' })
  try {
    const label = window.document.querySelector('h2')!, next = window.document.querySelector('button')!
    expect(label.textContent).toBe('北街')
    next.click()
    expect(label.textContent).toBe('南桥 & 河畔')
    next.click()
    expect(label.textContent).toBe('北街')
  } finally { window.close() }
  await human()
  expect(session.read()).toMatchObject({ undoDepth: 0, model: page(code, false) })
})

it.each([false, true])('edits the actual selected record and keeps unsaved work through undo (module=%s)', async module => {
  const { session, replace, human } = await fixture(code, module)
  const local = code.replace('note:"南街"', 'note:"手改南街"')
  expect(await human(local, true)).toMatchObject({ status: 'applied' })
  const before = session.read()
  for (const value of ['南桥 & 河畔', '南桥']) {
    const result = await replace(value)
    expect(result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    const { model } = session.read()
    if (model.kind !== 'text') throw new Error('Expected HTML')
    const expected = page(local.replace('title:"路口"', 'title:"' + value + '"'), module, true)
    const { source, authoringRecords } = extractHtmlAuthoringRecords(model.source)
    expect(source).toBe(expected.source)
    expect(model.resources).toEqual(expected.resources)
    expect(authoringRecords).toEqual({})
    expect(source).toContain('<h2 style="translate: 36px 0px;">')
  }
  expect(session.read().undoDepth).toBe(3)
  await human()
  await human()
  expect(session.read()).toMatchObject({ dirty: true, undoDepth: 1, model: before.model })
})

it.each(['conflict', 'redirect', 'ambiguous', 'field', 'file'] as const)('does not redirect a dynamic label or overwrite its display (%s)', async mode => {
  const { session, replace, human } = await fixture(mode === 'ambiguous' ? code.replace('北街', '路口') : code,
    true, mode === 'field' || mode === 'file' ? mode : 'document')
  if (mode === 'conflict') await human(code.replace('title:"路口"', 'title:"手改"'))
  if (mode === 'redirect') await human(code.replace('title:"路口"', 'title:"手改"').replace('北街', '路口'))
  const before = session.read()
  const error = mode === 'field' ? 'not-authorized' : mode === 'file' ? 'invalid-target'
    : mode === 'ambiguous' ? 'invalid-operation' : 'target-conflict'
  expect(await replace('南桥')).toMatchObject({ kind: 'error', code: error })
  expect(session.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth, model: before.model })
})

it.each(['h2', 'button'])('rechecks the selected field after a hand-written helper starts repainting %s', async selector => {
  const { session, replace, human } = await fixture(code, true)
  const local = code + '\nconst find = selector => document.querySelector(selector);find("' + selector + '").textContent="路口"'
  expect(await human(local)).toMatchObject({ status: 'applied' })
  const result = await replace('南桥')
  if (selector === 'h2') {
    expect(result).toMatchObject({ kind: 'error', code: 'target-conflict' })
    expect(session.read()).toMatchObject({ undoDepth: 1, model: page(local, true) })
  } else {
    expect(result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(session.read()).toMatchObject({ undoDepth: 2, model: page(local.replace('title:"路口"', 'title:"南桥"'), true) })
  }
})
