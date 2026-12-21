// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { resolveBundledFontDescriptors } from '../../src/shared/fonts/bundledFontSources'
import { bundledFontOutputManifest } from '../../src/shared/fonts/bundledFontOutputManifest'
import { BundledFontRealmResources } from '../../src/main/workbench/htmlPreview/bundledFontRealmResources'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) {
  if (path.dirname(root) !== os.tmpdir() || !path.basename(root).startsWith('auditfonts-')) throw new Error('unexpected font fixture directory')
  rmSync(root, { recursive: true, force: true })
} })
function fontFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'auditfonts-')); roots.push(root); mkdirSync(path.join(root, 'assets'))
  const family = resolveBundledFontDescriptors(path.resolve('node_modules')).find(family => family.family === 'STIX Two Math')!
  const face = family.faces[0]!, finalFile = 'assets/stix-two-math-current.woff2'
  copyFileSync(path.resolve('node_modules', face.specifier), path.join(root, finalFile))
  const manifest = bundledFontOutputManifest([family], [{ fileName: finalFile, names: [face.file], originalFileNames: [face.specifier] }])
  writeFileSync(path.join(root, 'bundled-font-manifest.json'), JSON.stringify(manifest))
  const fonts = new BundledFontRealmResources({ rendererDirectory: root, dependencyDirectory: path.resolve('node_modules') })
  return { root, family, face, finalFile, fonts }
}

it('loads an authored font in the unsaved page and its local child, then revokes both with the preview', async () => {
  const { root, family, finalFile } = fontFixture()
  const source = '<!doctype html><style>@font-face{font-family:"STIX Two Math";src:url(' + finalFile +
    ') format("woff2")}p{font:24px "STIX Two Math"}</style><p>∑ ℤ 42</p>'
  const filename = path.join(root, 'draft.html')
  writeFileSync(filename, '<p>on disk</p>')
  writeFileSync(path.join(root, 'child.html'), source)
  const policy = new PreviewNetworkPolicy(), owner = { processId: 4, frameToken: 'frame', documentToken: 'document' }
  policy.activateDocument(owner)
  const service = new HtmlPreviewService({
    readDocument: async () => ({
      documentId: 'document', epoch: 'epoch', revision: 1, dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0,
      binding: { kind: 'file', path: filename, version: null, bindingVersion: 1 },
      model: { kind: 'text', source: source + '<iframe src="child.html"></iframe>', resources: { assets: {}, components: {} } },
    }),
    networkOwner: () => owner, currentMainFrame: () => ({ webContentsId: 7, processId: 4, frameToken: 'frame' }),
    networkPolicy: policy, registerFrameEntry: () => () => {},
  })
  const lease = await service.open({ type: 'html-preview.open', tabId: 'tab', documentId: 'document', epoch: 'epoch', expectedBindingVersion: 1 })
  const response = await service.handleProtocolRequest(new Request(lease.url))
  expect(response.headers.get('Content-Security-Policy')).toContain("font-src 'self' data:")
  const body = await response.text()
  expect(body).toContain(finalFile)
  const browser = await launchTestChromium(), requests: string[] = []
  try {
    const context = await browser.newContext()
    await context.route('**/*', async route => {
      requests.push(route.request().url())
      const response = await service.handleProtocolRequest(new Request(route.request().url().replace(/^https:/, 'courseware-preview:')))
      const headers = Object.fromEntries(response.headers), data = Buffer.from(await response.arrayBuffer())
      await route.fulfill({ status: response.status, headers, body: headers['content-type']?.startsWith('text/html')
        ? Buffer.from(data.toString().replaceAll('courseware-preview://', 'https://')) : data })
    })
    const page = await context.newPage()
    await page.goto(lease.url.replace(/^courseware-preview:/, 'https:'))
    await page.evaluate(() => document.fonts.ready)
    const status = await page.evaluate(() => [...document.fonts].filter(face => face.family.includes('STIX')).map(face => face.status))
    expect(status).toEqual(['loaded'])
    const childFrame = page.frames().find(frame => frame !== page.mainFrame())!
    await childFrame.evaluate(() => document.fonts.ready)
    expect(await childFrame.evaluate(() => [...document.fonts].filter(face => face.family.includes('STIX')).map(face => face.status))).toEqual(['loaded'])
    expect(requests.some(url => url.includes('foreign.woff2'))).toBe(false)
    expect(family.family).toBe('STIX Two Math')
  } finally { await browser.close() }
  const resource = (name: string) => service.handleProtocolRequest(new Request(new URL(name, lease.url)))
  expect((await resource('assets/foreign.woff2')).status).toBe(404)
  await service.release({ type: 'html-preview.release', leaseId: lease.leaseId, tabId: 'tab' })
  expect((await resource(finalFile)).status).toBe(404)
  expect((await resource('child.html')).status).toBe(404)
  service.dispose()
}, 20_000)

it('limits measurement fonts to the actual manifest and rejects invalid font bytes', async () => {
  const { root, face, finalFile, fonts } = fontFixture()
  const { files } = fonts.forDocument()
  expect(files.has('bundled-fonts/foreign.woff2')).toBe(false)
  const font = files.get(`bundled-fonts/${face.file}`)!
  expect(await fonts.read(font)).toBeDefined()
  writeFileSync(path.join(root, finalFile), 'bad font bytes')
  expect(await fonts.read(font)).toBeUndefined()
})

it('serves the shipped variable weight and unicode range in passive measurement documents', async () => {
  const { root } = fontFixture()
  const dependencies = realpathSync(path.resolve('node_modules'))
  const family = resolveBundledFontDescriptors(dependencies).find(item => item.family === 'Noto Sans SC')!
  const face = family.faces.find(item => item.file.includes('-latin-'))!
  const emitted = 'assets/noto-latin-test.woff2'
  copyFileSync(path.join(dependencies, face.specifier), path.join(root, emitted))
  const manifest = bundledFontOutputManifest([{ ...family, faces: [face] }], [{ fileName: emitted, names: [face.file], originalFileNames: [] }])
  writeFileSync(path.join(root, 'bundled-font-manifest.json'), JSON.stringify(manifest))
  const deployed = new BundledFontRealmResources({ rendererDirectory: root, dependencyDirectory: path.join(root, 'no-dependencies') })
  const dev = new BundledFontRealmResources({ rendererDirectory: root, dependencyDirectory: dependencies, developmentOrigin: 'http://127.0.0.1:5173' })
  for (const resources of [deployed, dev]) {
    const { css, files } = resources.forDocument(), key = `bundled-fonts/${face.file}`
    expect(css).toContain(`url(${key})`)
    expect(css).toContain(`font-weight: ${family.weight};`)
    expect(css).toContain(`unicode-range: ${face.unicodeRange};`)
    expect(await resources.read(files.get(key)!)).toBeDefined()
  }
})
