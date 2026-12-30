// @vitest-environment node
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { createDraftHtmlPreviewResources } from '../../src/main/workbench/htmlPreview/htmlPreviewResources'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('maps only the files available in an untitled draft', async () => {
  const draft = createDraftHtmlPreviewResources()
  const source = `<script>import('../unavailable.csv');import('./list.csv?v=3')</script>`
  await draft.collect(source, {
    documentId: 'doc', epoch: 'epoch', revision: 1, binding: { kind: 'untitled', suggestedName: '新建.html' },
    model: { kind: 'text', source, resources: { assets: { 'list.csv': new TextEncoder().encode('code\\n003') }, components: {} } },
    dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0,
  })
  expect(draft.csvImports()).toEqual(['list.csv?v=3'])
})

it.each([false, true])('keeps a versioned table import from a classic script in preview and delivery (also static %s)', async mixed => {
  const load = `import('${mixed ? '../' : './'}data/值.csv?v=1').then(({default: rows}) => {
    document.querySelector('output').textContent = [rows[0].code, rows[0].total, rows === window.list].join('/')
  })`
  const html = `<!doctype html><output>待载入</output>` + (mixed
    ? `<script src="./scripts/open.js" defer></script>
       <script type="module">import rows from "./data/值.csv?v=1";window.list=rows</script>`
    : `<script>${load}</script>`)
  const f = await htmlGlxFixture(html)
  const { host } = f
  await fs.mkdir(f.file('data'))
  const original = 'code,total\n002,5'
  await fs.writeFile(f.file('data/值.csv'), original)
  if (mixed) {
    await fs.mkdir(f.file('scripts'))
    await fs.writeFile(f.file('scripts/open.js'), `window.addEventListener('load', () => ${load})`)
  }
  const { documentId, epoch, revision, binding } = await host.open(f.sourcePath)
  if (binding.kind !== 'file') throw new Error('Expected file')
  const owner = { processId: 4, frameToken: 'main', documentToken: 'active' }
  const policy = new PreviewNetworkPolicy()
  policy.activateDocument(owner)
  const preview = new HtmlPreviewService({
    readDocument: id => host.registry.get(id).drain(),
    readOpenedSource: file => host.readOpenedSource(file),
    readCapturedHtmlPreviewSources: (id, html, root) => host.readCapturedHtmlPreviewSources(id, html, root),
    networkPolicy: policy, networkOwner: () => owner, currentMainFrame: () => ({ ...owner, webContentsId: 7 }),
    registerFrameEntry: () => () => {},
  })
  onTestFinished(() => preview.dispose())
  const lease = await preview.open({ type: 'html-preview.open', documentId, epoch, tabId: 'tab', expectedBindingVersion: binding.bindingVersion })
  const get = (path = '') => preview.handleProtocolRequest(new Request(new URL(path, lease.url)))
  const body = await (await get()).text()
  const map = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(body)![1])
  const url = new URL('./data/值.csv?v=1', lease.url).href
  const site = new URL('/data/值.csv?v=1', lease.url).href
  expect(Object.keys(map.imports)).toEqual([url, site])
  expect(map.imports[site]).toBe(map.imports[url])
  const module = await get(map.imports[url])
  expect(module.headers.get('content-type')).toMatch(/^text\/javascript/)
  expect(await module.text()).toContain('002')
  expect(await (await get(url)).text()).toBe(original)
  const capture = await host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision, bindingVersion: binding.bindingVersion })
  const standalone = join(f.root, 'show.html')
  await fs.writeFile(standalone, await preparePortableHtml(capture))
  const project = await f.reopen((await f.workflow({ from: 'entry.html' })).documentId)
  const page = await f.offline(project)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  for (const file of [undefined, standalone]) {
    if (file) await page.goto(pathToFileURL(file).href)
    await page.waitForFunction(() => document.querySelector('output')?.textContent !== '待载入', undefined, { timeout: 2_000 })
      .catch(() => { throw new Error('未装配数据 ' + errors.join('、')) })
    expect(await page.locator('output').textContent()).toBe('002/5/' + mixed)
  }
  expect(await fs.readFile(f.sourcePath, 'utf8')).toBe(html)
  expect(await fs.readFile(f.file('data/值.csv'), 'utf8')).toBe(original)
})
