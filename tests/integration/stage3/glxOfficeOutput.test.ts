// @vitest-environment node
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { projectDelivery } from '../../../src/core/v2/glxDeliveryScope'
import { glxOfficeOutput } from '../../../src/main/workbench/glx/GlxOfficeOutput'
import { glxPrintPlan, glxPrintScript } from '../../../src/main/workbench/glx/GlxPrint'
import { descendants, NS, OfficePackage, textOf } from '../../../src/main/workbench/office/officePackage'
import { inspectPptx } from '../../../src/main/workbench/office/pptxContent'
import { renderGlxImage } from '../../../src/shared/workbench/glxImageDisplay'
import { glxObservationFixture } from '../../helpers/glxObservationFixture'
import { launchTestChromium } from '../../helpers/launchTestChromium'

it('preserves merged handout columns and rendered separators between formatted runs', async () => {
  const { project } = glxObservationFixture('合并表头')
  const plan = glxPrintPlan(project, { type: 'print', output: 'docx', paper: 'A4', landscape: false, fit: 'contain' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(`<article>
      <p>
        <b>New</b> <i>York</i> <strong>15</strong>    <em>km</em>
      </p>
      <p style="white-space:pre-wrap"><b>A</b>   <i>B</i>\n<b>C</b></p>
      <table>
        <thead><tr><th colspan="2">分组</th><th colspan="3">金额</th></tr></thead>
        <tbody>
          <tr><td rowspan="3" colspan="2">甲</td><td>11</td><td hidden>隐藏列</td><td>12</td></tr>
          <tr hidden><td>隐藏行</td></tr>
          <tr><td>21</td><td hidden>隐藏列</td><td>22</td></tr>
          <tr><td rowspan="99">乙</td><td>一</td><td>31</td><td hidden></td><td>32</td></tr>
        </tbody>
        <tbody>
          <tr><td rowspan="0">丙</td><td>二</td><td>41</td><td hidden></td><td>42</td></tr>
          <tr><td>三</td><td>51</td><td hidden></td><td>52</td></tr>
        </tbody>
        <tbody>
          <tr><td colspan="2">丁</td><td rowspan="2">61</td><td hidden></td><td>62</td></tr>
          <tr></tr>
        </tbody>
      </table>
    </article>`)
    // The display:none row does not use up one of 甲's three rendered rows.
    // 乙 is therefore under 金额, next to 甲, not on a line of its own.
    const layout = await page.locator('tbody').first().evaluate(body =>
      Array.from(body.querySelectorAll('tr'), tr => tr.cells[0]!.offsetLeft))
    expect(layout[3]).toBe(layout[2])
    expect(layout[3]).toBeGreaterThan(layout[0])
    const result = await glxOfficeOutput(plan, 'docx', {
      read: script => page.evaluate(script), capture: async () => { throw new Error('Unexpected slide capture') },
    })
    const xml = new OfficePackage(result.bytes).xml('word/document.xml')
    const paragraphs = descendants(xml, NS.word, 'p')
    expect(textOf(paragraphs[0]!, NS.word)).toBe('New York 15 km')
    expect(textOf(paragraphs[1]!, NS.word)).toBe('A   BC')
    expect(descendants(paragraphs[1]!, NS.word, 'br')).toHaveLength(1)
    expect(descendants(xml, NS.word, 'gridCol')).toHaveLength(6)
    const rows = descendants(xml, NS.word, 'tr').map(row => descendants(row, NS.word, 'tc'))
    expect(rows.map(row => row.map(cell => textOf(cell, NS.word)))).toEqual([
      ['分组', '金额'], ['甲', '11', '12'], ['', '21', '22'], ['', '乙', '一', '31', '32'],
      ['丙', '二', '41', '42'], ['', '三', '51', '52'],
      ['丁', '61', '62'], ['', '', ''],
    ])
    const value = (cell: Element, name: string) => descendants(cell, NS.word, name)[0]?.getAttribute('w:val')
    expect(rows[0].map(cell => value(cell, 'gridSpan'))).toEqual(['2', '3'])
    expect(rows.slice(1, 4).map(row => value(row[0], 'gridSpan'))).toEqual(['2', '2', '2'])
    expect(rows.map(row => value(row[0], 'vMerge'))).toEqual([undefined, 'restart', 'continue', 'continue', 'restart', 'continue', undefined, undefined])
    expect(value(rows[7][2], 'vMerge')).toBe('continue')
  } finally { await browser.close() }
}, 15000)

it('keeps live table captions in reading order and emits Word breaks inside cells', async () => {
  const { project } = glxObservationFixture('讲义表注')
  const plan = glxPrintPlan(project, { type: 'print', output: 'docx', paper: 'A4', landscape: false, fit: 'contain' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(`<article>
      <table><caption>第一轮</caption><tr><td>甲组<br>12 人</td></tr></table>
      <table><caption style="caption-side:bottom">第二轮</caption><tr><td>乙组</td>
        <td><span style="display:block">12</span><span style="display:block">13</span></td></tr></table>
      <script>document.querySelector('caption').textContent = '本轮结果'</script>
    </article>`)
    const result = await glxOfficeOutput(plan, 'docx', {
      read: script => page.evaluate(script), capture: async () => { throw new Error('Unexpected slide capture') },
    })
    const xml = new OfficePackage(result.bytes).xml('word/document.xml')
    const paragraphs = descendants(xml, NS.word, 'p')
    expect(paragraphs.map(p => textOf(p, NS.word))).toEqual(['本轮结果', '甲组12 人', '乙组', '1213', '第二轮'])
    expect(descendants(paragraphs[1], NS.word, 'br')).toHaveLength(1)
    expect(descendants(paragraphs[3], NS.word, 'br')).toHaveLength(1)
  } finally { await browser.close() }
}, 15000)

it('preserves a visible merged heading whose spanned body cells use visibility:hidden', async () => {
  const { project } = glxObservationFixture('可见合并表头')
  const plan = glxPrintPlan(project, { type: 'print', output: 'docx', paper: 'A4', landscape: false, fit: 'contain' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(`<article><table>
      <thead><tr><th colspan="2">Total</th><th>Amount</th></tr></thead>
      <tbody><tr><td style="visibility:hidden">1</td><td style="visibility:hidden">2</td><td>3</td></tr></tbody>
    </table></article>`)
    const result = await glxOfficeOutput(plan, 'docx', {
      read: script => page.evaluate(script), capture: async () => { throw new Error('Unexpected slide capture') },
    })
    const xml = new OfficePackage(result.bytes).xml('word/document.xml')
    expect(descendants(xml, NS.word, 'gridCol')).toHaveLength(3)
    const rows = descendants(xml, NS.word, 'tr').map(row => descendants(row, NS.word, 'tc'))
    expect(rows.map(row => row.map(cell => textOf(cell, NS.word)))).toEqual([
      ['Total', 'Amount'],
      ['', '', '3'],
    ])
    expect(descendants(rows[0][0], NS.word, 'gridSpan')[0]?.getAttribute('w:val')).toBe('2')
  } finally { await browser.close() }
}, 15000)

it('uses laid out rows and cells and distinguishes absent column styles from collapsed columns', async () => {
  const { project } = glxObservationFixture('隐藏行跨行与显式隐藏列')
  const plan = glxPrintPlan(project, { type: 'print', output: 'docx', paper: 'A4', landscape: false, fit: 'contain' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(`<article>
      <table>
        <tbody>
          <tr><th>City</th><th>Value</th></tr>
          <tr hidden><td rowspan="2">Span</td><td>H</td></tr>
          <tr><td>Paris</td><td hidden>H</td><td>60</td></tr>
        </tbody>
      </table>
      <table>
        <colgroup><col style="display:none"><col></colgroup>
        <tbody><tr><td>Toronto</td><td>120</td></tr></tbody>
      </table>
      <table>
        <colgroup><col style="visibility:collapse"><col></colgroup>
        <tbody><tr><td>Collapsed</td><td>200</td></tr></tbody>
      </table>
    </article>`)
    const [first, second, third] = await page.locator('table').evaluateAll(tables =>
      tables.map(table => Array.from(table.querySelectorAll('th,td'), cell => cell.getBoundingClientRect().toJSON())))
    expect(first[4].left).toBe(first[0].left)
    expect(first[6].left).toBe(first[1].left)
    expect(second[0].width).toBeGreaterThan(0)
    expect(third[0].width).toBe(0)
    const result = await glxOfficeOutput(plan, 'docx', {
      read: script => page.evaluate(script), capture: async () => { throw new Error('Unexpected slide capture') },
    })
    const xml = new OfficePackage(result.bytes).xml('word/document.xml')
    const tables = descendants(xml, NS.word, 'tbl')
    const values = tables.map(table => descendants(table, NS.word, 'tr')
      .map(row => descendants(row, NS.word, 'tc').map(c => textOf(c, NS.word))))
    expect(values).toEqual([[['City', 'Value'], ['Paris', '60']], [['Toronto', '120']], [['200']]])
  } finally { await browser.close() }
}, 15000)

it('embeds only the visible crop of a handout picture inside and outside tables', async () => {
  const { project } = glxObservationFixture('只看题目')
  const plan = glxPrintPlan(project, { type: 'print', output: 'docx', paper: 'A4', landscape: false, fit: 'contain' })
  const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'blue' } })
    .extend({ right: 100, background: 'red' }).png().toBuffer()
  const src = 'data:image/png;base64,' + png.toString('base64')
  const picture = (side: string) => `<img width="100" height="100" style="object-fit:cover;object-position:${side} center" src="${src}">`
  const cropped = (rotation: number, flipX = false) => renderGlxImage(src, { frame: { w: 100, h: 100 },
    image: { rotation, flipX, crop: { left: 0, top: 0, right: rotation ? 0 : .5, bottom: rotation ? .5 : 0 } } })
  const positioned = (offset: string) => '<div data-block="positioned" style="position:relative;overflow:hidden;width:100px;height:100px">' +
    `<img src="${src}" width="100" height="100" style="position:absolute;object-fit:cover;object-position:left;${offset}"></div>`
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(`<article><table><tr><td>${picture('left')}</td><td>${picture('calc(50% + 50px)')}</td></tr></table>
      <p>${picture('right')}</p><div style="display:flex">
      ${[cropped(0), cropped(0, true), cropped(90)].map(html => '<div data-block="crop" style="width:100px;height:100px">' + html + '</div>').join('')}
      ${positioned('left:100%;top:0;margin-left:-100px')}
      ${positioned('left:50%;top:50%;translate:-50% -50%')}
      <div data-block="clipped" style="overflow:hidden;width:100px;height:100px"><img style="display:block" src="${src}"></div>
      </div></article>`)
    const visible = async (bytes: Uint8Array) => {
      const image = sharp(bytes)
      const { width, height } = await image.metadata()
      const { channels } = await image.stats()
      return [width, height, channels[0].max, channels[2].max, channels[3]?.min ?? 255]
    }
    const blue = [100, 100, 0, 255, 255], red = [100, 100, 255, 0, 255]
    const expected = [blue, blue, red, blue, red, blue, blue, blue, blue]
    const views = page.locator('td img, p img, [data-block]')
    for (const [i, pixels] of expected.entries()) expect(await visible(await views.nth(i).screenshot())).toEqual(pixels)
    const result = await glxOfficeOutput(plan, 'docx', {
      read: script => page.evaluate(script), capture: async () => { throw new Error('Unexpected slide capture') },
    })
    const pkg = new OfficePackage(result.bytes), part = 'word/document.xml'
    const links = pkg.relationships(part)
    const pictures = descendants(pkg.xml(part), NS.drawing, 'blip')
    const embedded = await Promise.all(pictures.map(picture => {
      const path = links.get(picture.getAttribute('r:embed')!)!
      return visible(pkg.parts[path])
    }))
    expect(embedded).toEqual(expected)
    expect(result.warnings).toEqual([])
  } finally { await browser.close() }
}, 15000)

