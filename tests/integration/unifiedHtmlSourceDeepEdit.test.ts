// @vitest-environment node
import { legacyHtml } from '../helpers/legacyHtml'
import { expectMountedParagraphImage } from '../helpers/htmlParagraphLayout'
import { afterEach, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import type { HtmlPreviewEditContext } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import type { HtmlSourceEditCommand } from '../../src/shared/html/sourceEditCommands'
import { inspectHtmlSource, flattenHtmlSourceNodes } from '../../src/shared/html/htmlSourceStructure'
import { applyHtmlSourceEdit, prepareHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'
import { analyzeHtmlAuthoringRecords, HTML_AUTHORING_DATA_ID, patchHtmlAuthoringRecords, refreshHtmlAuthoringConsumer, updateHtmlParagraphLayout, type HtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })

it('edits ordinary two-column HTML through its document writer and retains scope, structure and live data after save/reopen', async () => {
  const source = await fs.readFile(path.resolve('tests/fixtures/html-source-edit/two-column.html'), 'utf8')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-html-deep-')); roots.push(root)
  const filename = path.join(root, 'garden.html'); await fs.writeFile(filename, source)
  const host = new DocumentHostService(path.join(root, 'journal'))
  let snapshot = await host.open(filename)
  if (snapshot.binding.kind !== 'file') throw new Error('file binding required')
  const lease = { leaseId: 'lease', loadId: 'load', documentId: snapshot.documentId, epoch: snapshot.epoch,
    revision: snapshot.revision, bindingVersion: snapshot.binding.bindingVersion, url: 'preview://test' }
  const service = new HtmlSourceEditService({ readDocument: id => host.internalAPI.read(id),
    execute: operation => host.internalAPI.dispatch(operation), withFileAccess: work => host.fileCoordinator.withFileAccess(work) })
  let op = 0
  const apply = async (make: (source: string) => HtmlSourceEditCommand) => {
    const context: HtmlPreviewEditContext = { lease, tabId: 'tab', snapshot, bindingPath: filename,
      rootRealPath: root, entryRealPath: filename }
    if (snapshot.model.kind !== 'text') throw new Error('text model')
    const result = await service.editSource({ type: 'html-preview.edit-source', operationId: `edit-${op++}`,
      documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
      bindingVersion: lease.bindingVersion, leaseId: lease.leaseId, loadId: lease.loadId,
      command: make(snapshot.model.source) }, context)
    expect(result).toMatchObject({ status: 'applied', reload: true })
    snapshot = await host.internalAPI.read(snapshot.documentId)
  }
  await apply(current => {
    const rule = inspectHtmlSource(current).rules.find(rule => rule.selector === 'main' && rule.context.length === 0)!
    return { type: 'stylesheet', target: rule.address, patch: { 'grid-template-columns': '2fr 1fr' } }
  })
  await apply(current => {
    const rule = inspectHtmlSource(current).rules.find(rule => rule.selector === '.card' && rule.context.length === 0)!
    return { type: 'stylesheet', target: rule.address, patch: { background: '#fff8e6' } }
  })
  await apply(current => {
    const nodes = flattenHtmlSourceNodes(inspectHtmlSource(current).roots)
    return { type: 'style', target: nodes.find(node => node.attributes.id === 'right')!.address!, patch: { padding: '32px' } }
  })
  await apply(current => {
    const nodes = flattenHtmlSourceNodes(inspectHtmlSource(current).roots)
    return { type: 'move', target: nodes.find(node => node.attributes.id === 'right')!.address!,
      parent: nodes.find(node => node.attributes.id === 'garden')!.address!, index: 0 }
  })
  await apply(current => ({ type: 'data', target: inspectHtmlSource(current).data[0]!.address,
    path: ['title'], value: '十四天观察计划' }))
  await host.saveToPath(snapshot.documentId)
  const reopened = await new DocumentHostService(path.join(root, 'reopen')).open(filename)
  expect(reopened.dirty).toBe(false)
  if (reopened.model.kind !== 'text') throw new Error('text model')
  const reopenedSource = reopened.model.source
  const structure = inspectHtmlSource(reopenedSource)
  const nodes = flattenHtmlSourceNodes(structure.roots)
  const garden = nodes.find(node => node.attributes.id === 'garden')!
  expect(garden.children.map(node => node.attributes.id)).toEqual(['right', 'left'])
  expect(structure.rules.find(rule => rule.selector === 'main' && !rule.context.length)?.declarations).toContain('grid-template-columns: 2fr 1fr')
  expect(structure.rules.find(rule => rule.selector === 'main' && rule.context.length)?.declarations).toContain('grid-template-columns:1fr')
  expect(nodes.find(node => node.attributes.id === 'left')?.attributes.style).toBeUndefined()
  expect(nodes.find(node => node.attributes.id === 'right')?.attributes.style).toContain('padding: 32px')
  expect(structure.rules.find(rule => rule.selector === '.card' && !rule.context.length)?.declarations).toContain('background: #fff8e6')
  const executable = source.slice(source.lastIndexOf('<script>'), source.lastIndexOf('</script>') + '</script>'.length)
  expect(reopenedSource).toContain(executable)
  const dom = new JSDOM(reopenedSource, { runScripts: 'dangerously' })
  expect(dom.window.document.querySelector('#live-title')?.textContent).toBe('十四天观察计划')
  expect(dom.window.getComputedStyle(dom.window.document.querySelector('#left')!).backgroundColor).toBe('rgb(255, 248, 230)')
  expect(dom.window.getComputedStyle(dom.window.document.querySelector('#right')!).padding).toBe('32px')
  dom.window.document.querySelector<HTMLButtonElement>('#next-day')!.click()
  expect(dom.window.document.querySelector('#days')?.textContent).toBe('1')
  dom.window.close()
})

it('keeps hand edits in source but out of the program data list and its whole-JSON write path', () => {
  const records: HtmlAuthoringRecords = { title: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'h1', index: 0 }],
    textIndex: 0, baseline: 'Original' }, overrides: { text: 'Human title' } } }
  const page = legacyHtml('<h1>Original</h1>', records)
  const source = page + '<script id="prices" type="application/json">{"price":3}</script>'
  const { roots, data } = inspectHtmlSource(source)
  const metadata = flattenHtmlSourceNodes(roots).find(node => node.attributes.id === HTML_AUTHORING_DATA_ID)!
  expect(metadata.sourceOnly).toBe(true)
  expect(data.map(entry => entry.name)).toEqual(['prices'])
  expect(prepareHtmlSourceEdit(source, { type: 'data', target: { kind: 'data', ...metadata.contentSpan! },
    path: [], value: { version: 1, records: {} } })).toMatchObject({ ok: false, reason: 'not-editable' })
  expect(source.slice(data[0]!.address.from, data[0]!.address.to)).toBe('{"price":3}')
  const edit = prepareHtmlSourceEdit(source, { type: 'data', target: data[0]!.address, path: [], value: { price: 8 } })
  if (!edit.ok) throw new Error(edit.message)
  expect(inspectHtmlSource(edit.source).data[0]!.value).toEqual({ price: 8 })
  expect(analyzeHtmlAuthoringRecords(edit.source).authoringRecords).toEqual(records)
})

