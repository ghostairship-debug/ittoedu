// @vitest-environment node
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { chromium, type Browser, type Page } from '@playwright/test'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { observeRenderedContent, type RenderedContentObservation } from '../../src/shared/workbench/renderedContent'
import { evaluateNecessaryConditions } from '../../src/main/workbench/execution/creationRequirements'
import type { CreationCandidateScope } from '../../src/shared/workbench/creationWorkflow'
import type { ObservationResult } from '../../src/shared/workbench/toolPorts'

let browser: Browser, page: Page
const observations: unknown[] = []
const directory = path.resolve('output/creation-remediation-20261111/workflow-entry/rendered-content-browser', 'run-' + Date.now())
beforeAll(async () => {
  await mkdir(directory, { recursive: true })
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
    : existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }) })
  const context = await browser.newContext({ viewport: { width: 800, height: 600 }, offline: true })
  page = await context.newPage()
}, 30_000)
afterAll(async () => {
  await writeFile(path.join(directory, 'observations.json'), JSON.stringify({ browser: browser?.version(), observations }, null, 2))
  console.log(JSON.stringify({ renderedContentEvidence: directory, browser: browser?.version() }))
  await browser?.close()
})

async function content(body: string) {
  await page.setContent('<!doctype html><html lang="en"><head><style>body{margin:20px;font:24px/1.4 Arial,sans-serif}input,textarea,select{font:24px/1.4 Arial,sans-serif;box-sizing:border-box;margin:8px 0;padding:6px;border:1px solid #333}h1,h2,p{margin:8px 0}</style></head><body>' + body + '</body></html>')
  await page.evaluate(async () => { await document.fonts.ready })
}
async function observe(label: string) {
  const result = await page.evaluate(async source => {
    const controls = () => [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input,textarea,select')].map(element => ({
      tag: element.tagName, type: element.type, value: element.value, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
      clientHeight: element.clientHeight, scrollHeight: element.scrollHeight, scrollLeft: element.scrollLeft, scrollTop: element.scrollTop,
    }))
    const before = { html: document.documentElement.outerHTML, controls: controls(), active: document.activeElement?.outerHTML }
    const mutations: string[] = [], observer = new MutationObserver(records => mutations.push(...records.map(record => record.type)))
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
    const facts = (0, eval)('(' + source + ')()') as RenderedContentObservation
    await Promise.resolve(); observer.disconnect()
    return { facts, mutations, before, after: { html: document.documentElement.outerHTML, controls: controls(), active: document.activeElement?.outerHTML } }
  }, observeRenderedContent.toString())
  observations.push({ label, ...result })
  expect(result.mutations).toEqual([])
  expect(result.after).toEqual(result.before)
  return result.facts
}
function verdict(facts: RenderedContentObservation, text: string) {
  const scope: CreationCandidateScope = { path: 'page.json', documentId: 'doc', epoch: 'epoch', revision: 1,
    target: { kind: 'container', container: { kind: 'surface', surfaceId: 'surface' } }, version: 'sha256:' + 'a'.repeat(64), files: [] }
  const observation: ObservationResult = { source: 'isolated-published',
    identity: { documentId: 'doc', epoch: 'epoch', revision: 1, locationId: 'surface' }, coverage: { width: 800, height: 600 },
    structure: [], diagnostics: [], renderedContent: facts,
    image: { resourceId: 'chromium-fixture', mimeType: 'image/png', width: 800, height: 600, byteLength: 0 } }
  return evaluateNecessaryConditions({ criteria: '指定文字确实完整可见。', checks: [],
    conditions: [{ id: 'required', kind: 'visible-text', text, description: '指定文字完整。' }] }, [scope], new Map(),
  new Map([[scope.path, observation]])).verdict
}

it('joins rich inline boxes while keeping different paragraphs separate and clipping only the required substring', async () => {
  await content('<h1>能量<span>守恒</span></h1><h2><span style="display:inline-block">质量</span><span style="display:inline-flex">平衡</span></h2>'
    + '<p>段落甲</p><p>段落乙</p><p style="width:110px;white-space:nowrap;overflow:hidden">ABC <span>TAILTAILTAIL</span></p>')
  const facts = await observe('rich-inline-and-paragraphs')
  expect(verdict(facts, '能量守恒')).toBe('pass'); expect(verdict(facts, '质量平衡')).toBe('pass')
  expect(verdict(facts, '段落甲段落乙')).toBe('blocking')
  expect(verdict(facts, 'ABC')).toBe('pass'); expect(verdict(facts, 'TAILTAILTAIL')).toBe('blocking')
})

it('reads the current visible input, textarea and selected label, with actual simple text transforms', async () => {
  await content('<input id="budget" value="1000" style="width:220px;height:52px"><br>'
    + '<textarea id="advice" style="width:380px;height:100px">旧建议</textarea><br>'
    + '<select id="choice" style="width:240px;height:52px"><option value="hard">硬地</option><option value="grass">草地</option></select>'
    + '<p style="text-transform:uppercase">Energy</p><p style="text-transform:lowercase">RESULT</p>')
  await page.locator('#budget').fill('8000'); await page.locator('#advice').fill('保留通行空间')
  await page.locator('#choice').selectOption('grass')
  const facts = await observe('current-form-values-and-case')
  await page.screenshot({ path: path.join(directory, 'form-values.png') })
  for (const text of ['8000', '保留通行空间', '草地', 'ENERGY', 'result']) expect(verdict(facts, text), text).toBe('pass')
  expect(facts.complete).toBe(true)
  expect(verdict(facts, '旧建议')).toBe('blocking')
})

it('keeps scrolled or clipped controls unverified without scrolling, focusing or mirroring them', async () => {
  await content('<textarea id="clipped" style="width:130px;height:42px;line-height:30px">第一行\n第二行预算8000\n第三行</textarea>'
    + '<input id="narrow" value="LONGVALUE8000123456789" style="width:65px;height:42px">')
  await page.locator('#clipped').evaluate(element => { element.scrollTop = 30 })
  const facts = await observe('clipped-and-scrolled-controls')
  expect(facts.complete).toBe(false)
  expect(verdict(facts, '第二行预算8000')).toBe('unverified')
  expect(verdict(facts, 'LONGVALUE8000123456789')).toBe('unverified')
})

it('does not turn passwords, raster text or unsupported case transforms into a complete negative text proof', async () => {
  await content('<input type="password" value="never-report-password" style="width:220px;height:52px">'
    + '<canvas width="220" height="60"></canvas><p style="text-transform:capitalize">hello world</p>')
  await page.locator('canvas').evaluate(element => {
    const context = (element as HTMLCanvasElement).getContext('2d')!
    context.font = '24px Arial'; context.fillText('图内结论', 0, 35)
  })
  const facts = await observe('unsupported-painted-content')
  expect(facts.complete).toBe(false)
  expect(JSON.stringify(facts)).not.toContain('never-report-password')
  expect(verdict(facts, '图内结论')).toBe('unverified')
  expect(verdict(facts, 'Hello World')).toBe('unverified')
})