async function pictureSamples(bytes: Uint8Array) {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const pixel = (x: number, y: number) => {
    const offset = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * info.channels
    return [...data.subarray(offset, offset + 4)]
  }
  return { left: pixel(.25, .5), right: pixel(.75, .5), corner: pixel(.05, .05) }
}

it('preserves inline, natural-size and mirrored pictures in Word as seen on the page', async () => {
  const { project } = glxObservationFixture('看图辨方向')
  const plan = glxPrintPlan(project, { type: 'print', output: 'docx', paper: 'A4', landscape: false, fit: 'contain' })
  const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'blue' } })
    .extend({ right: 100, background: 'red' }).png().toBuffer()
  const src = 'data:image/png;base64,' + png.toString('base64')
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(`<article>
      <p><span style="overflow:hidden;transform:scaleX(-1)"><img src="${src}"></span></p>
      <p><span style="display:inline-block;transform:scaleX(-1)"><img src="${src}"></span></p>
      <p><img width="100" height="100" style="object-fit:none;object-position:left center" src="${src}"></p>
      <p><img style="transform:scaleX(-1)" src="${src}"></p>
    </article>`)
    const seen = []
    for (const image of await page.locator('img').all()) seen.push(await pictureSamples(await image.screenshot()))
    const red = [255, 0, 0, 255], blue = [0, 0, 255, 255]
    expect(seen.map(({ left, right }) => [left, right])).toEqual([[blue, red], [red, blue], [blue, blue], [red, blue]])
    const result = await glxOfficeOutput(plan, 'docx', {
      read: script => page.evaluate(script), capture: async () => { throw new Error('Unexpected slide capture') },
    })
    const pkg = new OfficePackage(result.bytes), part = 'word/document.xml'
    const links = pkg.relationships(part)
    const xml = pkg.xml(part)
    const embedded = await Promise.all(descendants(xml, NS.drawing, 'blip')
      .map(picture => pictureSamples(pkg.parts[links.get(picture.getAttribute('r:embed')!)!])))
    expect(embedded).toEqual(seen)
    const sizes = descendants(xml, '*', 'extent').map(extent =>
      ['cx', 'cy'].map(axis => Number(extent.getAttribute(axis)) / 9525))
    expect(sizes).toEqual([[200, 100], [200, 100], [100, 100], [200, 100]])
  } finally { await browser.close() }
}, 15000)

