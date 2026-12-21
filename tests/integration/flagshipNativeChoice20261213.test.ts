// @vitest-environment node
import { promises as fs } from 'node:fs'
import { expect, it } from 'vitest'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

function question(prompt: string, options: string[], minHeight: number, margin = 0) {
  return `<form class="question" style="min-height:${minHeight}px;margin-top:${margin}px">
    <fieldset><legend>${prompt}</legend>
      ${options.map((option, i) => `<label><input type="radio" name="choice" value="${i}">${option}</label>`).join('')}
    </fieldset>
    <output style="display:block;min-height:1.5em"></output>
  </form>`
}

const feedback = `<script>
document.querySelector('.question').addEventListener('change', event => {
  const text = event.target.parentElement.textContent
  const output = event.currentTarget.querySelector('output')
  output.textContent = text === '可照发' ? '请再核对' : text === '暂不照发' ? '需要看分线记录' : '已选择' + text
})
</script>`

const choice = `<style>
  html,body{width:100%;height:100%;margin:0}*{box-sizing:border-box}
  .page{width:100%;height:100%;position:relative;padding:55px 80px;background:linear-gradient(#183346,#102832);color:white}
  .page::before{content:"";position:absolute;inset:20px;border:1px solid gold;pointer-events:none}
  .columns{display:grid;grid-template-columns:1fr 1fr;gap:34px}
  .masthead{display:flex;letter-spacing:.16em;text-transform:uppercase;font-size:12px}
  h2{font-size:clamp(30px,4vw,52px);font-weight:600}
  .card{padding:18px 20px;border:1px solid gray;margin-bottom:16px}
  .nav{display:flex;position:absolute;left:80px;right:80px;bottom:32px;justify-content:space-between}
  button:hover{color:red}
</style>
<section class="page">
  <header class="masthead"><span>夜班编辑部</span></header>
  <div class="columns"><div><h2>汇总记录</h2></div><div>
    <div class="card"><p>判断</p>${question('能照发吗？', ['可照发', '暂不照发'], 165)}${feedback}</div>
    <div class="card"><label for="note">依据</label><textarea id="note" style="display:block;height:86px;width:100%"></textarea></div>
  </div></div>
  <div class="nav"><span>夜报 · 初审</span><button data-jump="page-2">下一页</button></div>
</section>`

const cover = `<style>
  html,body{--ink:#071522;margin:0;min-height:100%;background:var(--ink);color:white}
  body{background:linear-gradient(90deg,rgba(0,0,0,.7),transparent),url("images/雾港.svg") center / cover fixed no-repeat,var(--ink)}
  main{position:relative;isolation:isolate;min-height:100vh;padding:36px}
  main::before{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(110deg,#05111b66,transparent)}
  p{height:840px}
</style><main><h1>雾港夜报</h1><p>夜班编辑部</p><button data-jump="page-2">下一页</button></main>`

const card = `<style>
body{margin:0;font:18px/1.5 sans-serif}
.card{padding:22px;width:540px;border-radius:18px;box-shadow:0 8px 24px #2223;background:white}
textarea{box-sizing:border-box;width:100%;height:88px}
</style><section><div class="card"><strong>判断</strong>
${question('能照发吗？', ['能', '不能'], 112, 12)}${feedback}
<label for="basis">依据</label><textarea id="basis"></textarea></div></section>`

const labels = `<style>
body{margin:0;font:20px/1.55 sans-serif}
.page:not(.first) .eyebrow{margin-top:10px!important}
.eyebrow,.data-label,.kicker{font-size:14px;letter-spacing:.14em;font-weight:800}
.data-label{display:inline-block;padding:3px 8px;border:1px solid red;font-size:13px}
</style><section class="page"><p class="eyebrow" style="margin-top:24px">先核第一张记录</p>
<div><span class="data-label">实际记录</span></div><div><span class="kicker">待审标题</span></div>
<a href="#end" style="display:inline-block;letter-spacing:.14em;text-shadow:1px 1px red">跳转</a><button id="end">结束</button></section>`

