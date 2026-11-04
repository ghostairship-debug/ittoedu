// @vitest-environment node
import { expect, it } from 'vitest'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform'
import type { ComponentRuntimeWorld } from '../../src/player/components/ComponentRuntimeWorld'
import type { preparePublishedNativeComponent } from '../../src/player/components/runtime/SandboxComponentRuntime'

interface ProbeApi {
  ComponentRuntimeWorld: typeof ComponentRuntimeWorld
  preparePublishedNativeComponent: typeof preparePublishedNativeComponent
}
interface ProbeState {
  world: ComponentRuntimeWorld
  project: CourseProjectV10
  reports: string[]
  sourceFrame: HTMLIFrameElement | null
  siblingFrame: HTMLIFrameElement | null
}

// No document:'web' declaration or nativeDocument hint: this is an ordinary
// Source module, exercising the common realm rather than the HTML adoption path.
const source = `export default {mount(c){
  c.root.innerHTML='<section style="padding:56px 16px 16px;font:16px sans-serif"><h2>Source</h2><button id="warning">Warning</button> <button id="async">Async failure</button> <button id="sync">Sync failure</button><p><button id="healthy">Healthy action</button> <output id="count">0</output></p></section>';
  const find=id=>c.root.querySelector('#'+id);let count=0;
  find('warning').onclick=()=>c.scope.events.emit('component.diagnostic',{severity:'warning',message:'optional-source-warning'});
  find('async').onclick=async()=>{await Promise.resolve();throw new Error('source-async-failure')};
  find('sync').onclick=()=>{throw new Error('source-sync-failure')};
  find('healthy').onclick=()=>find('count').textContent=String(++count);
  return{update(){},dispose(){c.root.replaceChildren()}}
}}`
const sibling = `export default {mount(c){
  c.root.innerHTML='<section style="padding:56px 16px 16px;font:16px sans-serif"><h2>Healthy peer</h2><button id="peer">Peer action</button> <output id="count">0</output></section>';
  let count=0;c.root.querySelector('#peer').onclick=()=>c.root.querySelector('#count').textContent=String(++count);
  return{update(){},dispose(){c.root.replaceChildren()}}
}}`

