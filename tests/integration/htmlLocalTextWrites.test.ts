// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { liveField, readHtmlTextOverrides, writeHtmlTextOverrides } from '../../src/shared/html/liveEdit'
import { liveTarget } from '../../src/shared/html/liveTarget'
import { reconcileHtmlRewrite } from '../../src/shared/html/htmlRewrite'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { programSession } from '../helpers/glxProgramSession'

const page = 'index.html'
const template = '<!doctype html><body><main></main><script>' +
  'const cards = [{id:"a"},{id:"b"}];' +
  'window.paint=()=>document.querySelector("main").innerHTML=cards.map(item=>' +
  '`<article data-id="${item.id}"><span class="hint">Morning / East</span></article>`).join("");paint()' +
  '</script></body>'
const selector = 'article[data-id="b"] > .hint'
const reordered = template.replace('{id:"a"},{id:"b"}', '{id:"b"},{id:"a"}')
const local = 'Morning / South'
function open(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window
}
function edited() {
  const node = open(template).document.querySelector(selector)!
  const field = liveField(template, liveTarget(node, node.firstChild))!
  expect(field.override).toBe(true)
  return field.replace(local)
}
const labels = (html: string) => Array.from(open(html).document.querySelectorAll('.hint'), element => element.textContent)

it.each(['open', 'disk'])('retains a live human change across a whole author rewrite and a disjoint patch (%s)', async location => {
  const h = await glxOfficeSession({})
  const path = join(h.root, page)
  await writeFile(path, location === 'open' ? template : edited())
  const opened = location === 'open' ? await h.host.open(path) : undefined
  const context = { runId: randomUUID(), workspaceRoot: h.root, permission: 'workspace' as const }
  await h.host.tools.beginRun({ runId: context.runId, actor: 'agent',
    documents: opened ? [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }] : [],
    fileAccess: { workspaceRoot: h.root, permission: 'workspace' } })
  try {
    const run = (name: 'file.write' | 'file.patch' | 'file.read', input: object) =>
      h.host.agentFiles.execute(context, name, { path, ...input }, randomUUID())
    await run('file.read', { view: 'author' })
    if (opened) {
      const { documentId, epoch, revision } = opened
      await h.host.registry.get(documentId).execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: edited() } } })
      await h.host.agentFiles.execute({ ...context, sourceBasis: () => revision }, 'file.write',
        { path, mode: 'replace', content: reordered }, randomUUID())
    } else await run('file.write', { mode: 'replace', content: reordered })
    const source = async () => opened ? (h.host.registry.get(opened.documentId).read().model as { source: string }).source
      : readFile(path, 'utf8')
    expect(readHtmlTextOverrides(await source())).toEqual(readHtmlTextOverrides(edited()))
    expect(labels(await source())).toEqual([local, 'Morning / East'])
    await run('file.read', { view: 'author' })
    await run('file.patch', { oldText: 'Morning / East', newText: 'Evening / East' })
    const result = await source()
    expect(labels(result)).toEqual(['Evening / South', 'Evening / East'])
    expect(readHtmlTextOverrides(result)).toMatchObject([{ selector, before: 'Evening / East', after: 'Evening / South' }])
    if (opened) expect(h.host.registry.get(opened.documentId).read().undoDepth).toBe(3)
  } finally { await h.host.tools.stop(context.runId) }
})

it('GLX file.write and file.patch return a usable version for merged source and preserve it after saving', async () => {
  const h = await programSession({ [page]: edited() })
  const initial = await h.file('read', { path: page })
  const first = await h.file('write', { path: page, mode: 'replace', expectedVersion: initial.version,
    content: reordered })
  expect(readHtmlTextOverrides(h.snapshot().files[page] as string)).toEqual(readHtmlTextOverrides(edited()))
  expect(labels(h.snapshot().files[page] as string)).toEqual([local, 'Morning / East'])
  const next = await h.file('patch', { path: page, oldText: 'Morning / East', newText: 'Evening / East', expectedVersion: first.version })
  expect(next.version).toBe((await h.file('read', { path: page })).version)
  expect(labels((await h.save()).files[page] as string)).toEqual(['Evening / South', 'Evening / East'])
})