const paper = `<style>
body{margin:0}.scene{background:#effaff;padding:32px}
.sheets{display:grid;grid-template-columns:1fr 1fr;gap:20px}
.sheet{background:white;padding:20px;box-shadow:0 8px 0 #d9f1fb}
.paper{width:260px;height:94px;margin:auto;background:#dff6ff}
.wavy{background:repeating-linear-gradient(135deg,#69bfdf 0 16px,#dff6ff 16px 32px);clip-path:polygon(0 50%,25% 0,50% 50%,75% 0,100% 50%,100% 100%,0 100%)}
</style><div class="scene"><div class="sheets"><div class="sheet"><div class="paper"></div></div>
<div class="sheet"><div class="paper wavy" aria-hidden="true"></div></div></div>
${question('猜一猜', ['平放', '波纹'], 190, 30)}${feedback}<button data-jump="page-2">继续</button></div>`


async function openSlide(source: string) {
  const html = '<!doctype html><meta charset="utf-8">' + source
  const f = await htmlGlxFixture(html)
  const port = f.file('images/雾港.svg')
  const second = '<!doctype html><h1>第二页复核</h1>'
  if (source === cover) {
    await fs.mkdir(f.file('images'))
    await fs.writeFile(port, '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="90"><rect width="90" height="90" fill="orange"/></svg>')
    await fs.writeFile(f.file('稿.md'), [
      '# 夜报', '~~~html', html, '~~~', '# 复核', '~~~html', second, '~~~',
    ].join('\n'))
  }
  const saved = await f.workflow(source === cover ? { pagesFrom: '稿.md' } : { slides: [html, second] })
  if (source === cover) await fs.unlink(port)
  const project = await f.reopen(saved.documentId)
  const page = await f.offline(project)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
  const view = page.frameLocator('[data-page=start] > iframe')
  const next = async () => {
    await view.locator('[data-jump="page-2"]').click()
    const title = page.frameLocator('[data-page=page-2] > iframe').locator('h1')
    await title.waitFor()
    expect(await title.innerText()).toBe('第二页复核')
  }
  return { page, view, next }
}

it('preserves the choice grid, generated border and independent notes across both answers', async () => {
  const { view, next } = await openSlide(choice)
  const note = view.locator('#note')
  const initial = await note.evaluate(el => el.getBoundingClientRect().toJSON())
  await note.fill('请核对分线数据')
  await view.getByRole('radio', { name: '可照发' }).check()
  expect(await view.locator('output').innerText()).toBe('请再核对')
  await view.getByRole('radio', { name: '暂不照发' }).check()
  expect(await view.locator('output').innerText()).toBe('需要看分线记录')
  expect(await note.inputValue()).toBe('请核对分线数据')
  expect(await note.evaluate(el => el.getBoundingClientRect().toJSON())).toEqual(initial)
  const report = await view.locator('.page').evaluate(node => {
    const border = getComputedStyle(node, '::before')
    const question = node.querySelector('form')!.getBoundingClientRect()
    const heading = node.querySelector('h2')!
    return {
      border: border.borderTopWidth, content: border.content, inset: border.top,
      heading: parseFloat(getComputedStyle(heading).fontSize), width: innerWidth,
      gap: question.left - heading.getBoundingClientRect().right,
      display: getComputedStyle(node.querySelector('.masthead span')!).display,
    }
  })
  expect(report).toMatchObject({ border: '1px', content: '""', inset: '20px', display: 'block' })
  expect(report.heading).toBeCloseTo(Math.min(52, Math.max(30, report.width * 0.04)), 1)
  expect(report.gap).toBeCloseTo(34 + 20 + 1)
  await next()
}, 30_000)

