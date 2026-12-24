// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, expect, it } from 'vitest'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { createDocumentJournal, readDocumentFileVersion } from '../../src/main/workbench/documentJournal'
import type { HtmlPreviewEditContext } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { decorateHtmlFrameAuthoring } from '../../src/shared/html/htmlFrameAuthoring'
import { createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { createNestedDomAuthoring } from '../../src/shared/html/preview/nestedAuthoringDom'

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) await fs.rm(folder, { recursive: true, force: true })
})

async function open(source: string, child: string, relative = 'pages/card.html', draft = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-frame-'))
  folders.push(root)
  const filename = path.join(root, 'index.html'), external = path.join(root, relative)
  await fs.mkdir(path.dirname(external), { recursive: true })
  await fs.writeFile(filename, source)
  await fs.writeFile(external, child)
  const identity = { documentId: randomUUID(), epoch: randomUUID(), leaseId: 'lease', loadId: 'load', bindingVersion: draft ? 0 : 1 }
  const driver = new TextDriver()
  const model = driver.load(await fs.readFile(filename))
  model.resources.assets[relative] = new TextEncoder().encode(child)
  const session = await DocumentSession.create({ documentId: identity.documentId, epoch: identity.epoch,
    model, binding: draft ? { kind: 'untitled', suggestedName: 'index.html' }
      : { kind: 'file', path: filename, version: await readDocumentFileVersion(filename, 'text'), bindingVersion: 1 }, saved: !draft },
  driver, createDocumentJournal({ directory: path.join(root, 'journal') }))
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() },
    execute: operation => session.execute(operation), withFileAccess: work => work() })
  function current() {
    const { model } = session.read()
    if (model.kind !== 'text') throw new Error('expected HTML')
    return model.source
  }
  async function edit(route: string, value: string, before = child, selector = 'button', refs?: string[]) {
    const snapshot = session.read(), revision = snapshot.revision
    const context: HtmlPreviewEditContext = { lease: { ...identity, revision, url: 'https://preview.invalid' },
      tabId: 'tab', entryRealPath: filename, rootRealPath: root, bindingPath: draft ? '' : filename,
      snapshot, frameSources: { [relative]: { base: relative, html: child } } }
    const page = new JSDOM(before, { url: 'https://preview.invalid/', pretendToBeVisual: true })
    const scope = { ...(route && { 'html:frame': route }), ...(refs && { 'html:sources': JSON.stringify(refs) }) }
    const dom = createDomAuthoring(page.window.document.documentElement, { records: () => ({}), scope })
    const { authorKey, record } = dom.describe(page.window.document.querySelector(selector)!.firstChild!)!
    dom.dispose()
    page.window.close()
    const target = { handle: 'button', kind: 'text' as const, rawText: record.binding.baseline,
      sectionOrder: null, scriptCreated: !!route,
      domPath: [{ name: 'html', index: 0 }, ...record.binding.path.map(step => ({ name: step.tag, index: step.index }))],
      attributeName: null, rect: { x: 0, y: 0, width: 100, height: 20 }, authoring: { authorKey, record } }
    await service.resolveTarget({ type: 'html-preview.resolve-target', leaseId: identity.leaseId, loadId: identity.loadId,
      revision, targets: [target] }, context)
    return service.edit({ ...identity, type: 'html-preview.edit', operationId: randomUUID(), baseRevision: revision,
      target: target.handle, change: { kind: 'text', value } }, context)
  }
  const history = (type: 'undo' | 'redo') => session.execute({ documentId: identity.documentId, epoch: identity.epoch,
    operationId: randomUUID(), actor: 'human', baseRevision: session.read().revision, mutation: { type } })
  return { current, session, filename, external, edit, history }
}

it('edits the coffee journey child in its saved parent, undoes, saves and edits the reopened srcdoc', async () => {
  const base = path.resolve('docs/creative-production/works/coffee-journey/design/v05')
  const source = await fs.readFile(path.join(base, 'index.html'), 'utf8')
  const child = await fs.readFile(path.join(base, 'u03.html'), 'utf8')
  const { current, session, edit, history, filename, external } = await open(source, child, 'u03.html')
  const parent = JSDOM.fragment(source)
  const target = 'iframe[src="u03.html"]'
  const parts: string[] = []
  const page = new JSDOM(source)
  for (let node: Element | null = page.window.document.querySelector(target); node; node = node.parentElement) {
    const container = node.parentElement ?? page.window.document
    parts.unshift(node.localName + ':' + [...container.children].indexOf(node))
  }
  page.window.close()
  const route = '/' + parts.join('/') + '@u03.html'
  expect(await edit(route, 'Look again', child, '.compare-close', ['u03.html'])).toMatchObject({ status: 'applied' })
  expect(session.read().undoDepth).toBe(1)
  const changed = current()
  expect(changed).not.toContain('cw-html-frame-')
  expect(JSDOM.fragment(changed).querySelector<HTMLIFrameElement>(target)!.srcdoc).toContain('Look again')
  await history('undo')
  expect(current()).toBe(source)
  await history('redo')
  await session.save()
  const saved = await fs.readFile(filename, 'utf8')
  expect(saved).toBe(changed)
  expect(await fs.readFile(external, 'utf8')).toBe(child)
  const inline = JSDOM.fragment(saved).querySelector<HTMLIFrameElement>(target)!.srcdoc
  const reopened = await open(saved, child, 'u03.html')
  const ordinal = [...parent.querySelectorAll('iframe')].indexOf(parent.querySelector(target)!)
  expect(await reopened.edit('/srcdoc:' + ordinal, '再次观察', inline, '.compare-close', [])).toMatchObject({ status: 'applied' })
  expect(JSDOM.fragment(reopened.current()).querySelector<HTMLIFrameElement>(target)!.srcdoc).toContain('再次观察')
})

