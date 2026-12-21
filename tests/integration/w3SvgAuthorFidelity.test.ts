// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { importGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: {} }))

it('preserves an authored SVG rectangle and R1 label through GLX import, cold reopen, preview and offline delivery', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-w3-svg-'))
  const host = new DocumentHostService(path.join(directory, 'host')), cold = new DocumentHostService(path.join(directory, 'cold'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 4 })
  })
  const source = await fs.readFile('tests/fixtures/w3-html-semantics/svg.html', 'utf8')
  const input = path.join(directory, 'svg.html'), saved = path.join(directory, 'svg.glx')
  await fs.writeFile(input, source)
  const imported = await importGlxOriginal(host, { path: input }, async filename => filename)
  await host.saveGlx(imported.documentId, saved)
  await host.operate({ type: 'close', documentId: imported.documentId })
  await fs.unlink(input)
  const project = modelToProjectData((await cold.open(saved)).model)
  const entry = project.manifest.entry
  expect(project.files[entry]).toBe(source)
  const preview = await renderGlxSource(project, entry, { mediaUrl: () => '', renderOffice: async () => '' })
  const delivery = await compileDelivery(project)
  expect(delivery.diagnostics).toEqual([])
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  async function painted(html: string) {
    await page.setContent(html)
    return page.evaluate(async () => {
      await document.fonts.ready
      const box = (id: string) => {
        const element = document.querySelector<SVGGraphicsElement>('#' + id)!
        const { x, y, width, height } = element.getBBox()
        const style = getComputedStyle(element)
        return { x, y, width, height, text: element.textContent, namespace: element.namespaceURI,
          fill: style.fill, display: style.display, visibility: style.visibility }
      }
      return { rect: box('resistor'), label: box('resistor-label') }
    })
  }
  const bare = await painted(source)
  expect(bare.rect).toMatchObject({ width: 140, height: 48, fill: 'rgb(204, 238, 255)' })
  expect(bare.label).toMatchObject({ text: 'R1', visibility: 'visible', fill: 'rgb(18, 52, 86)' })
  expect(bare.label.width).toBeGreaterThan(0)
  expect(bare.label.display).not.toBe('none')
  expect(await painted(preview)).toEqual(bare)
  expect(await painted(delivery.html)).toEqual(bare)
  expect(errors).toEqual([])
}, 30_000)
