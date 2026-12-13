// node --import tsx output/q17/probe/run.ts [standAlone.html [target-id [output-name]]]
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, type Page } from 'playwright'
import { visualCompositionProbe } from '../../../src/shared/visualCompositionProbe'

const [file, target = 'title', outputName] = process.argv.slice(2)
const cases = file ? [resolve(file)] : ['wheat/first', 'quartz/final', 'cobalt/final']
  .map(path => resolve(__dirname, '../../q16/runs', path, 'standAlone.html'))

async function sample(page: Page, path: string) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    await Promise.allSettled(document.getAnimations().filter(a => Number(a.effect?.getComputedTiming().endTime) < 1500).map(a => a.finished))
  })
  const result = await page.evaluate(visualCompositionProbe, undefined)
  await page.screenshot({ path })
  return result
}

async function main() {
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : chromium.executablePath() })
  try {
    for (const path of cases) {
      const name = outputName ?? basename(dirname(dirname(path))) + '-' + basename(dirname(path))
      const out = join(__dirname, name)
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, offline: true })
      const errors: string[] = [], remoteRequests: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('request', req => { if (/^https?:/i.test(req.url())) remoteRequests.push(req.url()) })
      await page.goto(pathToFileURL(path).href)
      await page.evaluate(async () => { await (window as any).coursePlayerReady })
      const title = page.locator('[data-compiled-node=' + JSON.stringify(target) + ']')
      await title.waitFor({ state: 'visible' })
      const before = await sample(page, out + '-before.png')
      await title.evaluate(node => {
        node.addEventListener('click', event => {
          const { isTrusted, clientX, clientY } = event as MouseEvent
          ;(window as any).__probeClick = { isTrusted, clientX, clientY, id: node.getAttribute('data-compiled-node') }
        }, { capture: true, once: true })
      })
      await title.click()
      const click = await page.evaluate(() => (window as any).__probeClick)
      const after = await sample(page, out + '-after.png')
      const report = { path, browser: browser.version(), offline: true, errors, remoteRequests, before, click, after }
      await writeFile(out + '.json', JSON.stringify(report, null, 2) + '\n')
      console.log({ name, click, before: before.collisions, after: after.collisions, errors, remoteRequests })
      if (!click?.isTrusted || click.id !== target || errors.length) process.exitCode = 1
      await page.close()
    }
  } finally { await browser.close() }
}

void main()
