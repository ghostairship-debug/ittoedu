// @vitest-environment node
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import type { Browser } from 'playwright'
import { sharedPageBridge } from '../../src/shared/html/v2/sharedPageBridge'
import { launchTestChromium } from '../helpers/launchTestChromium'

let browser: Browser
beforeAll(async () => { browser = await launchTestChromium() })
afterAll(async () => browser?.close())

async function mount(source: string, kind: Parameters<typeof sharedPageBridge>[1], count?: number) {
  const page = await browser.newPage({ offline:true })
  onTestFinished(() => page.close())
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const bridge = sharedPageBridge(source,kind,count ? Array(count).fill(undefined) : undefined)
  await page.route('https://bridge.test/',route=>route.fulfill({contentType:'text/html',
    body:'<iframe sandbox="allow-scripts"></iframe>'}))
  await page.goto('https://bridge.test/')
  await page.evaluate(html => new Promise<void>(resolve => {
    const frame = document.querySelector('iframe')!
    addEventListener('message',event => {
      if (event.source === frame.contentWindow && event.data?.type === 'glx.view.changed') {
        const { index,relative } = event.data
        document.body.dataset.events = (document.body.dataset.events ?? '') + index + '/' + (relative ?? '-') + ','
      }
    })
    frame.onload = () => resolve()
    frame.srcdoc = html
  }), '<!doctype html><script>'+bridge.script+'</script>'+bridge.source)
  const send = (index?: number, relative?: number) => page.evaluate(message => new Promise(resolve => {
    const channel = new MessageChannel()
    channel.port1.onmessage = event => { resolve(event.data); channel.port1.close() }
    document.querySelector('iframe')!.contentWindow!.postMessage(message,'*',[channel.port2])
  }),{type:index === undefined ? 'glx.view.current' : 'glx.view.show',index,relative})
  const events = () => page.locator('body').getAttribute('data-events')
  return { frame:page.frameLocator('iframe'),send,events,errors }
}

it('runs a real guarded slide handler once for a relative turn and distinguishes fixed links',async () => {
  const {frame,send,events,errors} = await mount(`
    <style>.slide:not(.active){display:none}</style>
    <section class="slide active">A</section><section class="slide">B</section><section class="slide">C</section>
    <input type="checkbox"><button id="ahead">Advance</button><button id="direct">Jump</button>
    <button id="back">Back</button><output></output>
    <script>
      let at=0, calls=0, answers=0
      function draw(n) {
        at=Math.max(0,Math.min(2,n))
        document.querySelectorAll('.slide').forEach((s,i)=>s.classList.toggle('active', i===at))
        document.querySelector('output').textContent=String(++calls)
      }
      document.querySelector('#ahead').onclick=()=>{
        if (!document.querySelector('input').checked) { document.querySelector('output').textContent='blocked'; return }
        answers++
        draw(at+1)
        document.querySelector('output').dataset.answers=String(answers)
      }
      document.querySelector('#back').addEventListener('click',()=>draw(at-1))
      document.querySelector('#direct').onclick=()=>draw(2)
    </script>`,'slide')
  expect(await send()).toBe(0)
  expect(await send(1,1)).toBe(false)
  expect(await frame.locator('output').textContent()).toBe('blocked')
  expect(await send()).toBe(0)
  await frame.locator('input').check()
  expect(await send(1,1)).toBe(true)
  expect(await frame.locator('.active').textContent()).toBe('B')
  expect(await send(1,1)).toBe(true)
  expect(await frame.locator('output').textContent()).toBe('1')
  expect(await frame.locator('output').getAttribute('data-answers')).toBe('1')
  expect(await events()).toBeNull()
  await frame.locator('#direct').click()
  await frame.locator('#back').click()
  await frame.locator('#ahead').click()
  await expect.poll(events).toBe('2/-,1/-1,2/1,')
  expect(await send()).toBe(2)
  expect(errors).toEqual([])
})

it('waits for hydration without speculative clicks, refuses disabled tabs and reports manual changes', async () => {
  const {frame,send,events,errors} = await mount(`
    <nav role="tablist"></nav>
    <script>
      const nav=document.querySelector('nav')
      setTimeout(()=>{
        nav.innerHTML='<button aria-selected="true">A</button><button>B</button><button disabled>C</button>'
        nav.onclick=e=>{
          for (const b of nav.children) b.setAttribute('aria-selected',String(b===e.target))
        }
      },70)
    </script>`,'tab',3)
  expect(await send(1)).toBe(true)
  expect(await send(2)).toBe(false)
  expect(await send()).toBe(1)
  await frame.getByText('A').click()
  await expect.poll(events).toMatch(/0\/-,\s*$/)
  expect(await send()).toBe(0)
  expect(errors).toEqual([])
})

it('follows the original navigation buttons, confirms visible panels, and keeps answers on a round trip', async () => {
  const {frame,send,events,errors} = await mount(`
    <nav><button data-dest="one">Start</button><button data-dest="two">Next</button></nav>
    <main><section id="one"><input></section><section hidden id="two">Finish</section></main>
    <output>0</output>
    <script>
      document.querySelector('nav').onclick=e=>{
        document.querySelector('output').textContent++
        e.target.setAttribute('aria-current','step')
        if (!document.querySelector('input').value) return
        document.querySelectorAll('section').forEach(node=>node.hidden=node.id!==e.target.dataset.dest)
      }
    </script>`,'tab')
  expect(await send()).toBe(0)
  expect(await send(1)).toBe(false)
  expect(await send()).toBe(0)
  expect(await frame.locator('output').textContent()).toBe('1')
  await frame.locator('input').fill('keep')
  expect(await send(1)).toBe(true)
  await frame.getByText('Start').click()
  await expect.poll(events).toBe('0/-,')
  expect(await frame.locator('input').inputValue()).toBe('keep')
  expect(await frame.locator('output').textContent()).toBe('3')
  expect(errors).toEqual([])
})

it('addresses Reveal leaf sections using the live deck and confirms a refused turn',async () => {
  const {frame,send,errors} = await mount(`
    <div class="reveal"><div class="slides"><section><section>A</section><section>B</section></section>
      <section>C</section></div></div>
    <script>
      const slides = document.querySelector('.slides')
      const pages = [...slides.firstElementChild.children,slides.lastElementChild]
      let i=0
      window.Reveal={
        isReady:()=>true,getSlidesElement:()=>slides,getCurrentSlide:()=>pages[i],
        getIndices:p=>p===pages[2]?{h:1}:{h:0,v:pages.indexOf(p)},
        getSlide:(h,v)=>pages[h?2:v],
        slide(h,v){ if(h) return; i=v; slides.dataset.current=i }
      }
    </script>`,'reveal',3)
  expect(await send(1)).toBe(true)
  expect(await frame.locator('.slides').getAttribute('data-current')).toBe('1')
  expect(await send(2)).toBe(false)
  expect(await send()).toBe(1)
  expect(errors).toEqual([])
})