it('merges against the latest GLX hand edit even if the AI read an older value and omits the reader', async () => {
  const first = edited()
  const h = await programSession({ [page]: first })
  const initial = await h.file('read', { path: page })
  const latest = first.replace(local, 'Morning / West').replace('<main>', '<main class="mine">')
  await h.author(page, first, latest)
  await h.file('write', { path: page, mode: 'replace', expectedVersion: initial.version,
    content: reordered.replace('Morning / East', 'Evening / East') })
  const result = h.snapshot().files[page] as string
  expect(result).toContain('<main class="mine">')
  expect(labels(result)).toEqual(['Evening / West', 'Evening / East'])
})

it('retains an exact runtime key check when dynamic ordering obscures static membership', () => {
  const reversed = reconcileHtmlRewrite(edited(), template.replace('paint()', 'cards.reverse();paint()')).source
  expect(labels(reversed)).toEqual([local, 'Morning / East'])
})

it('ignores a retargeted reader in a raw AI rewrite and retires a duplicated record key', () => {
  const first = edited()
  const [row] = readHtmlTextOverrides(first)
  const stale = writeHtmlTextOverrides(template, [{ ...row, selector: selector.replace('"b"', '"a"') }])
  expect(labels(reconcileHtmlRewrite(first, stale).source)).toEqual(['Morning / East', local])
  const duplicate = reconcileHtmlRewrite(first, template.replace('id:"a"', 'id:"b"')).source
  expect(readHtmlTextOverrides(duplicate)).toMatchObject([{ selector, detached: true }])
})

it('drops only the absorbed row, preserves unrelated guards, and never reassigns an obsolete record', () => {
  const other = { selector: '.slot', index: 0, before: '一', after: '二', guard: { up: 1, path: [0], text: '北' } }
  const first = writeHtmlTextOverrides(template, [...readHtmlTextOverrides(edited()), other])
  const conflict = reconcileHtmlRewrite(first, template.replace('Morning / East', 'Morning / West'))
  expect(conflict.notice).toContain('冲突')
  expect(readHtmlTextOverrides(conflict.source)).toMatchObject([{ detached: true, selector, after: local }, other])
  const absorbed = reconcileHtmlRewrite(first, template.replace('Morning / East', local)).source
  expect(readHtmlTextOverrides(absorbed)).toMatchObject([other])
  const removed = reconcileHtmlRewrite(first, template.replace('id:"b"', 'id:"c"')).source
  expect(labels(removed)).toEqual(['Morning / East', 'Morning / East'])
  expect(readHtmlTextOverrides(removed)).toMatchObject([{ detached: true, selector, after: local }, other])
  const reused = reconcileHtmlRewrite(removed, template).source
  expect(labels(reused)).toEqual(['Morning / East', 'Morning / East'])
})

it('does not treat replacement text in a sibling or an ambiguous reused id as an absorbed hand edit', () => {
  const staticPage = '<p id="owner">Old</p><p id="other">Old</p>'
  const row = { selector: '#owner', index: 0, before: 'Old', after: 'Hand' }
  const first = writeHtmlTextOverrides(staticPage, [row])
  const retained = reconcileHtmlRewrite(first, staticPage.replace('other">Old', 'other">Hand')).source
  expect(readHtmlTextOverrides(retained)).toMatchObject([row])
  const absorbed = reconcileHtmlRewrite(retained, staticPage.replace('owner">Old', 'owner">Hand')).source
  expect(absorbed).not.toContain('gl-live-')
  const duplicate = reconcileHtmlRewrite(first, staticPage.replace('other', 'owner')).source
  expect(readHtmlTextOverrides(duplicate)).toMatchObject([{ ...row, detached: true }])
  const removed = reconcileHtmlRewrite(first, first.replace('<p id="owner">Old</p>', '')).source
  expect(readHtmlTextOverrides(removed)).toMatchObject([{ ...row, detached: true }])
})
