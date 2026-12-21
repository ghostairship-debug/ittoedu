// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { editorHit, fieldAt } from '../../src/renderer/glx/glxSourceEditing'
import { inspectHtmlSource } from '../../src/shared/html/htmlSourceStructure'
import { applyDirectEdit } from '../../src/shared/html/v2/directEditFacade'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

const path = 'pages/show.html'
const original = `<!doctype html><body><main></main><script>
  document.querySelector('main').innerHTML = '<p class="event">May 17 / East</p>'
</script></body>`
const saved = 'May 17 / South', revised = 'May 18 / South', final = 'May 18 / North'
const preview = (data: ProjectData, editing = false) =>
  renderGlxSource(data, path, { editing, mediaUrl: url => url, renderOffice: async () => '' })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'glx-program-text-'))
  const host = new DocumentHostService(join(root, 'active')), cold = new DocumentHostService(join(root, 'cold'))
  const runId = randomUUID()
  onTestFinished(async () => {
    await host.tools.stop(runId)
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
  })
  const edit = applyDirectEdit(original, {
    kind: 'text', hit: { tag: 'p', className: 'event', rawText: 'May 17 / East' },
  }, saved)
  expect(edit.status).toBe('applied')
  const { documentId } = await host.createGlx(createGlxModel({ title: '日程', files: { [path]: Buffer.from(edit.source) } }))
  const human = createGlxProjectSession(host.registry.get(documentId), { actor: 'human' })
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  const call = (name: string, input: object) => host.tools.execute(runId, randomUUID(), {
    name, input: { source: 'project', ...input },
  })
  async function lookup(query: string) {
    const result = await call('file.grep', { path: 'pages', query })
    if (result.kind !== 'read') throw new Error(JSON.stringify(result))
    const { matches } = result.data as { matches: { path: string; version: string; range: { from: number; to: number } }[] }
    expect(matches).toMatchObject([{ path, version: expect.any(String) }])
    const { range, version } = matches[0]!
    expect((human.snapshot().files[path] as string).slice(range.from, range.to)).toBe(query)
    return { range, expectedVersion: version }
  }
  const patch = (oldText: string, newText: string, location = {}) =>
    call('file.patch', { path, oldText, newText, ...location })
  async function reopen() {
    const file = join(root, '日程.glx')
    await host.saveGlx(documentId, file)
    await closeTestDocuments(host)
    const reopened = modelToProjectData((await cold.open(file)).model)
    const source = reopened.files[path] as string
    expect(source).toBe(original.replace('May 17 / East', final))
    expect(replayScriptBytes(source)).toBe(0)
    const reader = await preview(reopened)
    expect(replayScriptBytes(reader)).toBe(0)
    const { window } = new JSDOM(reader, { runScripts: 'dangerously' })
    try { expect(window.document.querySelector('p.event')?.textContent).toBe(final) }
    finally { window.close() }
  }
  return { human, lookup, patch, reopen }
}

it('finds the revised label in the GLX directory and edits the real preview hit through a cold reopen', async () => {
  const { human, lookup, patch, reopen } = await fixture()
  expect(await patch('17', '18', await lookup('17'))).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const { range } = await lookup(revised)
  const project = human.snapshot(), revision = human.revision
  const source = project.files[path] as string
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3500)
  const body = await preview(project, true)
  await page.route('https://glx.invalid/show', route => route.fulfill({ body, contentType: 'text/html; charset=utf-8' }))
  await page.setContent('<iframe sandbox="allow-scripts" width="600" height="300" src="https://glx.invalid/show"></iframe>')
  const label = page.frameLocator('iframe').locator('p.event')
  expect(await label.textContent()).toBe(revised)
  const point = await label.evaluate(p => {
    const box = p.getBoundingClientRect()
    return { x: (box.left + 10) / innerWidth, y: (box.top + box.height / 2) / innerHeight }
  })
  const hit = editorHit.parse(await page.evaluate(point => new Promise(resolve => {
    const target = document.querySelector('iframe')!.contentWindow!
    addEventListener('message', event => {
      if (event.source === target && event.data?.type === 'glx.edit.hit') resolve(event.data)
    })
    target.postMessage({ type: 'glx.edit.activate', request: 1, ...point }, '*')
  }), point))
  expect(hit.text).toBe(revised)
  const field = fieldAt(source, inspectHtmlSource(source), hit, [])
  expect(field).toMatchObject({ ...range, value: revised })
  project.files[path] = field!.replace(final)
  await human.commit(project, revision)
  await lookup(final)
  await reopen()
})

it('applies an independent saved directory edit while unmounted and refuses a competing date change', async () => {
  const { human, lookup, patch, reopen } = await fixture()
  await lookup(saved)
  const date = await lookup('17'), location = await lookup('South')
  expect(await patch('17', '18', date)).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const revision = human.revision
  expect(await patch('17', '19', date)).toMatchObject({ kind: 'error', code: 'version-conflict' })
  expect(await patch('17', '19', { range: date.range })).toMatchObject({ kind: 'error', code: 'patch-conflict' })
  expect(human.revision).toBe(revision)
  await lookup(revised)
  // Only the exact saved substring remains valid. Do not replace the entire stale label.
  expect(await patch('South', 'North', { range: location.range })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  await reopen()
})