it('preserves inherited flips and one-axis crops inside and outside Word tables', async () => {
  const { project } = glxObservationFixture('镜像与裁切')
  const plan = glxPrintPlan(project, { type: 'print', output: 'docx', paper: 'A4', landscape: false, fit: 'contain' })
  const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'blue' } })
    .extend({ right: 100, background: 'red' }).png().toBuffer()
  const picture = (flip = false) => `<img class="${flip ? 'flip' : ''}" src="data:image/png;base64,${png.toString('base64')}">`
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(`<style>img{display:block}.flip{transform:scaleX(-1)}section{width:200px;height:100px}
      .cut{width:100px;overflow-x:hidden}</style><article>
      <section class="flip">${picture()}</section><section class="flip">${picture(true)}</section>
      <section class="cut">${picture()}</section>
      <section style="width:100px;overflow-y:clip">${picture()}</section>
      <section style="height:50px;width:100px;overflow-x:clip">${picture()}</section>
      <table><tr class="flip"><td>${picture()}</td><td class="flip">${picture()}</td></tr>
        <tr><td><section class="cut">${picture()}</section></td></tr></table></article>`)
    const result = await glxOfficeOutput(plan, 'docx', {
      read: script => page.evaluate(script), capture: async () => { throw new Error('Unexpected slide capture') },
    })
    const pkg = new OfficePackage(result.bytes), part = 'word/document.xml'
    const links = pkg.relationships(part), xml = pkg.xml(part)
    const images = await Promise.all(descendants(xml, NS.drawing, 'blip').map(async picture => {
      const bytes = pkg.parts[links.get(picture.getAttribute('r:embed')!)!]
      const { width, height } = await sharp(bytes).metadata()
      const { left, right } = await pictureSamples(bytes)
      return [width, height, left, right]
    }))
    const red = [255, 0, 0, 255], blue = [0, 0, 255, 255]
    const normal = [200, 100, blue, red], flipped = [200, 100, red, blue], cropped = [100, 100, blue, blue]
    expect(images).toEqual([flipped, normal, cropped, normal, cropped, flipped, normal, cropped])
    expect(result.warnings).toEqual([])
  } finally { await browser.close() }
}, 15000)

