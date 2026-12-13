// node --import tsx output/q17/probe/ink.ts
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { visualCompositionProbe } from '../../../src/shared/visualCompositionProbe'

type Bitmap = { width: number; height: number; data: Buffer }
const { PNG } = require('pngjs') as { PNG: { sync: { read(data: Buffer): Bitmap } } }

// Isolate this text's original Range before comparing a second rendering with
// its object hidden. Ignore unrelated repaints outside the sampled ranges.
function pixelBounds(base: Bitmap, hidden: Bitmap, ranges: number[][]) {
  let minX = base.width, minY = base.height, maxX = -1, maxY = -1
  for (const [left,top,right,bottom] of ranges) {
    for (let y = Math.max(0,Math.floor(top)); y < Math.min(base.height, bottom); y++)
      for (let x = Math.max(0,Math.floor(left)); x < Math.min(base.width, right); x++) {
        const offset = 4 * (y * base.width + x)
        if (base.data.readUInt32LE(offset) === hidden.data.readUInt32LE(offset)) continue
        minX = Math.min(minX, x); maxX = Math.max(maxX, x)
        minY = Math.min(minY, y); maxY = Math.max(maxY, y)
      }
  }
  return maxX < 0 ? null : [minX, minY, maxX + 1, maxY + 1]
}

async function main() {
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : chromium.executablePath() })
  try {
    await Promise.all(['strata', 'echo', 'wheat'].map(async name => {
      const dir = resolve(__dirname, name === 'wheat' ? '../../q16/runs/wheat/first' : '../transfer/' + name)
      const source = JSON.parse(await readFile(join(dir,'report.json'),'utf8'))
      const page = await browser.newPage({ viewport: source.viewport, offline: true })
      await page.goto(pathToFileURL(join(dir, 'standAlone.html')).href)
      await page.evaluate(async () => { await (window as any).coursePlayerReady; await document.fonts.ready })
      if (name === 'wheat') {
        await page.locator('[data-compiled-node="title"]').click()
        await page.mouse.move(0, 0)
      }
      await page.evaluate(async () => {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        await Promise.allSettled(document.getAnimations().filter(a => Number(a.effect?.getComputedTiming().endTime) < 1500).map(a => a.finished))
        for (const anim of document.getAnimations()) anim.pause()
      })
      const out = join(__dirname, 'ink-' + name)
      const probe = await page.evaluate(visualCompositionProbe, undefined)
      const base = PNG.sync.read(await page.screenshot({ path: out + '.png' }))
      const samples = []
      for (const item of probe.objects) {
        const selector = '[data-compiled-node=' + JSON.stringify(item.id) + ']'
        const metrics = await page.locator(selector).evaluate(element => {
          const context = document.createElement('canvas').getContext('2d')!
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), segments = []
          while (walker.nextNode()) {
            const node = walker.currentNode as Text
            if (!node.data.trim() || node.parentElement!.closest('script,style')) continue
            const style = getComputedStyle(node.parentElement!)
            const range = document.createRange()
            range.selectNodeContents(node)
            context.font = style.font || [style.fontStyle,style.fontWeight,style.fontSize,style.fontFamily].join(' ')
            context.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing
            const m = context.measureText(node.data)
            const rect = range.getBoundingClientRect()
            const scale = rect.height/(m.fontBoundingBoxAscent+m.fontBoundingBoxDescent)
            const baseline = rect.top+m.fontBoundingBoxAscent*scale
            segments.push({ text: node.data, font: context.font, spacing: context.letterSpacing,
              range: [rect.left, rect.top, rect.right, rect.bottom],
              fontMetrics: [m.fontBoundingBoxAscent, m.fontBoundingBoxDescent, m.width],
              inkMetrics: [m.actualBoundingBoxAscent, m.actualBoundingBoxDescent, m.actualBoundingBoxLeft, m.actualBoundingBoxRight],
              inkY: [baseline-m.actualBoundingBoxAscent*scale, baseline+m.actualBoundingBoxDescent*scale] })
          }
          return segments
        })
        const hidden = PNG.sync.read(await page.screenshot({ style: selector + '{visibility:hidden!important}' }))
        samples.push({ id:item.id, metrics, pixelsWithinRange: pixelBounds(base, hidden, metrics.map(m => m.range)) })
      }
      await page.close()
      const report = { path: dir, browser:browser.version(), offline:true, previousReview:source.review, probe, samples }
      await writeFile(out + '.json', JSON.stringify(report, null, 2)+'\n')
      console.log(JSON.stringify({name,collisions:probe.collisions, pixelsWithinRange:samples.map(s => [s.id,s.pixelsWithinRange])}))
    }))
  } finally { await browser.close() }
}
void main()
