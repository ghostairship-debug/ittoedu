// @vitest-environment node
import { beforeAll, expect, it } from 'vitest'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { PublishedCourseV4 } from '../../src/shared/contracts/component-platform/published'
import type { mountPublishedCourseV3 } from '../../src/player/componentPlatform/publishedPlayer'
import type { ComponentRuntimeObservation } from '../../src/shared/componentRuntimeObservation'

interface ProbeState {
  player: Awaited<ReturnType<typeof mountPublishedCourseV3>>
  reports: string[]
  captureReturned: boolean
  captureTask?: Promise<void>
  diagnostics?: ComponentRuntimeObservation[]
}
let bundle: string
beforeAll(async () => {
  bundle = (await build({ stdin: { contents: "export {mountPublishedCourseV3} from './src/player/componentPlatform/publishedPlayer';", resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'PendingObservationProbe', target: 'es2022' })).outputFiles[0]!.text
})

function payload(fail: boolean): PublishedCourseV4 {
  const source = `export default {async mount({root}){
    document.body.dataset.mountWaiting='true';await new Promise(resolve=>window.releaseMount=resolve);
    ${fail ? "throw new Error('late-visible-mount-failure');" : "root.innerHTML='<button>Ready lazy Source</button>';document.body.dataset.mountWaiting='false';return{update(){},dispose(){}}"}
  }}`
  const spacer = `export default {mount({root}){root.innerHTML='<div style="height:1600px">Scroll down</div>';return{update(){},dispose(){}}}}`
  return { schemaVersion: 4, id: 'pending-flow', title: 'Pending flow', rootIds: ['flow'], entry: { rootInstanceId: 'flow' }, assets: {}, global: { underlay: [], overlay: [] },
    definitions: { flow: { id: 'flow', role: 'content', implementation: { kind: 'builtin', key: 'guoling.container.flow' } },
      spacer: { id: 'spacer', role: 'content', implementation: { kind: 'source', language: 'javascript', source: spacer, compiled: { code: spacer, css: '' } } },
      lazy: { id: 'lazy', role: 'content', implementation: { kind: 'source', language: 'javascript', source, compiled: { code: source, css: '' } } } },
    instances: { flow: { id: 'flow', definitionId: 'flow', data: {}, childIds: ['spacer', 'lazy'], container: { kind: 'flow', flow: { layout: { widthMode: 'reading', readingWidth: 800, wideContentWidth: 800, toc: 'hidden' } } } },
      spacer: { id: 'spacer', definitionId: 'spacer', data: {}, frame: { width: 800, height: 1600, transform: [1, 0, 0, 1, 0, 0] } },
      lazy: { id: 'lazy', definitionId: 'lazy', data: {}, frame: { width: 600, height: 220, transform: [1, 0, 0, 1, 0, 0] } } } }
}

it.each([false, true])('waits for visible lazy Source to settle before observing its actual outcome (failure=%s)', async fail => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  const page = await browser.newPage({ viewport: { width: 1000, height: 600 } }), evidence: Record<string, unknown> = {}
  page.setDefaultTimeout(5000)
  try {
    await page.setContent('<!doctype html><style>html,body,#root{margin:0;width:100%;height:100%}</style><div id="root"></div>')
    await page.addScriptTag({ content: bundle })
    await page.evaluate(async serialized => {
      const api = Reflect.get(window, 'PendingObservationProbe') as { mountPublishedCourseV3: typeof mountPublishedCourseV3 }, reports: string[] = []
      const player = await api.mountPublishedCourseV3(JSON.parse(serialized) as PublishedCourseV4, document.getElementById('root')!,
        { capture: false, keyboardNavigation: false, report: message => reports.push(message) })
      Reflect.set(window, 'pendingObservationState', { player, reports, captureReturned: false } satisfies ProbeState)
    }, JSON.stringify(payload(fail)))
    expect(await page.locator('[data-component-runtime-root="lazy"] iframe').count()).toBe(0)
    await page.evaluate(() => { document.querySelector<HTMLElement>('[data-flow-paper-scroll]')!.scrollTop = 1500 })
    const child = page.frameLocator('[data-component-runtime-root="lazy"] iframe')
    await child.locator('body[data-mount-waiting="true"]').waitFor()
    await page.evaluate(() => {
      const state = Reflect.get(window, 'pendingObservationState') as ProbeState
      state.captureTask = state.player.waitForCaptureReady(document.getElementById('root')!).then(() => {
        state.captureReturned = true; state.diagnostics = state.player.runtime.runtimeDiagnostics()
      })
    })
    // The mount is explicitly held, while normal frame/font readiness can settle.
    // The original defect returned an empty healthy observation in this interval.
    await page.waitForTimeout(100)
    evidence.beforeRelease = await page.evaluate(() => {
      const state = Reflect.get(window, 'pendingObservationState') as ProbeState
      return { captureReturned: state.captureReturned, diagnostics: state.diagnostics }
    })
    expect(evidence.beforeRelease).toMatchObject({ captureReturned: false })
    expect(await child.locator('body').getAttribute('data-mount-waiting')).toBe('true')
    await child.locator('body').evaluate(() => (Reflect.get(window, 'releaseMount') as () => void)())
    await page.evaluate(() => (Reflect.get(window, 'pendingObservationState') as ProbeState).captureTask)
    const result = await page.evaluate(() => {
      const state = Reflect.get(window, 'pendingObservationState') as ProbeState
      return { captureReturned: state.captureReturned, diagnostics: state.diagnostics, reports: state.reports }
    })
    evidence.afterRelease = result
    expect(result.captureReturned).toBe(true)
    if (fail) expect(result.diagnostics).toEqual([expect.objectContaining({ instanceId: 'lazy', status: 'failed',
      issues: [expect.objectContaining({ phase: 'prepare', message: expect.stringContaining('late-visible-mount-failure') })] })])
    else {
      expect(result.diagnostics).toEqual([]); expect(result.reports).toEqual([])
      await child.getByRole('button', { name: 'Ready lazy Source' }).click()
    }
  } finally {
    const output = resolve('output/ai-creation-20261105/pending-observation')
    await mkdir(output, { recursive: true }); await writeFile(resolve(output, fail ? 'failure-regression.json' : 'success-regression.json'), JSON.stringify(evidence, null, 2))
    // Always release the authored gate, including when a readiness assertion fails.
    for (const frame of page.frames()) await frame.evaluate(() => (Reflect.get(window, 'releaseMount') as (() => void) | undefined)?.()).catch(() => {})
    await page.evaluate(() => (Reflect.get(window, 'pendingObservationState') as ProbeState | undefined)?.player.dispose()).catch(() => {})
    await browser.close()
  }
}, 20000)
