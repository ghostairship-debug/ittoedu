// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright'
import { assembleMeasuredHtml, type HtmlAssemblyObject, type HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import { IDENTITY_MATRIX, multiplyMatrices } from '../../src/core/components/geometry'
import type { ContentObjectDraft } from '../../src/core/contentApply/planning/types'
import { assemblyContentDraft } from '../../src/main/workbench/contentApply/application/html'
import { prepareMeasurementDocument } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'

let browser: Browser, page: Page
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: "export {captureHtmlDesignViewport} from './src/main/workbench/contentApply/measurement/browserCapture'",
    resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'StageScopeProbe', target: 'es2022' })
  browser = await chromium.launch({ headless: true, ...(process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE } : {}) })
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  // Install only the host capture code before the measurement document's script-blocking CSP.
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
})
afterAll(async () => { await browser?.close() })

const table = { nativeType: 'table', inputs: { table: { rows: [['类别', '数量'], ['纸张', '6']], headerRowCount: 1 } } }
const choice = { nativeType: 'choice', inputs: { choice: { options: [{ text: '6', correct: true }, { text: '3' }] } } }
const declared = (label: string, value: unknown) => `<guoling-native aria-label="${label}"><script type="application/json">${JSON.stringify(value)}</script></guoling-native>`
function markup(kind: 'pure' | 'slots' | 'spacing') {
  return `<!doctype html><html><head><style>
html,body{margin:0;width:100%;height:100%;font:20px/1.4 Arial}*{box-sizing:border-box}
.stage{margin:20px;width:900px;height:380px;display:grid;grid-template-rows:60px 300px;gap:20px}
h1{margin:0;font-size:30px;line-height:40px}.items{display:grid;grid-template-columns:1fr 1fr;gap:20px;height:300px}
guoling-native{display:block;width:100%;height:300px;min-width:0}
</style></head><body><section class="stage" data-gl-layout="stage"${kind === 'slots' ? ' data-gl-variants="wide compact"' : ''}${kind === 'spacing' ? ' style="--gl-gap-min:8px"' : ''}>
<h1${kind === 'slots' ? ' data-gl-slot="heading"' : ''}>回收观察</h1>
<div class="items"${kind === 'slots' ? ' data-gl-slot="body"' : ''}>${declared('table', table)}${declared('choice', choice)}</div>
</section></body></html>`
}

async function measured(kind: Parameters<typeof markup>[0]) {
  const html = markup(kind), prepared = prepareMeasurementDocument({ html })
  expect(prepared.documentProgramReason).toBeUndefined()
  await page.setContent(prepared.html)
  const capture = await page.evaluate<HtmlDesignCapture>(async () => (window as unknown as {
    StageScopeProbe: { captureHtmlDesignViewport(wait: number): Promise<HtmlDesignCapture> }
  }).StageScopeProbe.captureHtmlDesignViewport(200))
  const assembly = assembleMeasuredHtml(capture, { html })
  return { capture, assembly }
}
function objects(root: HtmlAssemblyObject): HtmlAssemblyObject[] { return [root, ...root.children.flatMap(objects)] }

it('measures a pure CSS stage into editable table and choice objects at their captured positions', async () => {
  const { capture, assembly } = await measured('pure')
  expect(capture.sourceScopes?.some(scope => scope.reason.includes('declared-stage-layout'))).toBe(false)
  expect(objects(assembly.root).some(object => object.retainedSource?.reason.includes('declared-stage-layout'))).toBe(false)
  const prepared = assemblyContentDraft(assembly, {}, { definitions: {}, createFormulaId: () => 'formula-not-used' })
  const drafts: { draft: ContentObjectDraft; transform: typeof IDENTITY_MATRIX }[] = []
  const visit = (draft: ContentObjectDraft, parent = IDENTITY_MATRIX): void => {
    const transform = multiplyMatrices(parent, draft.frame?.transform ?? IDENTITY_MATRIX)
    drafts.push({ draft, transform }); draft.children?.forEach(child => visit(child, transform))
  }
  ;(prepared.drafts ?? [prepared.draft]).forEach(draft => visit(draft))
  for (const label of ['table', 'choice']) {
    const element = capture.elements.find(element => element.attributes['aria-label'] === label)!
    const item = drafts.find(value => label === 'table' ? value.draft.definitionId === 'guoling.table'
      : value.draft.data && typeof value.draft.data === 'object' && !Array.isArray(value.draft.data) && value.draft.data.mode === 'choice')!
    expect(item, `${label} must reach the explicit professional adapter`).toBeDefined()
    expect({ width: item.draft.frame!.width, height: item.draft.frame!.height, transform: item.transform }).toEqual(element.frame)
  }
})

it.each(['slots', 'spacing'] as const)('retains the live %s stage contract in one Web document', async kind => {
  const { capture, assembly } = await measured(kind)
  expect(capture.sourceScopes?.some(scope => scope.reason.includes('declared-stage-layout'))).toBe(true)
  const retained = objects(assembly.root).filter(object => object.retainedSource?.reason.includes('declared-stage-layout'))
  expect(retained).toHaveLength(1)
  expect(retained[0].kind).toBe('web')
  expect(retained[0].children).toEqual([])
  expect(retained[0].retainedSource!.html).toContain('guoling-native')
  expect(retained[0].retainedSource!.html).toContain(kind === 'slots' ? 'data-gl-slot' : '--gl-gap-min')
})