it('keeps only masked photos in the PowerPoint background and preserves uncovered pictures as objects', async () => {
  const { project } = glxObservationFixture('局部遮挡')
  const plan = glxPrintPlan(project, { type: 'print', output: 'pptx', paper: 'A4', landscape: true, fit: 'contain' })
  const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'blue' } })
    .extend({ right: 100, background: 'red' }).png().toBuffer()
  const picture = (label: string) => `<img alt="${label}" src="data:image/png;base64,${png.toString('base64')}">`
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 640, height: 360 } })
    await page.setContent(`<style>body{margin:0}article{width:640px;height:360px}
      section{position:absolute;left:40px;width:200px;height:100px}img{display:block;object-fit:none}
      .cover{position:absolute;left:120px;top:-4px;width:140px;height:108px;background:white}
      .pseudo .cover{background:transparent}.pseudo .cover::after{content:"";position:absolute;inset:0;background:white}
      .answer::after{content:"";position:absolute;inset:0 0 0 60%;background:white;pointer-events:none}
      .clear img{position:relative}.clear::after{content:'图注';background:white}
      </style><article>
      <section style="top:10px">${picture('同级遮挡')}<div class="cover"></div></section>
      <section style="top:120px" class="answer">${picture('父级遮挡')}</section>
      <section style="top:10px;left:340px" class="pseudo">${picture('同级伪元素')}<div class="cover"></div></section>
      <section class="clear" style="top:230px"><div class="cover"></div>${picture('未遮挡')}</section>
      </article>`)
    const result = await glxOfficeOutput(plan, 'pptx', {
      read: script => page.evaluate(script),
      capture: (width, height) => page.screenshot({ clip: { x: 0, y: 0, width, height } }),
    })
    const pkg = new OfficePackage(result.bytes), part = 'ppt/slides/slide1.xml', xml = pkg.xml(part)
    const pictures = descendants(xml, NS.slide, 'pic')
    expect(pictures).toHaveLength(1)
    expect(descendants(pictures[0], NS.slide, 'cNvPr')[0].getAttribute('name')).toBe('未遮挡')
    const background = descendants(descendants(xml, NS.slide, 'bg')[0], NS.drawing, 'blip')[0]
    const data = pkg.parts[pkg.relationships(part).get(background.getAttribute('r:embed')!)!]
    for (const [left, top] of [[40, 10], [40, 120], [340, 10]]) {
      const area = await sharp(data).extract({ left, top, width: 200, height: 100 }).png().toBuffer()
      const samples = await pictureSamples(area)
      expect(samples.left).toEqual([0, 0, 255, 255])
      expect(samples.right).toEqual([255, 255, 255, 255])
    }
    for (const label of ['同级遮挡', '父级遮挡', '同级伪元素']) expect(result.warnings.join()).toContain(label + '的图片样式保留在底图中')
  } finally { await browser.close() }
}, 15000)