it('preserves a standalone business script with the same id and keeps damaged author data under source control', () => {
  const source = `<script type="application/json" id="${HTML_AUTHORING_DATA_ID}">{"price":3}</script>`
  const analysis = analyzeHtmlAuthoringRecords(source)
  expect(analysis.source).toBe(source)
  expect(analysis.authoringRecords).toEqual({})
  const data = inspectHtmlSource(source).data[0]!
  const edit = prepareHtmlSourceEdit(source, { type: 'data', target: data.address, path: [], value: { price: 8 } })
  expect(edit.ok && analyzeHtmlAuthoringRecords(edit.source).source).toBe(source.replace('"price":3', '"price":8'))
  expect(patchHtmlAuthoringRecords(source, {})).toBe(source)
  const centered = source + '<p><img style="--flow-bilateral:1"></p>'
  const placed = updateHtmlParagraphLayout(centered)
  expectMountedParagraphImage(placed)
  expect(analyzeHtmlAuthoringRecords(placed).source).toBe(centered)
  expect(inspectHtmlSource(placed).data[0]?.value).toEqual({ price: 3 })
  expect(refreshHtmlAuthoringConsumer(placed)).toBe(placed)
  expect(updateHtmlParagraphLayout(placed)).toBe(placed)
  for (const damaged of [source + '<style id="cw-html-authoring-consumer"></style>', source.replace('"price":3', '"version":1,"records":null')]) {
    expect(inspectHtmlSource(damaged).data).toEqual([])
    expect(() => analyzeHtmlAuthoringRecords(damaged).authoringRecords).toThrow('作者数据区格式不完整')
  }
})