it.each([false, true])('keeps local scope, relative assets and consecutive edits when the same file is used twice (draft=%s)', async draft => {
  const child = '<head><base href="../static/"></head><body><button>same</button><img src="icon.png"></body>'
  const source = '<button>same</button><iframe src="pages/card.html"></iframe><iframe id="right" src="./pages/card.html?item=2"></iframe>'
  const { current, session, edit, external } = await open(source, child, 'pages/card.html', draft)
  const route = '/id:right@pages/card.html?item=2'
  expect(await edit(route, 'first')).toMatchObject({ status: 'applied' })
  expect(await edit(route, 'second & <3', child.replace('same', 'first'))).toMatchObject({ status: 'applied' })
  const result = JSDOM.fragment(current())
  expect(result.querySelector('button')!.textContent).toBe('same')
  expect(result.querySelector('iframe')!.srcdoc).toBe('')
  const inline = JSDOM.fragment(result.querySelector<HTMLIFrameElement>('#right')!.srcdoc)
  expect(inline.querySelector('button')!.textContent).toBe('second & <3')
  expect(inline.querySelector('base')!.getAttribute('href')).toBe('static/')
  expect(inline.querySelector('img')!.getAttribute('src')).toBe('icon.png')
  expect(await fs.readFile(external, 'utf8')).toBe(child)
  expect(new TextDecoder().decode(session.read().model.resources.assets['pages/card.html'])).toBe(child)
})

it('uses the source position after a script moves identical unlabelled frames before the hit', async () => {
  const child = '<button>same</button>'
  const source = '<iframe src="pages/card.html" title="A"></iframe><iframe src="pages/card.html" title="B"></iframe>'
  const { edit, current } = await open(source, child)
  const { window } = new JSDOM(decorateHtmlFrameAuthoring(source, '// preview'),
    { url: 'https://preview.invalid/index.html', pretendToBeVisual: true })
  const selected = window.document.querySelector<HTMLIFrameElement>('[title=B]')!
  window.document.body.prepend(selected)
  const page = selected.contentDocument!
  page.open(); page.write(child); page.close()
  const adapter = createNestedDomAuthoring(window.document.documentElement, createDomAuthoring, { records: () => ({}) })
  const route = adapter.describe(page.querySelector('button')!.firstChild!)!.record.scope!['html:frame']!
  adapter.dispose()
  window.close()
  expect(await edit(route, 'changed')).toMatchObject({ status: 'applied' })
  const result = JSDOM.fragment(current())
  expect(result.querySelector<HTMLIFrameElement>('[title=A]')!.srcdoc).toBe('')
  expect(result.querySelector<HTMLIFrameElement>('[title=B]')!.srcdoc).toContain('changed')
  expect(current()).not.toContain('data-cw-frame-key')
})

it('resolves the parent base and preserves the query and fragment of the selected child', async () => {
  const source = '<base href="pages/"><iframe name="card" src="card.html?i=1&amp;lang=zh#step"></iframe>'
  const child = '<button>same</button><link href="theme.css" rel="stylesheet">'
  const { edit, current } = await open(source, child)
  expect(await edit('/name:card@card.html?i=1&lang=zh#step', 'changed')).toMatchObject({ status: 'applied' })
  const inline = JSDOM.fragment(JSDOM.fragment(current()).querySelector('iframe')!.srcdoc)
  expect(inline.querySelector('base')!.getAttribute('href')).toBe('card.html?i=1&lang=zh#step')
  expect(inline.querySelector('link')!.getAttribute('href')).toBe('theme.css')
})

it('keeps an unshared draft child in the resource map alongside an unrelated frame', async () => {
  const child = '<button>same</button>'
  const source = '<iframe id="card" src="pages/card.html"></iframe><iframe src="other/card.html"></iframe>'
  const { current, edit, session } = await open(source, child, 'pages/card.html', true)
  expect(await edit('/id:card@pages/card.html', 'changed')).toMatchObject({ status: 'applied' })
  expect(current()).toBe(source)
  expect(new TextDecoder().decode(session.read().model.resources.assets['pages/card.html'])).toContain('changed')
})

it('does not redirect a stale or ambiguous child address to its parent, peer or another origin', async () => {
  const child = '<button>same</button>'
  const source = child + '<iframe id="card" src="pages/card.html"></iframe><iframe id="peer" src="other/card.html"></iframe>'
    + '<iframe id="remote" src="https://example.com/pages/card.html"></iframe>'
  const { current, edit, session, external } = await open(source, child)
  expect(await edit('', 'wrong', child, 'button', ['pages/card.html'])).toMatchObject({ status: 'rejected' })
  expect(await edit('/id:peer@pages/card.html', 'wrong')).toMatchObject({ status: 'rejected' })
  expect(await edit('/id:remote@pages/card.html', 'wrong')).toMatchObject({ status: 'rejected' })
  await fs.writeFile(external, child + '<p>手工修改</p>')
  expect(await edit('/id:card@pages/card.html', 'stale')).toMatchObject({ status: 'rejected', reason: 'source-changed' })
  expect(session.read().undoDepth).toBe(0)
  expect(current()).toBe(source)
  expect(await fs.readFile(external, 'utf8')).toContain('手工修改')
})