it('respects parent masks over scaled iframes without flattening their other pictures', async () => {
  const { project } = glxObservationFixture('跨页遮挡')
  const plan = glxPrintPlan(project, { type: 'print', output: 'pptx', paper: 'A4', landscape: true, fit: 'contain' })
  const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'blue' } })
    .extend({ right: 100, background: 'red' }).png().toBuffer()
  const src = 'data:image/png;base64,' + png.toString('base64')
  const row = (name: string, top: number, sandbox = '') =>
    '<section style="top:' + top + 'px"><div class="behind"></div><iframe ' + sandbox +
    ' srcdoc="<body style=margin:0><img alt=' + name + '遮挡 src=' + src + '><img style=margin-left:50px alt=' + name +
    '保留 src=' + src + '>"></iframe><div class="cover"></div></section>'
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 640, height: 360 } })
    await page.setContent('<style>body{margin:0}article{width:640px;height:360px}' +
      'section{position:absolute;left:40px}iframe{border:0;position:absolute;width:500px;height:120px;transform-origin:0 0;transform:scale(.8)}' +
      'section div{position:absolute;top:-4px;width:90px;height:90px;background:white;pointer-events:none}' +
      '.cover{left:96px}.behind{left:280px}</style><article>' + row('同源', 10) + row('沙箱', 160, 'sandbox') + '</article>')
    const before = await page.screenshot()
    const result = await glxOfficeOutput(plan, 'pptx', {
      read: script => page.evaluate(script),
      readFrame: (indices, script) => indices.reduce((frame, i) => frame.childFrames()[i]!, page.mainFrame()).evaluate(script),
      capture: (width, height) => page.screenshot({ clip: { x: 0, y: 0, width, height } }),
    })
    const pkg = new OfficePackage(result.bytes), part = 'ppt/slides/slide1.xml', xml = pkg.xml(part)
    const background = descendants(descendants(xml, NS.slide, 'bg')[0], NS.drawing, 'blip')[0]
    const data = pkg.parts[pkg.relationships(part).get(background.getAttribute('r:embed')!)!]
    for (const top of [10, 160]) for (const source of [before, data]) {
      const pixels = await pictureSamples(await sharp(source).extract({ left: 40, top, width: 160, height: 80 }).png().toBuffer())
      expect(pixels.left).toEqual([0, 0, 255, 255])
      expect(pixels.right).toEqual([255, 255, 255, 255])
    }
    expect(descendants(xml, NS.slide, 'pic').map(pic => descendants(pic, NS.slide, 'cNvPr')[0].getAttribute('name')))
      .toEqual(['同源保留', '沙箱保留'])
    for (const label of ['同源遮挡', '沙箱遮挡']) expect(result.warnings.join()).toContain(label + '的图片样式保留在底图中')
  } finally { await browser.close() }
}, 15000)

