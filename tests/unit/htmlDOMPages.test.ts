// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { applyDOMPageEdit, inspectDOMPages } from '../../src/shared/html/htmlDOMPages'
import { applyProgramRouteEdit, inspectProgramRoutes } from '../../src/shared/html/programRoutes'
import { revealSlides } from '../../src/shared/html/v2/glxRevealSlides'
import { liveStyles, readHtmlTextOverrides, writeHtmlTextOverrides, writeLiveStyle } from '../../src/shared/html/liveEdit'

describe('structural edits on authored pages', () => {
  it('duplicates source, ID-bound form controls, links, CSS and local SVG without cloning assets', () => {
    const html = '<style>#result{color:red}</style><main><section><h1>Start</h1></section>' +
      '<section id="try" aria-labelledby="question"><h2 id="question">Try</h2><label for="answer">Answer</label>' +
      '<input type="radio" name="choice" id="answer"><button onclick="document.getElementById(\'result\').innerText=42">Run</button>' +
      '<output id="result"></output><svg><path id="own"/><use href="#own" fill="url(#own)"/></svg>' +
      '<a href="#try">Repeat</a><a href="file.html#try">External</a><img src="shared.png"></section>' +
      '<section id="try-copy">Finish</section></main>'
    const inspected = inspectDOMPages(html)!
    expect(inspected.pages.map(page => page.title)).toEqual(['Start','Try','Finish'])
    expect(inspectDOMPages(html,['Start','Finish','Try'])).toBeUndefined()
    expect(applyDOMPageEdit(html,{ kind:'order', ids:inspected.pages.map(() => inspected.pages[0].id) })).toBeUndefined()
    const source = applyDOMPageEdit(html,{ kind:'duplicate', id:inspected.pages[1].id })!
    const { window } = new JSDOM(source, { runScripts:'dangerously' })
    try {
      const copy = window.document.querySelector('#try-copy-2')!
      expect(copy.getAttribute('aria-labelledby')).toBe('question-copy')
      expect(copy.querySelector('label')!.control).toBe(copy.querySelector('input'))
      expect(copy.querySelector('input')!.name).not.toBe('choice')
      expect(copy.querySelector('use')!.getAttribute('href')).toBe('#own-copy')
      expect(copy.querySelector('use')!.getAttribute('fill')).toBe('url(#own-copy)')
      expect([...copy.querySelectorAll('a')].map(a => a.getAttribute('href'))).toEqual(['#try-copy-2','file.html#try'])
      expect(copy.querySelector('img')!.getAttribute('src')).toBe('shared.png')
      copy.querySelector('button')!.click()
      expect(copy.querySelector('output')!.innerText).toBe(42)
      expect(window.document.querySelector('output')!.innerText).toBeUndefined()
      expect(window.getComputedStyle(copy.querySelector('output')!).color).toBe('rgb(255, 0, 0)')
    } finally { window.close() }
    const after = inspectDOMPages(source)!
    expect(after.pages).toHaveLength(4)
    const removed = applyDOMPageEdit(source,{ kind:'delete', id:after.pages[2].id })!
    expect(removed).not.toContain('question-copy')
    expect(inspectDOMPages(removed)!.pages).toHaveLength(3)
  })

  it('protects external destinations and does not present sections inside templates as author pages', () => {
    const source = '<a href="#three">End</a><main><section><h2>One</h2><template><section>Template</section></template></section>' +
      '<section><button id="meter"></button></section><section id="three">Three</section></main>' +
      '<script>let counter=0;document.getElementById("meter").onclick=()=>counter++</script>'
    const { pages } = inspectDOMPages(source)!
    expect(pages.length).toBe(3)
    expect(pages[1].copyId).toBeUndefined()
    expect(pages[2].copyId).toBeDefined()
    for (const i of [1,2]) {
      expect(pages[i].deleteIssue).toBeDefined()
      expect(applyDOMPageEdit(source,{ kind:'delete', id:pages[i].id })).toBeUndefined()
    }
  })

  it('rebinds direct listeners, shares a computed caption once and removes only its owned statements', () => {
    const source = '<main><section>Start</section><section><input id="n" value="4">' +
      '<button id="plus">+</button><output id="info"></output></section></main>' +
      '<script>const byId=id=>document.getElementById(id);let runs=0;' +
      'byId("info").textContent="Calls "+ ++runs;' +
      'byId("plus").addEventListener("click",()=>{document.querySelector("#n").value++});' +
      'byId("n").oninput=function(){byId("info").textContent=this.value};</script>'
    const copy = applyDOMPageEdit(source,{ kind:'duplicate', id:inspectDOMPages(source)!.pages[1].id })!
    const { window } = new JSDOM(copy, { runScripts:'dangerously' })
    try {
      const { document } = window
      const input = document.querySelector<HTMLInputElement>('#n-copy')!
      expect(document.getElementById('info-copy')!.textContent).toBe('Calls 1')
      document.getElementById('plus-copy')!.click()
      expect(input.value).toBe('5')
      expect(document.querySelector('input')!.value).toBe('4')
      input.dispatchEvent(new window.Event('input'))
      expect(document.getElementById('info-copy')!.textContent).toBe('5')
      expect(document.getElementById('info')!.textContent).toBe('Calls 1')
    } finally { window.close() }
    for (const index of [1,2]) {
      const removed = applyDOMPageEdit(copy,{ kind:'delete', id:inspectDOMPages(copy)!.pages[index].id })!
      const { window } = new JSDOM(removed, { runScripts:'dangerously' })
      try {
        window.document.querySelector('button')!.click()
        expect(window.document.querySelector('input')!.value).toBe('5')
        expect(window.document.querySelector('output')!.textContent).toBe('Calls 1')
      } finally { window.close() }
    }
  })

  it('permits copying the last surviving slide and keeps the only startup cursor active', () => {
    const source = '<main><section class="slide active">First</section><section class="slide">Second</section></main>' +
      '<script>const nodes=document.querySelectorAll(".slide");let current=0;' +
      'function go(n){nodes[current].classList.remove("active");current=n;nodes[current].classList.add("active")}' +
      'function advance(){go(current+1)}</script>'
    const last = applyProgramRouteEdit(source,{ kind:'delete', id:inspectProgramRoutes(source)!.pages[0].id })!
    const one = inspectProgramRoutes(last)!
    expect(one.pages).toHaveLength(1)
    expect(one.pages[0].deleteIssue).toBeDefined()
    const restored = applyProgramRouteEdit(last,{ kind:'duplicate', id:one.pages[0].id })!
    const { window } = new JSDOM(restored, { runScripts:'dangerously' })
    try {
      expect(window.document.querySelectorAll('.active')).toHaveLength(1)
      window.eval('advance()')
      expect(window.document.querySelector('.active')).toBe(window.document.querySelector('section:last-child'))
    } finally { window.close() }
  })

  it.each([
    ['hidden', 'page.hidden=i!==pos', ':not([hidden])'],
    ['aria-hidden="true"', 'page.setAttribute("aria-hidden",String(i!==pos))', ':not([aria-hidden=true])'],
    ['style="display:none"', 'page.style.display=i===pos?"grid":"none"', ':not([style*="none"])'],
  ])('restores the inactive state of a newly copied last page for %s', (off,render,visible) => {
    const html = '<main><section>First</section><section ' + off + '>Second</section></main>' +
      '<script>let pos=0;function show(n){pos=n;document.querySelectorAll("section").forEach((page,i)=>{' +
      render + '})}function advance(){show(pos+1)}</script>'
    const last = applyProgramRouteEdit(html,{ kind:'delete', id:inspectProgramRoutes(html)!.pages[0].id })!
    const copy = applyProgramRouteEdit(last,{ kind:'duplicate', id:inspectProgramRoutes(last)!.pages[0].id })!
    const { window } = new JSDOM(copy,{ runScripts:'dangerously' })
    try {
      const shown = () => [...window.document.querySelectorAll('section' + visible)]
      expect(shown()).toEqual([window.document.querySelector('section:first-child')])
      window.eval('advance()')
      expect(shown()).toEqual([window.document.querySelector('section:last-child')])
    } finally { window.close() }
  })

  it('keeps manual ID and positional overrides on their own pages after duplication, reorder and removal', () => {
    const source = '<body><main><section><p>row</p></section><section><p id="local">word</p></section></main></body>'
    const start = writeLiveStyle(writeHtmlTextOverrides(source, [
      { selector:'section:nth-child(1) > p', index:0, before:'row', after:'edited row' },
      { selector:'#local', index:0, before:'word', after:'edited word' },
    ]),{ selector:'#local' },{ color:'teal' })
    const copy = applyDOMPageEdit(start,{kind:'duplicate', id:inspectDOMPages(start)!.pages[1].id})!
    expect(Array.from(liveStyles(copy).keys())).toEqual(['#local','#local-copy'])
    const moved = applyDOMPageEdit(copy,{kind:'order', ids:inspectDOMPages(copy)!.pages.map(row => row.id).reverse()})!
    const after = applyDOMPageEdit(moved,{kind:'delete', id:inspectDOMPages(moved)!.pages[1].id})!
    expect(Array.from(liveStyles(after).keys())).toEqual(['#local-copy'])
    expect(readHtmlTextOverrides(after).map(row => row.selector)).toEqual(['section:nth-child(2) > p','#local-copy'])
  })

  it('keeps a positional program cursor in the visible slot when a page moves or is removed', () => {
    const source = '<main><section class="frame"><h2>One</h2></section><!-- retained --><section class="frame" hidden><h2>Two</h2></section>' +
      '<section class="frame" hidden><h2>Three</h2></section></main><button id="next">Next</button><script>' +
      'let current=0;const slides=Array.from(document.querySelectorAll("section.frame"));' +
      'function pick(i){if(i>=slides.length)return;current=i;slides.forEach((s,n)=>s.hidden=n!==current)}' +
      'document.getElementById("next").onclick=()=>pick(current+1)</script>'
    const order = inspectProgramRoutes(source)!.pages.map(page => page.id).reverse()
    const moved = applyProgramRouteEdit(source,{ kind:'order', ids:order })!
    const doubled = applyProgramRouteEdit(moved,{ kind:'duplicate', id:inspectProgramRoutes(moved)!.pages[0].id })!
    const removed = applyProgramRouteEdit(doubled,{ kind:'delete', id:inspectProgramRoutes(doubled)!.pages[0].id })!
    expect(removed).toContain('<!-- retained -->')
    const { window } = new JSDOM(removed,{ runScripts:'dangerously' })
    try {
      for (const title of ['Three','Two','One']) {
        expect([...window.document.querySelectorAll('section:not([hidden])')].map(s => s.textContent)).toEqual([title])
        window.document.querySelector('button')!.click()
      }
    } finally { window.close() }
  })

  it('keeps Reveal stacks and hidden leaves, retargeting ordinal hashes to the same content', () => {
    const source = '<a href="#/1/1/2">Go</a><div class="reveal"><div class="slides"><section>A</section>' +
      '<section data-visibility="hidden">H</section><section><section>B</section><section>C</section></section></div></div>'
    const titles = (html:string) => {
      const { window } = new JSDOM(html)
      try { return revealSlides(window.document).map(page => page.title) } finally { window.close() }
    }
    const { pages } = inspectDOMPages(source,titles(source))!
    expect(pages[2].deleteIssue).toBeDefined()
    const after = applyDOMPageEdit(source,{ kind:'order', ids:pages.map(p => p.id).reverse() })!
    expect(titles(after)).toEqual(['C','B','A'])
    expect(after).toContain('href="#/0/0/2"')
    expect(after).toContain('data-visibility="hidden">H')
    const copy = applyDOMPageEdit(after, { kind:'duplicate', id:inspectDOMPages(after)!.pages[2].id })!
    expect(titles(copy)).toEqual(['C','B','A','A'])
    let text = copy
    for (let n=0; n<3; n++) text = applyDOMPageEdit(text,{ kind:'delete', id:inspectDOMPages(text)!.pages[1].id })!
    expect(titles(text)).toEqual(['C'])
    expect(inspectDOMPages(text)!.pages[0].deleteIssue).toBeDefined()
  })
})