it('changes only real attribute/text spans and keeps an unknown program under source ownership', () => {
  const source = '<!doctype html><html><body><div id="a" class=\'card\' title="A &amp; B">前文 <b>重点</b> 后文</div><script>document.body.append(document.createTextNode("dynamic"))</script></body></html>'
  const nodes = flattenHtmlSourceNodes(inspectHtmlSource(source).roots)
  const target = nodes.find(node => node.attributes.id === 'a')!
  const attributes = applyHtmlSourceEdit(source, { type: 'attributes', target: target.address!, patch: { class: 'card chosen', title: null } })
  expect(attributes.ok).toBe(true)
  if (!attributes.ok) return
  expect(attributes.source).toContain("class='card chosen'")
  expect(attributes.source).not.toContain('title=')
  const text = nodes.find(node => node.kind === 'text' && node.value === '前文 ')!
  const edited = applyHtmlSourceEdit(source, { type: 'text', target: text.address!, text: '长文 & <内容> ' })
  expect(edited.ok && edited.source).toContain('长文 &amp; &lt;内容&gt; <b>重点</b> 后文')
  const executable = nodes.find(node => node.name === 'script')!
  expect(executable.sourceOnly).toBe(true)
  expect(inspectHtmlSource(source).data).toHaveLength(0)
  expect(applyHtmlSourceEdit(source, { type: 'text', target: executable.address!, text: 'static' })).toMatchObject({ ok: false, reason: 'not-editable' })
  const crlf = '<div>第一行\r\n第二行</div>\r\n'
  const crlfText = flattenHtmlSourceNodes(inspectHtmlSource(crlf).roots).find(node => node.kind === 'text')!
  const lineEdit = applyHtmlSourceEdit(crlf, { type: 'text', target: crlfText.address!, text: '新第一行\n新第二行' })
  expect(lineEdit.ok && lineEdit.source).toBe('<div>新第一行\r\n新第二行</div>\r\n')
})

it('retains CSS values with strings and data URLs and targets a nested media rule without expanding scope', () => {
  const source = '<style>.card { --info:"a;b"; background:url("data:image/svg+xml;a;b"); padding:8px; } @media (max-width:600px) { .card { padding:4px; } }</style><div class="card">A</div><div class="card">B</div>'
  const rules = inspectHtmlSource(source).rules
  const result = applyHtmlSourceEdit(source, { type: 'stylesheet', target: rules[1]!.address, patch: { padding: '12px' } })
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(inspectHtmlSource(result.source).rules[0]!.declarations).toBe(rules[0]!.declarations)
  expect(inspectHtmlSource(result.source).rules[1]!.context).toEqual(['@media (max-width:600px)'])
  expect(inspectHtmlSource(result.source).rules[1]!.declarations).toContain('padding: 12px')
})
