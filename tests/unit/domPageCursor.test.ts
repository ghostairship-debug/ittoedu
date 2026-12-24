// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { applyDOMPageEdit, inspectDOMPages } from '../../src/shared/html/htmlDOMPages'
import { domPageCursor } from '../../src/shared/html/domPageCursor'

const deck = `<main>
  <article class="slide active" data-title="篝火"></article>
  <article class="slide" data-title="海浪"></article>
  <article class="slide" data-title="星空"></article>
</main>
<button id="forward">继续</button><button id="first" onclick="jump(1)">去海边</button>
<output id="position">1 / 03</output><var>1 / 03</var>
<script>
const labels = ['火', /* 听 */ '水', '风',], views = Array.from(document.querySelectorAll('.slide'))
let active = 0
function jump(index) {
  active = Math.min(Math.max(index, 0), 2)
  views.forEach((item, k) => item.classList.toggle('active', active === k))
  document.getElementById('forward').disabled = active === 2
  document.getElementById('position').textContent = (active + 1) + ' / 03'
  window.sound = labels[active]
  window.progress = (active + 1) / 3
  if (active === 2) window.last = true
}
document.getElementById('forward').onclick = () => jump(active + 1)
function score(active) { return active === 2 }
jump(0)
</script>`

it('carries direct jumps and guarded content through resize, reorder and deletion, keeping navigation edges positional', () => {
  const initial = inspectDOMPages(deck)!.pages
  const copied = applyDOMPageEdit(deck, { kind:'duplicate', id:initial[0].id })!
  expect(copied).toContain('<output id="position">1 / 04</output><var>1 / 03</var>')
  const ids = inspectDOMPages(copied)!.pages.map(p => p.id)
  const moved = applyDOMPageEdit(copied, { kind:'order', ids:[ids[3],ids[1],ids[0],ids[2]] })!
  const pages = inspectDOMPages(moved)!.pages
  expect(pages[0].deleteIssue).toBeTruthy()
  expect(applyDOMPageEdit(moved, { kind:'delete', id:pages[3].id })).toBeUndefined()
  const removed = applyDOMPageEdit(moved, { kind:'delete', id:pages[2].id })!
  expect(removed).toContain('/* 听 */')
  expect(removed).toContain('function score(active) { return active === 2 }')
  const { window } = new JSDOM(removed, { runScripts:'dangerously' })
  try {
    const current = () => window.document.querySelector<HTMLElement>('.active')!.dataset.title
    const forward = window.document.querySelector<HTMLButtonElement>('#forward')!
    expect([current(), window.sound, window.last, forward.disabled]).toEqual(['星空','风',true,false])
    forward.click()
    expect([current(), window.progress]).toEqual(['篝火 副本', 2 / 3])
    window.document.querySelector<HTMLButtonElement>('#first')!.click()
    expect([current(), window.sound, forward.disabled, window.progress]).toEqual(['海浪','水',true,1])
    window.jump(30)
    expect(window.document.querySelector('#position')!.textContent).toBe('3 / 03')
  } finally { window.close() }
})

it('rewrites a destination constant at the call only and refuses to reindex an unrelated data shape', () => {
  const linked = deck.replace('jump(1)', 'jump(coast)').replace('const labels', 'const coast=1; const labels')
  const first = inspectDOMPages(linked)!.pages[0]
  const copy = applyDOMPageEdit(linked, { kind:'duplicate', id:first.id })!
  expect(copy).toContain('onclick="jump(2)"')
  expect(copy).toContain('const coast=1;')
  const ambiguous = linked.replace("'火', /* 听 */ '水', '风',", "'早', '晚'")
  const pages = inspectDOMPages(ambiguous)!
  expect(pages.orderIssue).toBeTruthy()
  expect(applyDOMPageEdit(ambiguous,{kind:'duplicate',id:pages.pages[0].id})).toBeUndefined()
})

it('does not use the cursor of an unrelated collection or a locally defined clamp', () => {
  expect(domPageCursor(deck,3,'.answer')).toBeUndefined()
  expect(domPageCursor(deck.replace('active === k','k === 0'),3,'.slide')).toBeUndefined()
  expect(domPageCursor(deck.replace('let active','const Math = {}; let active'),3,'.slide')).toBeUndefined()
})
