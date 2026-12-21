// Test-only transport. Chromium needs a real site for opaque nested srcdoc
// frames. Route the whole page locally so no request leaves the test.
import { build } from 'esbuild'
import type { Page } from 'playwright'
import { expect } from 'vitest'
import { decorateHtmlFrameAuthoring } from '../../src/shared/html/htmlFrameAuthoring'

export async function loadAuditHtml(page: Page, source: string, name: string) {
  const address = 'https://native-preview.test/' + name + '.html'
  await page.route(address, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: source }))
  await page.goto(address)
}

type PreviewEvent = { event: string; targets?: unknown[]; intent?: string; enabled?: boolean; requestId?: string; ok?: boolean }

export async function openAuditPreview(page: Page, source: string) {
  const options = { format: 'iife', bundle: true, platform: 'browser', target: 'es2022', write: false } as const
  const [frame, agent] = await Promise.all([
    build({ ...options, entryPoints: ['src/shared/html/htmlFrameAuthoring.ts'], globalName: 'Frames' }),
    build({ ...options, entryPoints: ['src/shared/html/preview/htmlPreviewAgent.ts'] }),
  ])
  const bootstrap = Function(frame.outputFiles[0]!.text + ';return Frames.htmlFrameAuthoringBootstrapSource()')()
  await loadAuditHtml(page, decorateHtmlFrameAuthoring(source, bootstrap), 'preview')
  const events: PreviewEvent[] = []
  await page.exposeFunction('observePreview', (data: PreviewEvent) => { events.push(data) })
  await page.evaluate(() => {
    window.addEventListener('message', event => {
      const value = event.data
      if (value?.protocol !== 1) return
      if (value.event === 'html-preview.hello') window.postMessage({ type: 'html-preview.init', leaseId: 'edit', loadId: 'edit' }, '*')
      else if (value.event === 'edit-targets') window.postMessage({ type: 'html-preview.confirm-targets', loadId: 'edit',
        scanId: value.scanId, handles: value.targets.map((target: { handle: string }) => target.handle) }, '*')
      else if (value.event) Reflect.get(window, 'observePreview')(value)
    })
  })
  await page.addScriptTag({ content: agent.outputFiles[0]!.text })
  await expect.poll(() => events.some(e => e.event === 'ready'), { timeout: 4000 }).toBe(true)
  const send = (message: Record<string, unknown>) =>
    page.evaluate(data => window.postMessage({ ...data, loadId: 'edit' }, '*'), message)
  let next = 0
  const setEditing = async (enabled: boolean) => {
    const requestId = 'mode-' + ++next
    await send({ type: 'html-preview.edit-mode', requestId, enabled })
    await expect.poll(() => events.find(e => e.requestId === requestId), { timeout: 4000 })
      .toMatchObject({ event: 'edit-mode-ready', enabled })
  }
  return { events, send, setEditing }
}