it('clips editable PowerPoint pictures at rounded image, parent and ancestor edges', async () => {
  const { project } = glxObservationFixture('圆形观察窗')
  const plan = glxPrintPlan(project, { type: 'print', output: 'pptx', paper: 'A4', landscape: true, fit: 'contain' })
  const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'blue' } }).png().toBuffer()
  const picture = `<img src="data:image/png;base64,${png.toString('base64')}">`
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 480, height: 180 } })
    await page.setContent(`<style>body{margin:0}article{display:flex;height:180px}
      section{width:100px;height:100px;overflow:hidden}
      section:first-child{border-radius:50px}section:nth-child(2){border-radius:50%}
      section:nth-child(3),section:last-child img{border-radius:calc(50% - 1px)}</style>
      <article><section>${picture}</section><section><div>${picture}</div></section>
        <section>${picture}</section><section>${picture}</section></article>`)
    for (const section of await page.locator('section').all()) {
      const sample = await pictureSamples(await section.screenshot())
      expect(sample.corner).toEqual([255, 255, 255, 255])
      expect(sample.left).toEqual([0, 0, 255, 255])
    }
    const result = await glxOfficeOutput(plan, 'pptx', {
      read: script => page.evaluate(script),
      capture: (width, height) => page.screenshot({ clip: { x: 0, y: 0, width, height } }),
    })
    const pkg = new OfficePackage(result.bytes), part = 'ppt/slides/slide1.xml'
    const links = pkg.relationships(part), pictures = descendants(pkg.xml(part), NS.slide, 'pic')
    expect(pictures).toHaveLength(4)
    for (const picture of pictures) {
      const id = descendants(picture, NS.drawing, 'blip')[0]!.getAttribute('r:embed')!
      const sample = await pictureSamples(pkg.parts[links.get(id)!])
      expect(sample.left).toEqual([0, 0, 255, 255])
      expect(sample.corner[3]).toBe(0)
    }
  } finally { await browser.close() }
}, 15000)

