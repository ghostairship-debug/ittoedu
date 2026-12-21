// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { applyHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'
import { launchTestChromium } from '../helpers/launchTestChromium'

const inputs = 'tests/fixtures/htmlAssemblyFidelity20261015.inputs.json'
const viewport = { width: 1280, height: 720 }

async function measure(page: Page, selector: string) {
  return page.locator(selector).evaluate(node => {
    const { x, y, width, height } = node.getBoundingClientRect()
    const { font, lineHeight, color } = getComputedStyle(node)
    return { x, y, width, height, font, lineHeight, color }
  })
}

it.each(['cover', 'program'] as const)('keeps the frozen %s layout after edits on both sides of a GLX reopen', async name => {
  const html = JSON.parse(await readFile(inputs, 'utf8'))[name] as string
  const f = await htmlGlxFixture(html)
  const initial = await f.workflow({ content: html })
  const { manifest, deck } = modelToProjectData(initial.model)
  const path = manifest.entry
  const patch = async (id: string, oldText: string, newText: string) => {
    const run = await f.edit(id)
    expect(await run('file.patch', { path, oldText, newText })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  }
  const warm = name === 'cover' ? ['天下拼图', '天下新图'] as const : ['检查并记录', '检查与记录'] as const
  const cold = name === 'cover' ? ['有证据，也有代价', '有证据，也有取舍'] as const : ['当前结果', '本轮结果'] as const
  await patch(initial.documentId, warm[0], warm[1])
  const saved = f.file('draft.glx')
  await f.host.saveGlx(initial.documentId, saved)
  await f.host.operate({ type: 'close', documentId: initial.documentId })
  const reopened = await f.host.open(saved)
  expect(reopened.dirty).toBe(false)
  expect(modelToProjectData(reopened.model).files[path]).toContain(warm[1])
  await patch(reopened.documentId, cold[0], cold[1])

  const project = await f.reopen(reopened.documentId)
  expect(project.files[path]).toBe(html.replace(warm[0], warm[1]).replace(cold[0], cold[1]))
  expect(project.deck.pages).toEqual(deck.pages)
  const reader = await f.offline(project)
  await reader.setViewportSize(viewport)
  const reference = await reader.context().browser()!.newPage({ viewport, offline: true })
  await reference.setContent(html)
  const selector = name === 'cover' ? 'small' : 'iframe[title="变法议事局部实验"]'
  expect(await reader.locator(selector).count()).toBe(1)
  const actual = await measure(reader, selector)
  expect(actual).toEqual(await measure(reference, selector))
  await reference.close()
  if (name === 'cover') {
    expect(await reader.locator('h1').innerText()).toBe(warm[1])
    expect(await reader.locator('small').innerText()).toContain(cold[1])
  } else {
    expect(actual).toMatchObject({ width: 1172, height: 490 })
    expect(await reader.locator('h1').innerText()).toContain('两项改革')
    const frame = reader.frameLocator(selector)
    const check = frame.getByRole('button', { name: warm[1] })
    const result = frame.locator('#result')
    await check.click()
    expect(await result.innerText()).toContain('请选择恰好两项改革')
    for (const index of [0, 1]) {
      await frame.getByRole('checkbox').nth(index).check()
      await frame.locator('#r' + index).selectOption(String(index))
    }
    await check.click()
    expect(await result.locator('.ok').count()).toBe(2)
    await frame.getByRole('button', { name: '清除本轮配置' }).click()
    await frame.getByRole('button', { name: cold[1] }).click()
    expect(await result.innerText()).toContain('已清除本轮配置')
    await frame.getByRole('button', { name: '本页记录' }).click()
    await frame.getByRole('button', { name: '回看第1轮' }).click()
    expect(await result.innerText()).toContain('奖励耕织 → 农户')
    expect(await result.innerText()).toContain('军功爵 → 士卒')
  }
}, 30_000)

it('preserves multi-line inline formatting, selector order and containing blocks through a local source edit', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport })
    page.setDefaultTimeout(4000)
    for (const name of ['formatting', 'selector', 'positioned'] as const) {
      const html = name === 'formatting'
        ? '<style>p{width:100px}</style><p>Text <b>bold words across many separate lines</b> end.</p>'
        : name === 'selector'
          ? '<style>.local{width:400px;height:180px}.local iframe:nth-child(2){width:350px;height:120px}</style><h1>Independent title</h1><section class="local"><p>Preceding sibling</p><iframe srcdoc="<p>live</p>"></iframe></section>'
          : '<style>main{position:relative;width:600px;height:300px}section{width:200px;height:180px}small{font:18px/1.5 Arial}i{position:absolute;right:0;bottom:0;width:20px;height:20px}</style><h1>Independent title</h1><main><section><p>block before</p><small>line 1<br>line 2<br>line 3</small><i></i></section></main>'
      const original = name === 'formatting' ? 'Text ' : 'Independent title'
      const from = html.indexOf(original)
      const text = name === 'formatting' ? 'Note ' : 'Edited title'
      const edit = applyHtmlSourceEdit(html, { type: 'text', target: { kind: 'text', from, to: from + original.length }, text })
      if (!edit.ok) throw new Error(edit.message)
      await page.setContent((await compileDelivery(edit.source)).html)
      if (name === 'formatting') {
        expect(await page.locator('p').innerText()).toContain('Note bold words')
        expect(await page.locator('b').evaluate(el => el.getClientRects().length)).toBeGreaterThan(1)
        expect(await page.locator('b').evaluate(el => getComputedStyle(el).fontWeight)).toBe('700')
        continue
      }
      expect(await page.locator('h1').innerText()).toBe(text)
      if (name === 'selector') {
        expect(await page.locator('iframe').evaluate(el => [el.clientWidth, el.clientHeight])).toEqual([350, 120])
        expect(await page.frameLocator('iframe').locator('p').innerText()).toBe('live')
      } else {
        const main = await measure(page, 'main'), corner = await measure(page, 'i')
        expect(corner.x + corner.width).toBe(main.x + main.width)
        expect(corner.y + corner.height).toBe(main.y + main.height)
        const lines = await page.locator('small').evaluate(node => new Set([...node.getClientRects()].map(rect => rect.top)).size)
        expect(lines).toBe(3)
      }
    }
  } finally { await browser.close() }
}, 20_000)

