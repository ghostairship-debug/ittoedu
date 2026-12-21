// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { readWorkspaceProgramSource } from '../../src/main/workbench/workspaceLinks'
import { prepareGlxReader } from '../../src/main/workbench/glx/GlxDelivery'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { patchHtmlAuthoringRecords, refreshHtmlAuthoringConsumer, type HtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { mergeCoeditHtml } from '../../src/shared/html/v2/coeditThreeWayMerge'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

const page = '<!doctype html><html><body><h1 id="title">路线</h1></body></html>'
const title = (text: string, color = 'red'): HtmlAuthoringRecords => ({
  title: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'h1', index: 0, attributes: { id: 'title' } }], baseline: '路线' },
    overrides: { text, style: { color, 'font-size': '20px' } } },
})

// Only this input reproduces the metadata of a previously saved HTML file.
// Its replacement and the reader must use the actual source.
function previous(html: string, records: HtmlAuthoringRecords) {
  return html.replace('</body>', '<script id="cw-html-authoring-records" type="application/json">' +
    JSON.stringify({ version: 1, records }) + '</script></body>')
}

async function fixture(html: string) {
  const root = await mkdtemp(join(tmpdir(), 'inherited-html-'))
  const host = new DocumentHostService(join(root, 'host')), cold = new DocumentHostService(join(root, 'cold'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const filename = join(root, '路线.glx')
  const initial = createGlxModel({ title: '路线', files: { 'index.html': Buffer.from(html) } })
  await writeFile(filename, await createGlxBytes(initial))
  const { documentId } = await host.open(filename)
  const port = createGlxProjectSession(host.registry.get(documentId), { actor: 'human' })
  const current = () => port.snapshot().files['index.html'] as string
  const replace = async (next: string) => {
    const data = port.snapshot()
    data.files['index.html'] = next
    await port.commit(data, port.revision)
  }
  const reopen = async () => {
    await host.internalAPI.save(documentId)
    await closeTestDocuments(host)
    const snapshot = await cold.open(filename)
    return { snapshot, live: cold.registry.get(snapshot.documentId),
      html: modelToProjectData(snapshot.model).files['index.html'] as string }
  }
  return { root, current, replace, reopen }
}

it('refreshes an authored workbook.json from its actual sibling, never an identically named value in page text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-sibling-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const files = new WorkspaceFiles(), { workspaceId } = await files.registerRoot(root)
  const path = '投票.html', request = { action: 'program' as const, path, includeOriginal: true as const }
  await writeFile(join(root, path), '<script>fetch("./workbook.json").then(r=>r.json())</script>')
  const versions = new Set<string>()
  for (const value of [73, 81, 96]) {
    const external = JSON.stringify({ name: '场次', cells: { A1: value } })
    await writeFile(join(root, 'workbook.json'), external)
    const captured = await readWorkspaceProgramSource(files, workspaceId, request)
    expect(captured.paths).toEqual(['workbook.json'])
    const sibling = captured.original?.files.find(file => file.path === 'workbook.json')
    expect(new TextDecoder().decode(sibling?.bytes)).toBe(external)
    versions.add(captured.version)
  }
  expect(versions.size).toBe(3)
  await writeFile(join(root, path), '<p>workbook.json</p>')
  expect((await readWorkspaceProgramSource(files, workspaceId, request)).paths).toEqual([])
})

it('removes an inherited title on the editable page and keeps the original in the reopened reader', async () => {
  const f = await fixture(previous(page, title('春季线路')))
  expect(refreshHtmlAuthoringConsumer(f.current())).toContain('春季线路')
  await f.replace(patchHtmlAuthoringRecords(f.current(), {}))
  const { snapshot, live, html } = await f.reopen()
  expect(html).toBe(page)
  const { bytes } = await prepareGlxReader(live, snapshot, { profile: 'safe' })
  const file = join(f.root, '读者.html')
  await writeFile(file, bytes)
  const browser = await launchTestChromium()
  try {
    const view = await browser.newPage()
    await view.context().setOffline(true)
    await view.goto(pathToFileURL(file).href)
    expect(await view.locator('#title').textContent({ timeout: 5000 })).toBe('路线')
  } finally { await browser.close() }
})

it('merges inherited title and color with local size, and retains the hand-edited heading on conflict', async () => {
  const base = refreshHtmlAuthoringConsumer(previous(page, title('春季线路')))
  const f = await fixture(base)
  const human = base.replace('20px', '32px')
  const ai = refreshHtmlAuthoringConsumer(previous(page, title('新线路', 'blue')))
  const combined = mergeCoeditHtml({ base, human, ai })
  expect(combined.status).toBe('merged')
  const doc = new JSDOM(combined.html)
  try {
    const heading = doc.window.document.querySelector('h1')!
    expect(heading.textContent).toBe('新线路')
    expect(heading.style.fontSize).toBe('32px')
    expect(heading.style.color).toBe('blue')
  } finally { doc.window.close() }
  const manual = combined.html.replace('新线路', '工程手改')
  await f.replace(manual)
  const changed = mergeCoeditHtml({ base: combined.html, human: f.current(), ai: combined.html.replace('新线路', '外部再次修改') })
  expect(changed).toMatchObject({ status: 'conflict', retainedHuman: manual })
  expect((await f.reopen()).html).toBe(manual)
})

it('materializes the adopted inline image without rebinding another occurrence of the same bytes', async () => {
  const url = (color: string) => 'data:image/svg+xml;base64,' +
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect fill="${color}"/></svg>`).toString('base64')
  const record = (color: string): HtmlAuthoringRecords => ({
    cover: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 0 }], baseline: url('black') },
      overrides: { src: url(color) } },
  })
  const original = `<html><body><img src="${url('black')}"><img src="${url('black')}"></body></html>`
  const f = await fixture(previous(original, record('red')))
  await f.replace(patchHtmlAuthoringRecords(f.current(), record('blue')))
  const { html } = await f.reopen()
  expect(html).toBe(original.replace(url('black'), url('blue')))
  expect(html).not.toContain('cw-html-authoring')
})
