import { build } from 'esbuild'
import type { Browser } from 'playwright'
import type { OfficeRenderer } from '../../src/core/office/linkage'
import { renderOffice, type GlxOfficeView } from '../../src/main/workbench/glx/GlxOffice'

/** Run the renderer's real Office projection in an offline page, as in the desktop export flow. */
export async function glxOfficeReader(browser: Browser) {
  const preview = await browser.newPage({ offline: true })
  const bundle = await build({
    stdin: { contents: 'export { buildEmbeddedOfficeHtml } from "./src/renderer/composition/officePreview"', resolveDir: process.cwd() },
    bundle: true, format: 'iife', globalName: 'office', write: false, platform: 'browser', loader: { '.css': 'empty' }, logLevel: 'silent',
  })
  await preview.addScriptTag({ content: bundle.outputFiles[0].text })
  const render: OfficeRenderer = (snapshot, view) => preview.evaluate(({ bytes, inspection, view }) =>
    Reflect.get(window, 'office').buildEmbeddedOfficeHtml({ bytes: Uint8Array.from(bytes), inspection }, view),
  { bytes: [...snapshot.bytes], inspection: snapshot.inspection, view })
  return { render, renderOffice: (path: string, bytes: Uint8Array, view?: GlxOfficeView) => renderOffice(path, bytes, render, view) }
}