it('keeps ordinary handout images in their cells and excludes invisible answers', async () => {
  const { project } = glxObservationFixture('看图填表')
  const plan = glxPrintPlan(project, { type: 'print', output: 'docx', paper: 'A4', landscape: false, fit: 'contain' })
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#cb3012' } }).png().toBuffer()
  const img = `<img width="32" height="32" alt="信号灯" src="data:image/png;base64,${png.toString('base64')}">`
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(`<article><p>示范${img}</p><table>
      <tbody><tr><td colspan="2">看图<b>${img}</b>填表</td></tr>
      <tr><td>${img}</td><td><span style="opacity:0">2${img}</span>13</td></tr></tbody>
      <tbody style="opacity:0"><tr><td>答案</td><td>${img}</td></tr></tbody>
    </table></article>`)
    expect(await page.locator('img').evaluateAll(nodes => nodes.map(img => (img as HTMLImageElement).naturalWidth)))
      .toEqual([32, 32, 32, 32, 32])
    const result = await glxOfficeOutput(plan, 'docx', {
      read: script => page.evaluate(script), capture: async () => { throw new Error('Unexpected slide capture') },
    })
    expect(result.warnings).toEqual([])
    const pkg = new OfficePackage(result.bytes), part = 'word/document.xml'
    const xml = pkg.xml(part), cells = descendants(xml, NS.word, 'tc')
    expect(cells.map(cell => textOf(cell, NS.word))).toEqual(['看图填表', '', '13'])
    expect(cells.map(cell => descendants(cell, NS.word, 'drawing').length)).toEqual([1, 1, 0])
    expect(descendants(cells[0], NS.word, 'r').map(run => textOf(run, NS.word) || '图')).toEqual(['看图', '图', '填表'])
    const pictures = descendants(xml, NS.drawing, 'blip')
    expect(pictures).toHaveLength(3)
    const links = pkg.relationships(part)
    for (const picture of pictures) {
      const image = links.get(picture.getAttribute('r:embed')!)!
      expect(await sharp(pkg.parts[image]).metadata()).toMatchObject({ format: 'png', width: 32, height: 32 })
    }
  } finally { await browser.close() }
}, 15000)

