// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { compileDelivery } from '../../src/core/delivery'
import { compileHtml, ReaderSources } from '../../src/core/delivery/html'
import { launchTestChromium } from '../helpers/launchTestChromium'

const entry = 'web/birds/index.html'
function project(files: Record<string, string>) {
  return modelToProjectData(createGlxModel({ title: '候鸟普查', entry, files: Object.fromEntries(
    Object.entries(files).map(([path, text]) => ['web/birds/' + path, Buffer.from(text)]),
  ) }))
}

it('uses each child document for fetch and the shared module for import.meta.url in a GLX reader', async () => {
  const card = '<button disabled>查读数</button><output></output><script type="module" src="/label.js"></script>'
  const code = `const reading = await fetch('./reading.json').then(r => r.json())
    const unit = await fetch(new URL('./unit.txt', import.meta.url)).then(r => r.text())
    const button = document.querySelector('button')
    button.onclick = () => document.querySelector('output').textContent = reading.value + unit
    button.disabled = false`
  const data = project({
    'index.html': '<iframe title="北" src="/north/count.html"></iframe><iframe title="南" src="./south/count.html"></iframe>',
    'north/count.html': card, 'south/count.html': card,
    'north/reading.json': '{"value":"北湾 37"}', 'south/reading.json': '{"value":"南湾 45"}',
    'unit.txt': '只', 'label.js': code,
  })
  const reader = await compileDelivery(data)
  expect(data.files['web/birds/label.js']).toBe(code)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(reader.html)
    for (const [bay, expected] of [['北', '北湾 37只'], ['南', '南湾 45只']]) {
      const card = page.frameLocator('iframe[title="' + bay + '"]')
      await card.getByRole('button', { name: '查读数' }).click({ timeout: 5000 })
      expect(await card.locator('output').innerText()).toBe(expected)
    }
  } finally { await browser.close() }
}, 20000)

it('preserves workbook responses, local bindings, optional requests and pre-embedded data', async () => {
  const data = project({
    'index.html': '<script data-guoling-workbook-snapshot="workbook.json">window.loaded=true</script>' +
      '<script>window.book=()=>fetch("./workbook.json")</script>',
    'workbook.json': '{"private":true}',
  })
  const sources = new ReaderSources(data)
  const reader = await compileHtml(String(data.files[entry]), entry, sources)
  expect(reader).toContain('./workbook.json')
  expect(reader).not.toContain('data:application/json')
  const other = `function test(fetch) { return fetch('./workbook.json') }`
  const optional = `fetch('./missing.json').catch(() => null)`
  const options = `fetch('./workbook.json', { method: 'POST' })`
  const existing = `fetch('data:text/plain;base64,eA==')`
  for (const code of [other, optional, options, existing]) {
    expect(sources.scriptResources(code, { owner: entry, workbookResponse: false })).toBe(code)
  }
  expect(sources.diagnostics).toEqual(['脚本数据未找到，保留原请求 ./missing.json'])
})