it('decodes the cover’s relative background offline and scrolls to the next-page control', async () => {
  const { view, page, next } = await openSlide(cover)
  const button = view.locator('button')
  const report = await button.evaluate(async node => {
    const body = getComputedStyle(document.body)
    const image = new Image()
    image.src = body.backgroundImage.match(/url\("([^"]+)"\)/)?.[1] ?? ''
    await image.decode()
    return { width: image.naturalWidth, height: image.naturalHeight,
      gradient: body.backgroundImage.includes('linear-gradient('),
      fixed: body.backgroundAttachment.split(',').some(value => value.trim() === 'fixed'),
      rootColor: getComputedStyle(document.documentElement).backgroundColor,
      belowFold: node.getBoundingClientRect().top > innerHeight }
  })
  expect(report).toEqual({ width: 90, height: 90, gradient: true, fixed: true, rootColor: 'rgb(7, 21, 34)', belowFold: true })
  const title = view.locator('h1')
  await title.dblclick({ position: { x: 14, y: 18 } })
  expect(await title.evaluate(() => document.getSelection()?.toString().trim().length)).toBeGreaterThan(0)
  await page.mouse.move(700, 500)
  await page.mouse.wheel(0, 1000)
  await expect.poll(() => button.evaluate(node => {
    const { top, bottom } = node.getBoundingClientRect()
    return top > 0 && bottom <= innerHeight && bottom <= document.body.getBoundingClientRect().bottom
  })).toBe(true)
  await next()
}, 30_000)

it('keeps the card’s label, focus, text and controls in flow when changing an ungraded response', async () => {
  const { view, page } = await openSlide(card)
  const note = view.locator('#basis')
  const label = view.locator('label[for="basis"]')
  const original = await note.evaluate(el => el.getBoundingClientRect().toJSON())
  await view.getByRole('radio', { name: '能', exact: true }).check()
  expect(await view.locator('output').innerText()).toBe('已选择能')
  await label.click()
  expect(await note.evaluate(el => el.matches(':focus'))).toBe(true)
  await page.keyboard.type('first')
  await view.getByRole('radio', { name: '不能' }).check()
  expect(await view.locator('output').innerText()).toBe('已选择不能')
  expect(await note.inputValue()).toBe('first')
  expect(await note.evaluate(el => el.getBoundingClientRect().toJSON())).toEqual(original)
  const form = (await view.locator('.question').boundingBox())!
  expect((await label.boundingBox())!.y).toBeGreaterThanOrEqual(form.y + form.height - 1)
  expect(await view.locator('.card').evaluate(el => getComputedStyle(el).boxShadow)).not.toBe('none')
}, 30_000)

it('preserves the authored cascade, text bounds and inline links on the label page', async () => {
  const { view } = await openSlide(labels)
  for (const cls of ['eyebrow', 'data-label', 'kicker']) {
    const report = await view.locator('.' + cls).evaluate(node => {
      const rect = node.getBoundingClientRect(), range = document.createRange()
      range.selectNodeContents(node)
      const text = range.getBoundingClientRect(), style = getComputedStyle(node)
      return { bottom: rect.bottom, height: innerHeight, textBottom: text.bottom, margin: style.marginTop,
        padding: style.paddingTop, border: style.borderBottomWidth, weight: style.fontWeight }
    })
    expect(report.margin, cls).toBe(cls === 'eyebrow' ? '10px' : '0px')
    expect(report.weight, cls).toBe('800')
    expect(report.bottom, cls).toBeLessThanOrEqual(report.height + 1)
    expect(report.textBottom, cls).toBeLessThanOrEqual(report.bottom + 1)
    if (cls === 'data-label') expect(report).toMatchObject({ padding: '3px', border: '1px' })
  }
  const link = view.locator('a[href="#end"]')
  expect(await link.evaluate(node => getComputedStyle(node).display)).toBe('inline-block')
  await link.click()
  await view.locator('#end:target').waitFor()
}, 30_000)

it('keeps the paper cutout, striped paint and choice controls interactive', async () => {
  const { view, next } = await openSlide(paper)
  const wave = await view.locator('.paper.wavy').evaluate(node => {
    const style = getComputedStyle(node)
    const { x, y, width, height } = node.getBoundingClientRect()
    return { clip: style.clipPath, fill: style.backgroundImage, width, height,
      cut: document.elementFromPoint(x + 1, y + 1) !== node,
      visible: document.elementFromPoint(x + width / 2, y + height * 0.75) === node }
  })
  expect(wave.clip).toContain('polygon(')
  expect(wave.fill).toContain('repeating-linear-gradient(')
  expect(wave).toMatchObject({ width: 260, height: 94, cut: true, visible: true })
  await view.getByRole('radio', { name: '波纹' }).check()
  expect(await view.locator('output').innerText()).toBe('已选择波纹')
  await next()
}, 30_000)
