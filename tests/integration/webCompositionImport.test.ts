// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { compileDelivery } from '../../src/core/delivery'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { addGlxPage, importGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { splitHtmlSections } from '../../src/main/workbench/htmlImport/splitHtmlSections'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-html-import-'))
  const host = new DocumentHostService(path.join(root, 'journal'))
  const cold = new DocumentHostService(path.join(root, 'cold'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  return { root, host, cold }
}

it.each([undefined, { width: 720, height: 1280 }])('uses the actual GLX target dimensions for whole and split pages %#', async canvas => {
  const { root, host } = await fixture()
  const opened = await host.createGlx(createGlxModel({ title: '目标页尺寸', canvas }))
  const session = host.registry.get(opened.documentId)
  const html = '<!doctype html><html><body><section><h1>目标页尺寸</h1></section><section><p>内容随当前页面排版。</p></section></body></html>'
  const file = path.join(root, 'lesson.html')
  for (const mode of ['whole', 'sections'] as const) {
    const { sections } = splitHtmlSections(html, mode)
    expect(sections).toHaveLength(mode === 'whole' ? 1 : 2)
    for (const section of sections) {
      await fs.writeFile(file, section.html)
      const result = await addGlxPage(session, { filename: file, pageId: 'start', epoch: opened.epoch, baseRevision: session.readIdentity().revision })
      const project = modelToProjectData(result.model)
      const page = project.deck.pages[1]
      expect(page).toMatchObject(canvas ?? { width: 1280, height: 720 })
      expect(project.files[page.path]).toBe(section.html)
    }
  }
  const { deck } = modelToProjectData(session.read().model)
  expect(new Set(deck.pages.map(page => page.path)).size).toBe(4)
})

it.each(['whole', 'sections'] as const)('imports %s HTML with source, CSS and local media surviving independent cold open', async mode => {
  const { root, host, cold } = await fixture()
  const file = path.join(root, 'lesson.html')
  const image = path.join(root, 'diagram.png')
  const html = '<!doctype html><html lang="zh"><head><style>.lesson{display:grid;grid-template-columns:2fr 3fr;gap:24px}</style></head><body><section id="observe" class="lesson"><h1>观察</h1><img src="diagram.png" alt="示意图"></section><section id="explain"><h1>解释</h1><p>根据观察说明结论。</p></section></body></html>'
  await sharp({ create: { width: 2, height: 3, channels: 4, background: '#336699' } }).png().toFile(image)
  const { sections } = splitHtmlSections(html, mode)
  expect(sections).toHaveLength(mode === 'whole' ? 1 : 2)
  await fs.writeFile(file, sections[0].html)
  const opened = await importGlxOriginal(host, { path: file }, async requested => requested, mode === 'whole')
  const session = host.registry.get(opened.documentId)
  for (const section of sections.slice(1)) {
    await fs.writeFile(file, section.html)
    await addGlxPage(session, { filename: file, pageId: 'start', epoch: opened.epoch, baseRevision: session.readIdentity().revision })
  }
  const archive = path.join(root, '演示.glx')
  await host.saveGlx(opened.documentId, archive)
  await host.operate({ type: 'close', documentId: opened.documentId })
  await fs.unlink(file)
  await fs.unlink(image)
  const project = modelToProjectData((await cold.open(archive)).model)
  expect(project.deck.pages.map(page => project.files[page.path])).toEqual(sections.map(section => section.html))
  const photo = path.posix.join(path.posix.dirname(project.deck.pages[0].path), 'diagram.png')
  expect(await sharp(project.files[photo]).metadata()).toMatchObject({ format: 'png', width: 2, height: 3 })
  const reader = await compileDelivery(project)
  expect(reader.html).toContain('data:image/png;base64,')
  expect(reader.html).toContain('根据观察说明结论')
  expect(reader.html).toContain('grid-template-columns:2fr 3fr')
})

it('runs the imported author script after exporting a standalone reader', async () => {
  const { root, host } = await fixture()
  const file = path.join(root, 'reveal.html')
  const source = '<!doctype html><button onclick="this.textContent=42">揭示</button>'
  await fs.writeFile(file, source)
  const snapshot = await importGlxOriginal(host, { path: file }, async requested => requested)
  const project = modelToProjectData(snapshot.model)
  expect(project.files[project.manifest.entry]).toBe(source)
  const { html } = await compileDelivery(project)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(html)
    const button = page.getByRole('button')
    await button.click({ timeout: 4000 })
    expect(await button.textContent()).toBe('42')
  } finally { await browser.close() }
})