it('pads trailing hidden-origin vertical merges so later continuations stay in their column', async () => {
  const { project } = glxObservationFixture('尾部隐藏跨行占位')
  const plan = glxPrintPlan(project, { type: 'print', output: 'docx', paper: 'A4', landscape: false, fit: 'contain' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(`<article><table><tbody>
      <tr><td>A</td><td>B</td><td rowspan="3">C</td></tr>
      <tr style="visibility:hidden"><td>X</td><td rowspan="2">H</td></tr>
      <tr><td>D</td></tr>
    </tbody></table></article>`)
    const result = await glxOfficeOutput(plan, 'docx', {
      read: script => page.evaluate(script), capture: async () => { throw new Error('Unexpected slide capture') },
    })
    const xml = new OfficePackage(result.bytes).xml('word/document.xml')
    const rows = descendants(xml, NS.word, 'tr').map(r => descendants(r, NS.word, 'tc'))
    expect(rows[0]!.map(c => textOf(c, NS.word))).toEqual(['A', 'B', 'C'])
    expect(rows[1]!.map(c => textOf(c, NS.word))).toEqual(['D', '', ''])
    expect(descendants(rows[1]![2]!, NS.word, 'vMerge')[0]?.getAttribute('w:val')).toBe('continue')
  } finally { await browser.close() }
}, 15000)

it('emits a placeholder for a rightmost hidden-origin vertical merge', async () => {
  const { project } = glxObservationFixture('最右列隐藏跨行')
  const plan = glxPrintPlan(project, { type: 'print', output: 'docx', paper: 'A4', landscape: false, fit: 'contain' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(`<article><table><tbody>
      <tr><td>A</td><td>B</td></tr>
      <tr style="visibility:hidden"><td>X</td><td rowspan="2">H</td></tr>
      <tr><td>D</td></tr>
    </tbody></table></article>`)
    const result = await glxOfficeOutput(plan, 'docx', {
      read: script => page.evaluate(script), capture: async () => { throw new Error('Unexpected slide capture') },
    })
    const xml = new OfficePackage(result.bytes).xml('word/document.xml')
    const rows = descendants(xml, NS.word, 'tr').map(r => descendants(r, NS.word, 'tc'))
    expect(rows[0]!.map(c => textOf(c, NS.word))).toEqual(['A', 'B'])
    expect(rows[1]!.map(c => textOf(c, NS.word))).toEqual(['D', ''])
  } finally { await browser.close() }
}, 15000)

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

it('preserves rotated HTML runs, cropped photos and whole media as separate PowerPoint objects', async () => {
  const photo = await sharp({ create: { width: 150, height: 80, channels: 3, background: '#00ff00' } }).png().toBuffer()
  const { project } = glxObservationFixture('图文展示', ['first'], ({ deck, files, canvas }) => {
    Object.assign(deck.pages[0]!, { width: 800, height: 450 })
    files['first.html'] = `<div style="position:absolute;top:20px;left:60px;width:60px;height:80px;overflow:hidden">
      <img alt="裁取局部" width="100" height="80" style="object-fit:cover;border-radius:16px" src="data:image/png;base64,${photo.toString('base64')}"></div>
      <iframe sandbox style="position:absolute;left:405px;top:310px;width:300px;height:100px;border:0"
        srcdoc="<p>被遮住</p><div style='position:fixed;inset:0;background:white;padding:20px'>欢迎进入</div>"></iframe>
      <video width="200" height="120" style="position:absolute;top:130px;left:30px" title="整段" src="data:video/mp4;base64,AAAAIGZ0eXBpc29t"></video>
      <audio controls style="position:absolute;top:300px;left:20px" title="节选" data-clip-start="1" src="data:audio/mpeg;base64,SUQz"></audio>`
    files['card.html'] = `<body style="display:grid;place-items:center;height:100vh;margin:0">
      <strong style="rotate:8deg;text-shadow:1px 2px 3px #0004;text-transform:uppercase">hello</strong></body>`
    canvas.blocks = [{ id: 'card', pageId: 'first', path: 'card.html', shared: false,
      rotation: 12, frame: { x: 350, y: 120, w: 260, h: 140, z: 1 } }]
  })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    const plan = glxPrintPlan(project, { type: 'print', output: 'pptx', paper: 'A4', landscape: true, fit: 'contain' })
    await page.setContent((await compileDelivery(project, { forceShell: true })).html)
    await page.evaluate(glxPrintScript(plan))
    const result = await glxOfficeOutput(plan, 'pptx', {
      read: script => page.evaluate(script),
      readFrame: (indices, script) => indices.reduce((frame, i) => frame.childFrames()[i]!, page.mainFrame()).evaluate(script),
      capture: (width, height) => page.screenshot({ clip: { x: 0, y: 0, width, height } }),
    })
    const pkg = new OfficePackage(result.bytes)
    const xml = pkg.xml('ppt/slides/slide1.xml')
    expect(textOf(xml, NS.drawing)).toContain('HELLO')
    expect(textOf(xml, NS.drawing)).toContain('欢迎进入')
    expect(textOf(xml, NS.drawing)).not.toContain('被遮住')
    const transform = descendants(xml, NS.drawing, 'xfrm').find(t => t.hasAttribute('rot'))
    expect(Number(transform?.getAttribute('rot')) / 60000).toBeCloseTo(20, 2)
    expect(descendants(xml, NS.drawing, 'outerShdw')).toHaveLength(1)
    expect(descendants(xml, NS.slide, 'pic')).toHaveLength(2)
    const crop = Object.entries(pkg.parts).find(([name]) => /^ppt\/media\/image-1-\d+\.png$/.test(name))
    const info = await sharp(crop![1]).metadata()
    expect(info.width! / info.height!).toBeCloseTo(.75, 1)
    expect((await sharp(crop![1]).stats()).isOpaque).toBe(false)
    expect(descendants(xml, NS.drawing, 'videoFile')).toHaveLength(1)
    expect(descendants(xml, NS.drawing, 'audioFile')).toHaveLength(0)
    expect(Object.keys(pkg.parts).filter(key => /\.mp[34]$/.test(key))).toHaveLength(1)
    expect(result.warnings.join()).toMatch(/节选.*剪辑/)
    expect(result.warnings.join()).toContain('已嵌入 1 项')
  } finally { await browser.close() }
}, 15000)
