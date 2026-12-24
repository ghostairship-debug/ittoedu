// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { checkInteraction } from '../../../src/main/workbench/delivery/GlxReaderCheck'
import { htmlCourseNavigateScript } from '../../../src/main/workbench/observation/HtmlActionPageScript'
import { glxObservationFixture } from '../../helpers/glxObservationFixture'
import { launchTestChromium } from '../../helpers/launchTestChromium'

let browser: Awaited<ReturnType<typeof launchTestChromium>>
beforeAll(async () => { browser = await launchTestChromium() })
afterAll(async () => { await browser?.close() })

async function open(html: string) {
  const folder = await mkdtemp(join(tmpdir(), 'reader-loading-'))
  const file = join(folder, '离线.html')
  await writeFile(file, html)
  const page = await browser.newPage({ offline: true })
  onTestFinished(async () => {
    await page.close()
    await rm(folder, { recursive: true, force: true })
  })
  page.setDefaultTimeout(4000)
  await page.goto(pathToFileURL(file).href)
  return page
}

it('opens only the entry, retains visited frames and waits for real navigation in enhanced checks and automation', async () => {
  const ids = Array.from({ length: 12 }, (_, i) => 'p' + i)
  const { project } = glxObservationFixture('共享原件，独立页面', ids, ({ deck, files }) => {
    deck.entryPageId = 'p3'
    deck.navigation = 'linear'
    for (const page of deck.pages) page.path = 'p0.html'
    files['p0.html'] = `<input><output></output><script>
      parent.document.body.dataset.started = Number(parent.document.body.dataset.started || 0) + 1
      addEventListener('glx.pageshow', () => {
        document.querySelector('output').value = '已进入'
        if (['p0','p7'].includes(frameElement.closest('section').dataset.page)) reader.next()
      })
    </script>`
  })
  const result = await compileDelivery(project, { profile: 'enhanced', selfCheck: async html => {
    const tab = await open(html)
    expect(await tab.locator('body').getAttribute('data-started')).toBe('1')
    const interactionsReady = await tab.evaluate<boolean>(checkInteraction)
    expect(await tab.locator('body').getAttribute('data-started')).toBe('3')
    expect(await tab.locator('section:not([hidden])').getAttribute('data-page')).toBe('p3')
    return { interactionsReady, errors: [] }
  } })
  expect(result.profile, result.diagnostics.join()).toBe('enhanced')
  const page = await open(result.html)
  const current = page.frameLocator('section:not([hidden]) > iframe')
  const starts = () => page.locator('body').getAttribute('data-started')
  expect(await starts()).toBe('1')
  expect(await page.locator('iframe').count()).toBe(1)
  await current.locator('input').fill('保留现场')
  expect(await page.evaluate(htmlCourseNavigateScript(10))).toBe(true)
  expect(await current.locator('output').innerText()).toBe('已进入')
  expect(await current.locator('output').evaluate(node => {
    const event = new Event('copy', { bubbles: true, cancelable: true })
    node.dispatchEvent(event)
    return event.defaultPrevented
  })).toBe(true)
  expect(await current.locator('input').inputValue()).toBe('')
  expect(await page.evaluate('reader.back() && reader.ready()')).toBe(true)
  expect(await current.locator('input').inputValue()).toBe('保留现场')
  expect(await starts()).toBe('2')
  expect(await page.evaluate('Promise.all([reader.go("p1"), reader.go("p6")])')).toEqual([false, true])
  await page.locator('#next').click()
  await page.frameLocator('[data-page="p8"] > iframe').getByText('已进入').waitFor()
  expect(await page.locator('section:not([hidden])').getAttribute('data-page')).toBe('p8')
  const all = await open((await compileDelivery(project, { preloadPages: true })).html)
  expect(await all.locator('body').getAttribute('data-started')).toBe('12')
  expect(await all.locator('section:not([hidden])').getAttribute('data-page')).toBe('p3')
}, 15000)

it('delivers an early PPT command exactly once after its target initializes and discards a superseded command', async () => {
  const { project } = glxObservationFixture('放映步骤', ['start', 'show', 'end'], ({ deck, files, canvas }) => {
    deck.navigation = 'linear'
    files['show.html'] = `<img src="https://slow.invalid/picture"><button id="play">播放</button><script>
      reader.pptStep("slide",0)
      document.querySelector("button").onclick=()=>reader.pptStep("slide",1).then(ok=>document.body.dataset.done=ok)
      document.querySelector("button").click()
      if(parent.document.body.dataset.skip) reader.go("end")
    </script>`
    files['slide.pptx'] = new Uint8Array([1])
    canvas.blocks = [{ id: 'slide', pageId: 'show', path: 'slide.pptx', shared: false, frame: { x: 0, y: 70, w: 320, h: 200, z: 1 } }]
  })
  const { html } = await compileDelivery(project, { renderOffice: () =>
    `<output id="ppt-steps"></output><script>document.querySelector("output").pptStep=step=>{
      document.querySelector("output").textContent += step; return true
    }</script>` })
  const tab = await open(html)
  const source = tab.frameLocator('[data-page="show"] > iframe')
  const output = tab.frameLocator('[data-block="slide"] iframe').locator('output')
  let release!: () => void
  const image = new Promise<void>(resolve => { release = resolve })
  await tab.route('https://slow.invalid/picture', async route => { await image; await route.abort() })
  try {
    await tab.locator('#next').click()
    await expect.poll(() => source.locator('body').getAttribute('data-done')).toBe('true')
    expect(await source.locator('body').evaluate(node => node.ownerDocument.readyState)).not.toBe('complete')
  } finally { release() }
  expect(await output.textContent()).toBe('01')
  await tab.reload()
  await tab.evaluate(() => { document.body.dataset.skip = 'yes' })
  await tab.locator('#next').click()
  await expect.poll(() => source.locator('body').getAttribute('data-done')).toBe('false')
  expect(await tab.locator('section:not([hidden])').getAttribute('data-page')).toBe('end')
  expect(await tab.evaluate('reader.back() && reader.ready()')).toBe(true)
  expect(await output.textContent()).toBe('0')
})
