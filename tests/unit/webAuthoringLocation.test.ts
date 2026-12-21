// @vitest-environment node
import { build } from 'esbuild'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Browser } from 'playwright'
import type { installOwnedDocumentAuthoring } from '../../src/shared/html/preview/ownedDocumentAuthoring'
import { launchTestChromium } from '../helpers/launchTestChromium'

type Lab = Window & { author: ReturnType<typeof installOwnedDocumentAuthoring> }
let browser: Browser, code: string
beforeAll(async () => {
  const script = await build({ stdin: { contents: `
    import { createDomAuthoring } from './src/shared/html/preview/authoringDom'
    import { installOwnedDocumentAuthoring } from './src/shared/html/preview/ownedDocumentAuthoring'
    window.author = installOwnedDocumentAuthoring('lab', 'frame', createDomAuthoring, { observe: true })
  `, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife' })
  code = script.outputFiles[0].text
  browser = await launchTestChromium()
})
afterAll(async () => { await browser?.close() })

it('reveals the selected heading among duplicate labels without losing current form input', async () => {
  const page = await browser.newPage()
  try {
    await page.setContent('<input><h2 id="first">重复</h2><h2 style="margin-top:1200px" id="second">重复</h2><h2 id="third">小结</h2>')
    await page.fill('input', '正在试算')
    await page.addScriptTag({ content: code })
    const result = await page.evaluate(async () => {
      const { author } = window as unknown as Lab
      const headings = author.reports().filter(item => item.displayText === '重复')
      const second = headings.find(item => item.rect.y > innerHeight)!.authoring.authorKey
      const initial = scrollY
      const missing = await author.reveal('unknown')
      const unchanged = scrollY === initial
      const revealed = await author.reveal(second)
      const target = document.getElementById('second')!.getBoundingClientRect()
      return { count: headings.length, unique: new Set(headings.map(item => item.authoring.authorKey)).size,
        missing: missing === undefined, unchanged, exact: revealed === second, visible: target.top > 0 && target.bottom < innerHeight,
        input: document.querySelector('input')!.value }
    })
    expect(result).toEqual({ count: 2, unique: 2, missing: true, unchanged: true, exact: true, visible: true, input: '正在试算' })
  } finally { await page.close() }
})

it('does not replay a choice or reset the program when a previous branch is no longer mounted', async () => {
  const page = await browser.newPage()
  try {
    await page.setContent(`<button id="reset">重置</button><button id="choose">打开</button><button id="back">返回</button>
      <h2>开场</h2><output>0</output><script>
      let count = 0
      document.getElementById('reset').onclick = () => document.querySelector('output').textContent='重置'
      document.getElementById('choose').onclick = () => {
        document.querySelector('h2').textContent='回信'
        document.querySelector('output').textContent=String(++count)
      }
      document.getElementById('back').onclick = () => document.querySelector('h2').textContent='开场'
      </script>`)
    await page.addScriptTag({ content: code })
    await page.click('#choose')
    const currentKey = () => page.evaluate(() => (window as unknown as Lab).author.reports().find(item => item.displayText === '回信')!.authoring.authorKey)
    const key = await currentKey()
    await page.click('#back')
    expect(await page.evaluate(key => (window as unknown as Lab).author.reveal(key), key)).toBeUndefined()
    expect(await page.textContent('h2')).toBe('开场')
    expect(await page.textContent('output')).toBe('1')
    await page.click('#choose')
    const fresh = await currentKey()
    expect(await page.evaluate(key => (window as unknown as Lab).author.reveal(key), fresh)).toBe(fresh)
    expect(await page.textContent('output')).toBe('2')
  } finally { await page.close() }
})
