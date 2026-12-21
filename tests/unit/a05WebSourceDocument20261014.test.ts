// @vitest-environment node
import { writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'

it('preserves parser timing, nested modules, styles, resources and live application data in a saved GLX Web original', async () => {
  const html = `<!doctype html><html lang="zh-CN" data-authored="kept"><head data-owner="author">
    <script>
      window.trace = ['classic:'+document.readyState]
      window.classicRuns = (window.classicRuns || 0) + 1
      document.addEventListener('DOMContentLoaded', e => {
        window.trusted = e.isTrusted
        window.trace.push('dcl:'+document.readyState)
      })
      window.addEventListener('load', () => trace.push('load:'+document.readyState))
    </script>
    <link rel="stylesheet" href="theme.css"><script type="module" src="root.js"></script>
    </head><body><button id="business-button">下单</button><output id="count">等待</output>
    <img src="poster.png" alt="原图"><iframe title="子程序" src="nested.html"></iframe></body></html>`
  const f = await htmlGlxFixture(html)
  await writeFile(f.file('nested.html'), '<output>等待</output><script type="module" src="nested.js"></script>')
  await writeFile(f.file('nested.js'), 'window.nestedRuns=(window.nestedRuns||0)+1;document.querySelector("output").textContent="子程序已就绪"')
  await writeFile(f.file('theme.css'), 'body { --theme: warm } button { color: rgb(9, 31, 67) }')
  await writeFile(f.file('poster.png'), await sharp({ create: { width: 2, height: 2, channels: 4, background: '#193561' } }).png().toBuffer())
  await writeFile(f.file('order.js'), 'window.imports=(window.imports||0)+1;export const order={count:40, label:"下单", next:{retained:true}}')
  await writeFile(f.file('root.js'), `import { order } from './order.js';
    window.trace.push('module:'+document.readyState);
    window.moduleRuns = (window.moduleRuns || 0) + 1;
    window.order = order;
    const button=document.querySelector('button'), output=document.querySelector('#count');
    output.textContent=order.count;
    button.onclick=async () => {
      const module=await import('./order.js');
      module.order.count++;
      order.label='继续下单';
      button.textContent=order.label;
      output.textContent=order.count;
    }`)
  const project = await f.reopen((await f.desktop()).documentId)
  const page = await f.offline(project)
  await expect.poll(() => page.locator('#count').innerText()).toBe('40')
  const nested = page.frameLocator('iframe[title="子程序"]')
  await expect.poll(() => nested.locator('output').innerText()).toBe('子程序已就绪')
  expect(await page.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(2)
  const facts = await page.evaluate(() => ({
    trace: Reflect.get(window, 'trace'), trusted: Reflect.get(window, 'trusted'),
    lang: document.documentElement.lang, authored: document.documentElement.dataset.authored,
    owner: document.head.dataset.owner, color: getComputedStyle(document.querySelector('button')!).color,
    theme: getComputedStyle(document.body).getPropertyValue('--theme').trim(),
  }))
  expect(facts).toEqual({ trace: ['classic:loading', 'module:interactive', 'dcl:interactive', 'load:complete'],
    trusted: true, lang: 'zh-CN', authored: 'kept', owner: 'author', color: 'rgb(9, 31, 67)', theme: 'warm' })
  await page.getByRole('button', { name: '下单' }).click()
  await expect.poll(() => page.locator('#count').innerText()).toBe('41')
  await page.getByRole('button', { name: '继续下单' }).click()
  await expect.poll(() => page.locator('#count').innerText()).toBe('42')
  expect(await page.evaluate(() => ['classicRuns', 'moduleRuns', 'imports', 'order'].map(key => Reflect.get(window, key))))
    .toEqual([1, 1, 1, { count: 42, label: '继续下单', next: { retained: true } }])
  expect(await nested.locator('body').evaluate(() => Reflect.get(window, 'nestedRuns'))).toBe(1)
})

it('executes only the new Web document after replacing the original, even while the previous version is undoable', async () => {
  const f = await htmlGlxFixture('<p id="legacy">旧文档</p><script>window.legacyExecuted=true</script>')
  const initial = await f.desktop(), path = modelToProjectData(initial.model).manifest.entry
  const tool = await f.edit(initial.documentId)
  const read = await tool('file.read', { path })
  if (read.kind !== 'read') throw Error(JSON.stringify(read))
  const content = '<button>0</button><script>let n=0;document.querySelector("button").onclick=e=>e.target.textContent=++n</script>'
  expect(await tool('file.write', { path, mode: 'replace', content, expectedVersion: (read.data as { version: string }).version }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(f.host.registry.get(initial.documentId).read().undoDepth).toBe(initial.undoDepth + 1)
  const saved = await f.reopen(initial.documentId)
  expect(saved.files[path]).toBe(content)
  const page = await f.offline(saved)
  await page.locator('button').click()
  expect(await page.locator('button').innerText()).toBe('1')
  expect(await page.locator('#legacy').count()).toBe(0)
  expect(await page.evaluate(() => Reflect.get(window, 'legacyExecuted'))).toBeUndefined()
})