it('reports real ordinary-Source event failures locally while warnings, healthy controls and the next generation remain usable', async () => {
  const bundled = await build({ stdin: { contents: `
    export {ComponentRuntimeWorld} from './src/player/components/ComponentRuntimeWorld';
    export {preparePublishedNativeComponent} from './src/player/components/runtime/SandboxComponentRuntime';`,
    resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'browser',
    format: 'iife', globalName: 'RuntimeDiagnosticsProbe', target: 'es2022' })
  const project = createBlankCourseProjectV10('Ordinary Source runtime diagnostics')
  for (const [id, code] of [['source', source], ['sibling', sibling]]) {
    project.definitions[id] = { id, role: 'content', implementation: { kind: 'source', language: 'javascript', source: code } }
    project.instances[id] = { id, definitionId: id, data: {}, frame: { width: 460, height: 300, transform: [1, 0, 0, 1, 0, 0] } }
  }
  project.instances[project.rootIds[0]].childIds = ['source', 'sibling']
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  const page = await browser.newPage({ viewport: { width: 1000, height: 480 } })
  const browserErrors: string[] = [], evidence: Record<string, unknown> = {}
  page.on('pageerror', error => browserErrors.push(error.message))
  page.setDefaultTimeout(5000)
  try {
    await page.setContent('<!doctype html><style>body{margin:12px;display:flex;gap:16px}#source,#sibling{width:460px;height:300px;border:1px solid #ccc}</style><div id="source"></div><div id="sibling"></div>')
    await page.addScriptTag({ content: bundled.outputFiles[0]!.text })
    await page.evaluate(async serialized => {
      const project = JSON.parse(serialized) as CourseProjectV10
      const api = Reflect.get(window, 'RuntimeDiagnosticsProbe') as ProbeApi, reports: string[] = []
      const world = new api.ComponentRuntimeWorld('realm-diagnostics', { mode: 'play', authoring: false,
        report: message => reports.push(message),
        resolveSource: async (implementation, signal) => {
          if (typeof implementation.source !== 'string') throw new Error('Expected fixture inline Source')
          return api.preparePublishedNativeComponent({ format: 'esm', code: implementation.source, css: '', diagnostics: [] },
            signal, { state: () => ({}), targets: () => [] })
        } })
      world.bind('source', document.getElementById('source')); world.bind('sibling', document.getElementById('sibling'))
      await world.sync(project, { assets: {}, components: {} })
      Reflect.set(window, 'runtimeDiagnosticsState', { world, project, reports,
        sourceFrame: document.querySelector('#source iframe'), siblingFrame: document.querySelector('#sibling iframe') } satisfies ProbeState)
    }, JSON.stringify(project))
    const frame = page.frameLocator('#source iframe'), peer = page.frameLocator('#sibling iframe')
    const read = () => page.evaluate(() => (Reflect.get(window, 'runtimeDiagnosticsState') as ProbeState).world.runtimeDiagnostics())
    await frame.locator('#healthy').waitFor()
    expect(await read()).toEqual([])
    await frame.locator('#warning').click()
    await expect.poll(() => page.evaluate(() => (Reflect.get(window, 'runtimeDiagnosticsState') as ProbeState).reports.some(message => message.includes('optional-source-warning')))).toBe(true)
    expect(await read()).toEqual([])
    expect(await page.locator('[data-component-runtime-diagnostic]').count()).toBe(0)
    evidence.warning = { diagnostics: await read(), badgeCount: 0 }

    // These are actual authored handlers and browser error/rejection delivery,
    // not synthetic Host events or direct calls to a private diagnostics method.
    await frame.locator('#async').click()
    await expect.poll(async () => (await read())[0]?.issues.some(issue => issue.message.includes('source-async-failure'))).toBe(true)
    await frame.locator('#sync').click()
    await expect.poll(async () => (await read())[0]?.issues.some(issue => issue.message.includes('source-sync-failure'))).toBe(true)
    const failed = await read()
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ instanceId: 'source', status: 'partial' })
    expect(failed[0].appliedInputId).toBe(failed[0].inputId)
    expect(failed[0].issues).toHaveLength(2)
    for (const issue of failed[0].issues) {
      expect(issue).toMatchObject({ phase: 'event', impact: 'local', generation: failed[0].generation })
      expect(issue.inputId).toBeUndefined()
    }
    const badge = page.locator('[data-component-runtime-diagnostic="source"]')
    expect(await badge.locator('summary').textContent()).toBe('局部运行异常')
    expect(await badge.getAttribute('role')).toBe('status')
    await badge.locator('summary').click()
    expect(await badge.textContent()).toContain('输入归属未确认')
    await badge.locator('summary').click()
    expect(await page.locator('#sibling [data-component-runtime-diagnostic]').count()).toBe(0)
    await frame.locator('#healthy').click(); await peer.locator('#peer').click()
    expect(await frame.locator('#count').textContent()).toBe('1')
    expect(await peer.locator('#count').textContent()).toBe('1')
    evidence.events = { diagnostics: failed, ownAction: 1, siblingAction: 1 }

    await page.evaluate(async () => {
      const state = Reflect.get(window, 'runtimeDiagnosticsState') as ProbeState, before = state.project
      const implementation = before.definitions.source.implementation
      if (implementation.kind !== 'source' || typeof implementation.source !== 'string') throw new Error('Expected authored inline Source')
      state.project = { ...before, revision: before.revision + 1, definitions: { ...before.definitions,
        source: { ...before.definitions.source, implementation: { ...implementation, source: implementation.source + '\nexport const correctedGeneration = true' } } } }
      await state.world.sync(state.project, { assets: {}, components: {} })
    })
    await expect.poll(() => read()).toEqual([])
    expect(await page.locator('[data-component-runtime-diagnostic]').count()).toBe(0)
    expect(await page.evaluate(() => {
      const state = Reflect.get(window, 'runtimeDiagnosticsState') as ProbeState
      return { sourceReplaced: state.sourceFrame !== document.querySelector('#source iframe'), siblingRetained: state.siblingFrame === document.querySelector('#sibling iframe') }
    })).toEqual({ sourceReplaced: true, siblingRetained: true })
    await frame.locator('#healthy').click(); await peer.locator('#peer').click()
    expect(await frame.locator('#count').textContent()).toBe('1')
    expect(await peer.locator('#count').textContent()).toBe('2')
    evidence.recovered = { diagnostics: await read(), ownAction: 1, siblingAction: 2 }
    expect(browserErrors.filter(message => !message.includes('source-async-failure') && !message.includes('source-sync-failure'))).toEqual([])
  } finally {
    const output = resolve('output/ai-creation-20261105/runtime-realm-diagnostics')
    await mkdir(output, { recursive: true })
    await writeFile(resolve(output, 'browser-evidence.json'), JSON.stringify({ evidence, browserErrors }, null, 2))
    await page.evaluate(() => (Reflect.get(window, 'runtimeDiagnosticsState') as ProbeState | undefined)?.world.dispose()).catch(() => {})
    await browser.close()
  }
}, 30000)
