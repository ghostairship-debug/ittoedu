// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { applyProjectEditToSession, createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { independentHtmlPages } from '../../src/shared/html/independentHtmlSlides'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

const pages = '<section><h1>木</h1><button id="wood">1</button></section>' +
  '<section><h1>水</h1><button id="water">2</button></section>'

it('keeps sibling styles inside a leaf and preserves inter-leaf selectors in one document', () => {
  const css = '<style>h1 + button{color:red} h1:first-child{display:flex}</style>'
  expect(independentHtmlPages(css + pages)).toHaveLength(2)
  expect(independentHtmlPages(css.replace('h1 + button', 'section + section') + pages)).toBeUndefined()
  expect(independentHtmlPages(css.replace('h1:first-child', 'section:last-child') + pages)).toBeUndefined()
  expect(independentHtmlPages(css.replace('h1:first-child', 'main :first-child') + pages)).toBeUndefined()
})

it('preserves local listeners and shared, per-widget initialization without separating a coupled program', () => {
  const init = 'document.querySelectorAll("button").forEach(b=>b.addEventListener("click",()=>b.classList.toggle("on")))'
  const source = pages.replace('</section>', '<script>document.getElementById("wood").disabled=false</script></section>') +
    '<script src="init.js"></script>'
  const result = independentHtmlPages(source, ref => ref === 'init.js' ? init : undefined)!
  expect(result.map(p => p.title)).toEqual(['木', '水'])
  expect(result[0].html).toContain('getElementById("wood")')
  expect(result[1].html).not.toContain('getElementById')
  for (const p of result) expect(p.html).toContain('src="init.js"')
  expect(independentHtmlPages(source)).toBeUndefined()
  expect(independentHtmlPages(source.replace('("wood")', '("water")'), () => init)).toBeUndefined()
  expect(independentHtmlPages(source, () => init.replace('b=>', '(b,i)=>'))).toBeUndefined()
  const named = init.replace('document', 'const controls=document').replace('.forEach', ';controls.forEach')
  expect(independentHtmlPages(source, () => named)).toHaveLength(2)
  expect(independentHtmlPages(source, () => named.replace('b.classList.toggle("on")', 'b.textContent=controls.length'))).toBeUndefined()
  const action = pages.replace('<button', '<button onclick="toggle(this)"')
  expect(independentHtmlPages(action + '<script>function toggle(button){button.hidden=true}</script>')).toHaveLength(2)
  expect(independentHtmlPages(action + '<script>let n=0;function toggle(b){b.textContent=++n}</script>')).toBeUndefined()
  expect(independentHtmlPages(action.replace('toggle(this)', 'document.getElementById(\'water\').hidden=true'))).toBeUndefined()
  expect(independentHtmlPages(pages.replace('<section', '<section onclick="this.nextElementSibling.hidden=true"'))).toBeUndefined()
})

it('makes three interactive leaves independently editable and playable after copying, moving and deleting', async () => {
  const source = readFileSync('tests/fixtures/g20-m24/flow-sections.html', 'utf8')
  const fixture = await htmlGlxFixture(source)
  const opened = await fixture.desktop()
  const doc = fixture.host.registry.get(opened.documentId)
  const session = createGlxProjectSession(doc, { actor: 'human' })
  const original = session.snapshot().deck.pages
  expect(original).toHaveLength(3)
  const [a,b,c] = original
  const path = b.path.replace(/[^/]+$/, 'another.html')
  await applyProjectEditToSession(doc, { operationId: randomUUID(), expectedRevision: session.revision, operations: [
    { op: 'page.duplicate', pageId:b.id, newPageId:'twin', path },
    { op: 'page.move', pageId:'twin', index:3 },
    { op: 'page.remove', pageId:b.id },
  ] }, { actor: 'human' })
  const updated = session.snapshot()
  expect(updated.deck.pages.map(p => p.id)).toEqual([a.id,c.id,'twin'])
  updated.files[path] = String(updated.files[path]).replace('一次只改变一个条件', '只改变一项')
  await session.commit(updated, session.revision)
  const cold = await fixture.reopen(opened.documentId)
  expect(cold.deck.pages.map(p => p.id)).toEqual([a.id,c.id,'twin'])
  const reader = await fixture.offline(cold)
  for (const [i,id] of [a.id,c.id,'twin'].entries()) {
    if (i) await reader.getByRole('button', { name:'下一页', exact:true }).click()
    const leaf = reader.frameLocator('[data-page="' + id + '"] iframe')
    expect(await leaf.locator('section h1').innerText()).toBe([a.title,c.title,'比较：只改变一项'][i])
    await leaf.locator('.counter-widget button').click()
    expect(await leaf.locator('output').innerText()).toBe('本页计数：1')
  }
  await reader.getByRole('button', { name:'上一页', exact:true }).click()
  const middle = reader.frameLocator('[data-page="' + c.id + '"] iframe')
  expect(await middle.locator('output').innerText()).toBe('本页计数：1')
}, 15_000)
