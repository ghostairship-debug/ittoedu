// @vitest-environment node
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { projectDelivery } from '../../../src/core/v2/glxDeliveryScope'
import { glxOfficeOutput } from '../../../src/main/workbench/glx/GlxOfficeOutput'
import { glxPrintPlan, glxPrintScript } from '../../../src/main/workbench/glx/GlxPrint'
import { descendants, NS, OfficePackage, textOf } from '../../../src/main/workbench/office/officePackage'
import { inspectPptx } from '../../../src/main/workbench/office/pptxContent'
import { glxObservationFixture } from '../../helpers/glxObservationFixture'
import { launchTestChromium } from '../../helpers/launchTestChromium'

it('exports the chosen live view as editable slides and reflows the full article into a Word handout', async () => {
  const image = await sharp({ create: { width: 24, height: 24, channels: 3, background: '#00ff00' } }).png().toBuffer()
  const { project } = glxObservationFixture('读者稿', ['first', 'second'], ({ deck, files, canvas }) => {
    Object.assign(deck.pages[0]!, { width: 640, height: 360 })
    files['first.html'] = `<style>@keyframes enter{from{opacity:0}to{opacity:1}}h1{animation:enter 5s both}</style>
      <body style="margin:0;color:#ff0000"><h1>旧标题</h1>
      <script>document.querySelector('h1').textContent='当前标题'</script>
      <img width="24" height="24" src="data:image/png;base64,${image.toString('base64')}">
      <table><tr><td>图表</td><td>数字 42</td></tr></table><p hidden>隐藏文字</p>
      <div style="position:absolute;left:410px;top:100px">镜头之外</div>
      <div style="margin-top:500px">滚动正文</div></body>`
    files['second.html'] = '<h1>第二页</h1>'
    canvas.cameras = [{ id: 'detail', name: '局部', pageId: 'first', viewport: { x: 0, y: 0, w: 350, h: 200 } }]
  })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    for (const output of ['pptx', 'docx'] as const) {
      const slide = output === 'pptx'
      const scope = projectDelivery(project, { pageIds: slide ? ['first'] : ['second', 'first'] }, { print: true })
      const plan = glxPrintPlan(scope, { type: 'print', output, cameraId: slide ? 'detail' : undefined,
        paper: 'A3', landscape: slide, fit: 'contain' })
      await page.setContent((await compileDelivery(scope, { forceShell: true })).html)
      await page.evaluate(glxPrintScript(plan))
      const result = await glxOfficeOutput(plan, output, {
        read: script => page.evaluate(script),
        capture: async (width, height) => {
          const background = await page.screenshot({ clip: { x: 0, y: 0, width, height } })
          // Extracted red text must not be duplicated in the background.
          const channels = (await sharp(background).stats()).channels
          expect(channels[1]!.min).toBeGreaterThan(200)
          return background
        },
      })
      const pkg = new OfficePackage(result.bytes)
      if (slide) {
        expect(inspectPptx(pkg).slides).toHaveLength(1)
        const xml = pkg.xml('ppt/slides/slide1.xml')
        const text = textOf(xml, NS.drawing)
        expect(text).toContain('当前标题')
        expect(text).not.toMatch(/旧标题|隐藏文字|镜头之外|滚动正文|第二页/)
        expect(descendants(xml, NS.slide, 'pic')).toHaveLength(1)
      } else {
        const xml = pkg.xml('word/document.xml')
        expect(textOf(xml, NS.word)).toMatch(/第二页.*当前标题.*数字 42.*镜头之外.*滚动正文/)
        expect(textOf(xml, NS.word)).not.toMatch(/隐藏文字|旧标题/)
        expect(descendants(xml, NS.word, 'tbl')).toHaveLength(1)
        expect(descendants(xml, NS.word, 'drawing')).toHaveLength(1)
        expect(descendants(xml, NS.word, 'pgSz')[0]!.getAttribute('w:orient')).toBe('portrait')
      }
    }
  } finally { await browser.close() }
}, 15000)