it('keeps an editable chart and table in their authored grid and preserves unrelated JSON through undo, redo and cold open', async () => {
  const expression = { title: '用水比较', categories: ['修复前', '修复后'], values: [30, 18] }
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;font:20px/1.4 Arial}h1{font-size:32px;margin:20px 30px}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:20px;padding:0 30px}
    .grid>*{width:100%;height:180px;min-width:0}.ordinary{border-collapse:collapse}
  </style><h1>测量与专业内容</h1><div class="grid">
    <svg id="chart" viewBox="0 0 600 180"></svg>
    <table id="table"><thead><tr><th>方案</th><th>每日升数</th></tr></thead><tbody></tbody></table></div>
    <table class="ordinary"><tr><td>普通 HTML 表格保持 Web</td></tr></table>
    <script id="water" type="application/json">${JSON.stringify(expression)}</script>
    <script id="unrelated" type="application/json">{"marker":"independent-json-kept","values":[1,2]}</script>
    <div hidden><script id="unused" type="application/json">{"nativeType":"unknown","title":"hidden-declaration-kept"}</script></div>
    <script>
      const data = JSON.parse(document.getElementById('water').textContent)
      data.values.forEach((value,i) => {
        const rect = document.createElementNS('http://www.w3.org/2000/svg','rect')
        rect.setAttribute('x',100 + i * 200); rect.setAttribute('width',100)
        rect.setAttribute('height',value * 5); rect.setAttribute('y',180 - value * 5)
        rect.setAttribute('fill','#168071')
        document.getElementById('chart').append(rect)
        const row = document.querySelector('#table tbody').insertRow()
        row.insertCell().textContent = data.categories[i]
        row.insertCell().textContent = value
      })
    </script>`
  const f = await htmlGlxFixture(html)
  const initial = await f.workflow({ content: html })
  const session = f.host.registry.get(initial.documentId)
  const edit = await f.edit(initial.documentId)
  const path = modelToProjectData(initial.model).manifest.entry
  const oldText = '"values":[30,18]', newText = '"values":[30,21]'
  expect(await edit('file.patch', { path, oldText, newText })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(session.read().undoDepth).toBe(initial.undoDepth + 1)
  for (const type of ['undo', 'redo'] as const) {
    expect(await session.execute({ documentId: initial.documentId, epoch: initial.epoch, baseRevision: session.read().revision,
      operationId: randomUUID(), actor: 'human', mutation: { type } })).toMatchObject({ status: 'applied' })
    expect(modelToProjectData(session.read().model).files[path]).toBe(type === 'undo' ? html : html.replace(oldText, newText))
  }
  const project = await f.reopen(initial.documentId)
  expect(project.files[path]).toBe(html.replace(oldText, newText))
  const page = await f.offline(project)
  await page.setViewportSize(viewport)
  const chart = await measure(page, '#chart'), table = await measure(page, '#table')
  expect(chart).toMatchObject({ x: 30, width: 600, height: 180 })
  expect(table).toMatchObject({ x: 650, y: chart.y, width: 600, height: 180 })
  expect(await page.locator('#chart rect').evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().height))).toEqual([150, 105])
  expect(await page.locator('#table tbody td').allTextContents()).toEqual(['修复前', '30', '修复后', '21'])
  expect(await page.locator('.ordinary').innerText()).toBe('普通 HTML 表格保持 Web')
  expect(JSON.parse((await page.locator('#unrelated').textContent())!)).toEqual({ marker: 'independent-json-kept', values: [1, 2] })
  expect(JSON.parse((await page.locator('#unused').textContent())!)).toEqual({ nativeType: 'unknown', title: 'hidden-declaration-kept' })
}, 30_000)
