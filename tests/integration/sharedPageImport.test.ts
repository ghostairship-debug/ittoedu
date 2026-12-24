// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { prepareGlxTransfer } from '../../src/core/v2/glxTransfer'
import { addGlxPage } from '../../src/main/workbench/glx/GlxInsert'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

const html = `<!doctype html><main>
  <section id="north"><h2>北岸</h2></section>
  <section id="south" hidden><h2>南岸</h2></section></main>
  <button onclick="go(at-1)">上一步</button><button onclick="go(at+1)">下一步</button>
  <script>let at=0;const slides=document.querySelectorAll("section")
  function go(i){at=i; slides.forEach((s,k)=>{s.hidden=k!==at})}</script>`

it.each(['desktop','workflow','inline'])('adopts a single original with real pages through %s', async mode => {
  const fixture = await htmlGlxFixture(html)
  const result = mode === 'desktop' ? await fixture.desktop() : await fixture.workflow(
    mode === 'inline' ? { content:html } : { from:'entry.html' })
  const original = modelToProjectData(result.model)
  const [a,b] = original.deck.pages
  expect(original.deck.pages.map(p => p.title)).toEqual(['北岸','南岸'])
  expect(a.view).toMatchObject({ group:a.id, index:0, kind:'program' })
  expect(b.view).toMatchObject({ group:a.id, index:1, kind:'program' })
  expect(b.id).not.toBe(a.id)
  expect(a.path).toBe(b.path)
  expect(Object.keys(original.files)).toEqual([a.path])
  expect(original.files[a.path]).toBe(html)
  expect((await fixture.reopen(result.documentId)).deck.pages).toEqual(original.deck.pages)
})

it('inserts the entire group as one undoable action and leaves the chosen original untouched', async () => {
  const f = await htmlGlxFixture(html)
  const { documentId, epoch } = await f.host.createGlx(createGlxModel({ title:'讲义' }))
  const session = f.host.registry.get(documentId)
  const before = modelToProjectData(session.read().model)
  const add = async () => addGlxPage(session, { epoch, baseRevision:session.readIdentity().revision,
    pageId:'start', filename:f.sourcePath, keepTogether:true }, f.host)
  const result = await add()
  const after = modelToProjectData(result.model)
  expect(after.deck.pages.map(p => p.title)).toEqual(['讲义','北岸','南岸'])
  const [,a,b] = after.deck.pages
  expect(a.view?.group).toBe(a.id)
  expect(b.view?.group).toBe(a.id)
  expect(after.manifest.entry).toBe(before.manifest.entry)
  expect((await session.execute({ documentId,epoch,operationId:'undo-import',actor:'human',
    baseRevision:result.revision, mutation:{ type:'undo' } })).status).toBe('applied')
  expect(modelToProjectData(session.read().model)).toEqual(before)
  await add()
  const twice = modelToProjectData((await add()).model)
  expect(twice.deck.pages).toHaveLength(5)
  expect(new Set(twice.deck.pages.slice(1).map(p => p.view!.group)).size).toBe(2)
  expect(new Set(twice.deck.pages.slice(1).map(p => p.path)).size).toBe(2)
  expect(await readFile(f.sourcePath, 'utf8')).toBe(html)
})

it('expands old single-page imports deterministically, without reassigning authored layers or states', async () => {
  const old = createGlxModel({ title:'旧稿', files:{ 'index.html':Buffer.from(html) } })
  const bytes = await createGlxBytes(old)
  const read = async () => modelToProjectData(await readGlxModel(bytes))
  const expanded = await read()
  expect(expanded.deck.pages.map(p => p.title)).toEqual(['北岸','南岸'])
  expect(expanded.deck.pages[0].id).toBe('start')
  expect((await read()).deck.pages).toEqual(expanded.deck.pages)
  expect(expanded.files['index.html']).toBe(html)
  old.resources.assets['.guoling/canvas.json'] = Buffer.from(JSON.stringify({
    blocks:[], cameras:[], states:[{ id:'mode', pageId:'start', name:'内容' }],
  }))
  const layered = modelToProjectData(await readGlxModel(await createGlxBytes(old)))
  expect(layered.deck.pages).toHaveLength(1)
  expect(layered.canvas.states[0].pageId).toBe('start')
})

it('keeps the selected source index and a separate program when transferring just the second view', async () => {
  const f = await htmlGlxFixture(html)
  const input = await f.desktop(), target = await f.desktop()
  const source = modelToProjectData(input.model)
  const session = createGlxProjectSession(f.host.registry.get(target.documentId), { actor:'human' })
  const second = source.deck.pages[1]
  const { next } = await prepareGlxTransfer(source, session.snapshot(), {
    source:{ documentId:input.documentId, epoch:input.epoch, baseRevision:input.revision, pageId:second.id, blockIds:[] },
    pages:[second.id], pageId:'start',
  }, 'incoming')
  const [first, received, last] = next.deck.pages
  expect(next.deck.pages).toHaveLength(3)
  expect(received.view?.index).toBe(1)
  expect(received.view?.group).not.toBe(first.view?.group)
  expect(last.view?.group).toBe(first.view?.group)
  expect(received.path).not.toBe(first.path)
  next.manifest.entry = received.path
  next.deck.entryPageId = received.id
  await session.commit(next, session.revision)
  const cold = await f.reopen(target.documentId)
  expect(cold.deck.pages[1].view).toEqual(received.view)
  const reader = await f.offline(cold)
  const subpage = reader.frameLocator('[data-page="' + received.id + '"] iframe')
  expect(await subpage.locator('#south:visible h2').innerText()).toBe('南岸')
}, 15_000)
