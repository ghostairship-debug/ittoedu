// @vitest-environment node
import { build, transform } from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Locator } from 'playwright'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { TEXT_DEFINITION, createTextComponentData } from '../../src/components/text'
import { TABLE_DEFINITION, createTableData } from '../../src/components/table'
import { CHART_DEFINITION, createChartData } from '../../src/components/chart'
import type { DocumentEvent } from '../../src/shared/workbench/document'
import { setRootContainers } from '../helpers/glxWorkFixture'

const json = (value: unknown) => JSON.parse(JSON.stringify(value))
const frame = (x: number, y: number, width: number, height: number) => ({ width, height, transform: [1, 0, 0, 1, x, y] as [number, number, number, number, number, number] })
const source = `export default { mount(ctx) {
  const field = document.createElement('div'); field.dataset.editingLabel='true';
  Object.assign(field.style,{position:'absolute',left:'24px',top:'30px',width:'280px',height:'56px',background:'#264653',color:'#f4e8c8',fontFamily:'serif',fontSize:'27px',fontWeight:'500',fontStyle:'italic',letterSpacing:'1.5px',lineHeight:'38px'});
  field.textContent=ctx.instance.data.label; ctx.root.append(field);
  const off=ctx.authoring.register({kind:'text',authorKey:'label',dataPath:['label'],initialValue:ctx.instance.data.label,localBounds:{width:280,height:56,transform:[1,0,0,1,24,30]}});
  return {update(instance){field.textContent=instance.data.label},dispose(){off();field.remove()}};
} }`

it('uses real canvas hits, native and Runtime input, IME, formal History and saved content for A+B', async () => {
  const directory = resolve('output/creation-remediation-20261111/editing/browser')
  await mkdir(directory, { recursive: true })
  const project = createBlankCourseProjectV10('Editing A+B'), surfaceId = project.rootIds[0]
  for (const definition of [TEXT_DEFINITION, TABLE_DEFINITION, CHART_DEFINITION]) project.definitions[definition.id] = definition
  project.definitions.group = { id: 'group', role: 'content', implementation: { kind: 'builtin', key: 'guoling.group' } }
  project.definitions.source = { id: 'source', role: 'content', implementation: { kind: 'source', language: 'javascript', source } }
  const rich = createTextComponentData({ inlines: [{ type: 'text', text: '原位', style: { fontSize: 30, color: '#fff2b0', bold: true } },
    { type: 'math', formulaId: 'math', latex: 'x^2', accessibleText: 'x squared' }, { type: 'text', text: '输入', style: { italic: true } }] })
  rich.appearance = { ...rich.appearance, fontSize: 26, color: '#f0f4f8', padding: 10, lineHeight: 1.3, backgroundColor: '#243248', backgroundOpacity: 1 }
  rich.sizing = { mode: 'fixed', minHeight: 0, overflow: 'clip' }
  const table = createTableData({ rows: 2, columns: 2 })
  table.style = { ...table.style, fillColor: '#1c5360', textColor: '#fff3c4', fontSize: 23, cellPadding: 12, horizontalAlign: 'center', verticalAlign: 'middle' }
  table.rows[0].cells[0] = { id: table.rows[0].cells[0].id, columnId: table.rows[0].cells[0].columnId, content: { inlines: [{ type: 'text', text: '原表格', style: { bold: true } }] } }
  table.rows[0].cells[1].text = '相邻格'
  const chart = createChartData(); chart.title = '原图标题'; chart.style.backgroundColor = '#23334b'; chart.style.backgroundOpacity = 1; chart.style.textColor = '#f3e7bf'
  project.instances.outer = { id: 'outer', definitionId: 'group', name: '普通外组', data: {}, childIds: ['inner', 'sibling'], frame: frame(50, 50, 800, 550) }
  project.instances.inner = { id: 'inner', definitionId: 'group', name: '普通内组', data: {}, childIds: ['text'], frame: frame(20, 20, 400, 300) }
  project.instances.text = { id: 'text', definitionId: TEXT_DEFINITION.id, name: '原生富文本', data: json(rich), frame: frame(20, 10, 280, 110) }
  project.instances.sibling = { id: 'sibling', definitionId: TEXT_DEFINITION.id, name: '同组成员', data: json(createTextComponentData('同组成员')), frame: frame(260, 180, 200, 60) }
  project.instances.source = { id: 'source', definitionId: 'source', name: 'Runtime 文字', data: { label: 'Runtime 文字' }, frame: frame(630, 65, 350, 160) }
  project.instances.table = { id: 'table', definitionId: TABLE_DEFINITION.id, name: '原生表格', data: json(table), frame: frame(80, 380, 450, 180) }
  project.instances.chart = { id: 'chart', definitionId: CHART_DEFINITION.id, name: '原生图表', data: json(chart), frame: frame(620, 340, 420, 330) }
  setRootContainers(project, [{ id: surfaceId, title: 'Slide', kind: 'slide', childIds: ['outer', 'source', 'table', 'chart'], designSize: { width: 1100, height: 760 } }])
  const host = new DocumentHostService(join(directory, `recovery-${Date.now()}`)), events: DocumentEvent[] = []
  const initial = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'editing.glx')
  const off = host.subscribeEvents(event => events.push(event)), errors: string[] = [], facts: Record<string, unknown> = {}
  const bundle = await build({ stdin: { contents: 'import "./src/renderer/styles/variables.css";import "./src/renderer/styles/globals.css";export * from "./tests/helpers/currentSlideSelectionBrowserHarness"', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', format: 'iife', globalName: 'EditingBoundary', write: false, outfile: join(directory, 'editor.js'),
    loader: { '.css': 'css', '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.png': 'dataurl' }, logLevel: 'silent' })
  const executablePath = process.env.EDITING_BROWSER_EXECUTABLE ?? (existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined)
  const browser = await chromium.launch({ headless: true, executablePath }), page = await browser.newPage({ viewport: { width: 1440, height: 1020 } })
  page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message))
  const selected = () => page.evaluate(() => (window as any).EditingBoundary.useEditorStore.getState().courseView.selectedInstanceIds)
  const state = () => page.evaluate(() => { const s = (window as any).EditingBoundary.useEditorStore.getState(); return { ids: s.courseView.selectedInstanceIds, composing: s.slideContentEdit?.composing, instance: s.slideContentEdit?.instanceId, field: s.courseView.interactionSelection, error: s.error, status: s.status, draftData: s.slideContentEdit?.data, commitError: s.slideContentEdit?.commitError } })
  const point = async (locator: Locator) => { const box = await locator.boundingBox(); if (!box) throw new Error('Target has no painted bounds'); return { x: box.x + box.width * .5, y: box.y + box.height * .5 } }
  const finish = async (input: Locator) => { await input.press('Control+Enter'); await expect.poll(() => page.evaluate(() => (window as any).EditingBoundary.useEditorStore.getState().slideContentEdit === null), { timeout: 10000 }).toBe(true) }
  const snapshot = async () => { const value = await host.internalAPI.read(initial.documentId); if (value.model.kind !== 'course-v10') throw new Error('Expected course'); return value }
  try {
    await page.route('http://localhost/editing-boundary', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>html,body{margin:0;width:100%;height:100%}#editor{position:absolute;inset:0 220px 0 0}#nodes{position:absolute;right:0;top:0;width:220px;height:100%;overflow:auto}</style><main id="editor"></main><aside id="nodes"></aside>' }))
    await page.goto('http://localhost/editing-boundary')
    await page.exposeFunction('editingCompile', async (input: any) => { const compiled = await transform(input.files[input.entry], { loader: 'js', format: 'esm' }); return { status: 'ready', artifact: { format: 'esm', code: compiled.code, css: '', diagnostics: [] }, source: input, cacheHit: false, durationMs: 0 } })
    await page.exposeFunction('editingDocumentCall', async (name: string, args: unknown[]) => {
      const result = name === 'bootstrapCourse' ? await host.internalAPI.read(initial.documentId)
        : name === 'readAuthoringDrafts' ? await host.readAuthoringDrafts(args[0] as string)
        : name === 'writeAuthoringDrafts' ? await host.writeAuthoringDrafts(args[0] as string, args[1] as any)
        : name === 'clearAuthoringDrafts' ? await host.clearAuthoringDrafts(args[0] as string)
        : await (host.internalAPI as any)[name](...args)
      return json({ result, events: events.splice(0) })
    })
    for (const file of bundle.outputFiles.filter(file => file.path.endsWith('.css'))) await page.addStyleTag({ content: file.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
    await page.evaluate(async () => {
      ;(window as any).desktopAPI = { compileComponent: (input: any) => (window as any).editingCompile(input) }
      const listeners = new Set<(event: any) => void>()
      const methods = ['list', 'read', 'dispatch', 'lookup', 'restore', 'save', 'bootstrapCourse', 'readAuthoringDrafts', 'writeAuthoringDrafts', 'clearAuthoringDrafts']
      const api = { ...Object.fromEntries(methods.map(name => [name, async (...args: any[]) => { const packet = await (window as any).editingDocumentCall(name, args); packet.events.forEach((event: any) => listeners.forEach(listener => listener(event))); return packet.result }])), subscribe: (listener: (event: any) => void) => { listeners.add(listener); return () => listeners.delete(listener) } }
      ;(window as any).editingHarness = await (window as any).EditingBoundary.mountSlideSelectionBrowserHarness(document.getElementById('editor'), document.getElementById('nodes'), api)
    })
    const native = page.locator('[data-component-render="text"]'), runtime = page.frameLocator('[data-component-render="source"] iframe').locator('[data-editing-label]')
    await native.waitFor(); await runtime.waitFor()
    await expect.poll(() => page.locator('[data-editable-outline]').count()).toBeGreaterThan(10)
    await page.screenshot({ path: join(directory, '01-all-editable.png') })
    const nativePoint = await point(native)
    await page.mouse.click(nativePoint.x, nativePoint.y)
    await expect.poll(selected).toEqual(['outer'])
    const outerCorners = await page.getByTestId('slide-layer-selection-overlay').locator('polygon').first().getAttribute('points')
    facts.outerCorners = outerCorners
    const corners = outerCorners!.split(' ').map(pair => pair.split(',').map(Number))
    const nativeBox = (await native.boundingBox())!, siblingBox = (await page.locator('[data-component-render="sibling"]').boundingBox())!
    expect(Math.abs(corners[0][0] - nativeBox.x)).toBeLessThan(2); expect(Math.abs(corners[0][1] - nativeBox.y)).toBeLessThan(2)
    expect(Math.abs(corners[2][0] - (siblingBox.x + siblingBox.width))).toBeLessThan(2)
    expect(Math.abs(corners[2][1] - (siblingBox.y + siblingBox.height))).toBeLessThan(2)
    expect(await page.locator('[data-editable-target="object:outer"]').count()).toBe(0)
    expect(await page.locator('[data-editable-target="object:text"]').count()).toBe(1)
    await page.mouse.click(nativePoint.x, nativePoint.y)
    await expect.poll(selected).toEqual(['text'])
    expect(await page.getByRole('button', { name: /进入组|返回上层组/ }).count()).toBe(0)
    const siblingPoint = await page.locator('[data-component-render="sibling"] [data-text-component-content]').evaluate(element => {
      const range = element.ownerDocument.createRange(); range.selectNodeContents(element); const box = range.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    })
    await page.mouse.click(siblingPoint.x, siblingPoint.y); await expect.poll(selected).toEqual(['sibling'])
    await page.getByTestId('node-item-outer').locator('.node-name').click()
    await expect.poll(selected).toEqual(['outer'])
    facts.beforeDrag = await state()
    await page.mouse.move(nativePoint.x, nativePoint.y); await page.mouse.down(); await page.mouse.move(nativePoint.x + 28, nativePoint.y + 18, { steps: 4 }); await page.mouse.up()
    await expect.poll(async () => (await snapshot()).undoDepth).toBe(1)
    const moved = await snapshot(); if (moved.model.kind !== 'course-v10') throw new Error('Course')
    facts.afterDrag = { state: await state(), outer: moved.model.project.instances.outer.frame, text: moved.model.project.instances.text.frame }
    expect(moved.model.project.instances.outer.frame!.transform).not.toEqual(project.instances.outer.frame!.transform)
    expect(moved.model.project.instances.text).toEqual(project.instances.text)
    await page.evaluate(async id => (window as any).EditingBoundary.useEditorStore.getState().courseBridge.undo(id), initial.documentId)
    await page.mouse.click(20, 600)
    await page.mouse.dblclick(nativePoint.x, nativePoint.y)
    const richInput = page.getByRole('textbox', { name: '正文编辑', exact: true })
    await richInput.waitFor(); await expect.poll(selected).toEqual(['text'])
    const richPaint = await page.evaluate(() => {
      const editor = document.querySelector<HTMLElement>('[data-component-professional-editor]')!, source = document.querySelector<HTMLElement>('[data-component-render="text"] [data-text-component-content]')!
      const span = editor.querySelector<HTMLElement>('.ProseMirror span[style]')!, background = source.parentElement!
      return { overlay: getComputedStyle(editor).backgroundColor, source: getComputedStyle(source).visibility, background: getComputedStyle(background).backgroundColor, run: span && { fontSize: getComputedStyle(span).fontSize, color: getComputedStyle(span).color } }
    })
    facts.native = richPaint
    expect(richPaint.overlay).toBe('rgba(0, 0, 0, 0)'); expect(richPaint.source).toBe('hidden'); expect(richPaint.run?.fontSize).toBe('30px')
    await page.screenshot({ path: join(directory, '02-native-rich-input.png') })
    const cdp = await page.context().newCDPSession(page)
    await richInput.press('Control+End'); await cdp.send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 })
    await expect.poll(async () => (await state()).composing).toBe(true)
    const beforeIME = (await snapshot()).undoDepth
    await cdp.send('Input.insertText', { text: '中文' })
    await expect.poll(async () => (await state()).composing).toBe(false)
    await finish(richInput)
    const afterIME = await snapshot(); facts.ime = { beforeIME, undoDepth: afterIME.undoDepth }
    expect(afterIME.undoDepth).toBeGreaterThan(beforeIME)
    if (afterIME.model.kind !== 'course-v10') throw new Error('Course')
    expect(JSON.stringify(afterIME.model.project.instances.text.data)).toContain('中文')
    expect(JSON.stringify(afterIME.model.project.instances.text.data)).toContain('x^2')
    await page.evaluate(async id => (window as any).EditingBoundary.useEditorStore.getState().courseBridge.undo(id), initial.documentId)
    expect((await snapshot()).model).toMatchObject({ project: { instances: { text: { data: rich } } } })
    await page.evaluate(async id => (window as any).EditingBoundary.useEditorStore.getState().courseBridge.redo(id), initial.documentId)

    const runtimePoint = await point(runtime), runtimeBefore = await runtime.evaluate(element => { const css = getComputedStyle(element); return { fontSize: css.fontSize, fontWeight: css.fontWeight, fontStyle: css.fontStyle, color: css.color, letterSpacing: css.letterSpacing, background: css.backgroundColor } })
    const runtimeBox = await page.locator('[data-component-render="source"] iframe').evaluate(element => { const box = element.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, inlineSize: element.clientWidth } })
    const runtimeGlyph = await runtime.evaluate(element => { const range = element.ownerDocument.createRange(); range.selectNodeContents(element); const glyph = range.getBoundingClientRect(); return { x: glyph.x, y: glyph.y, width: glyph.width, height: glyph.height } })
    await page.mouse.dblclick(runtimePoint.x, runtimePoint.y)
    const runtimeInput = page.getByRole('textbox', { name: '编辑此处文字', exact: true }); await runtimeInput.waitFor()
    const runtimeAfter = await runtimeInput.evaluate(element => { const css = getComputedStyle(element); return { fontSize: css.fontSize, fontWeight: css.fontWeight, fontStyle: css.fontStyle, color: css.color, letterSpacing: css.letterSpacing, background: css.backgroundColor } })
    facts.runtime = { before: runtimeBefore, input: runtimeAfter }
    expect(runtimeAfter).toEqual({ ...runtimeBefore, background: 'rgba(0, 0, 0, 0)' })
    const inputGlyph = await runtimeInput.evaluate(element => { const range = element.ownerDocument.createRange(); range.selectNodeContents(element); const box = range.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height } })
    const runtimeScale = runtimeBox.width / runtimeBox.inlineSize
    facts.runtimeGlyph = { source: { x: runtimeBox.x + runtimeGlyph.x * runtimeScale, y: runtimeBox.y + runtimeGlyph.y * runtimeScale, width: runtimeGlyph.width * runtimeScale, height: runtimeGlyph.height * runtimeScale }, input: inputGlyph }
    expect(Math.abs(inputGlyph.x - (runtimeBox.x + runtimeGlyph.x * runtimeScale))).toBeLessThan(1)
    expect(Math.abs(inputGlyph.y - (runtimeBox.y + runtimeGlyph.y * runtimeScale))).toBeLessThan(1)
    await expect.poll(() => runtime.evaluate(element => [...((element.ownerDocument.defaultView as any).CSS.highlights.keys())].some((key: string) => key.startsWith('cw-author-input')))).toBe(true)
    await page.screenshot({ path: join(directory, '03-runtime-input.png') })
    await runtimeInput.fill('Runtime 已改'); await finish(runtimeInput)
    await expect.poll(async () => JSON.stringify((await snapshot()).model)).toContain('Runtime 已改')

    const cellId = table.rows[0].cells[0].id, cell = page.locator(`[data-component-render="table"] [data-table-cell-id="${cellId}"]`).first()
    const cellPoint = await point(cell); await page.mouse.dblclick(cellPoint.x, cellPoint.y)
    const cellInput = page.getByRole('textbox', { name: '正文编辑', exact: true }); await cellInput.waitFor()
    const tablePaint = await cellInput.evaluate(element => { const box = element.closest('.component-text-editor')!; const style = getComputedStyle(box); return { padding: style.padding, background: style.backgroundColor, color: getComputedStyle(element).color } })
    facts.table = tablePaint
    expect(tablePaint.background).toBe('rgba(0, 0, 0, 0)')
    await expect.poll(() => cell.locator('text,[data-document-path]').first().evaluate(element => getComputedStyle(element).visibility)).toBe('hidden')
    await page.screenshot({ path: join(directory, '04-table-cell-input.png') })
    await cellInput.fill('表格已改'); await finish(cellInput)
    await expect.poll(async () => JSON.stringify((await snapshot()).model)).toContain('表格已改')

    const chartLabel = page.locator('[data-component-render="chart"] [data-chart-text="title"]'), chartBefore = await chartLabel.boundingBox(), chartPoint = await point(chartLabel)
    await page.mouse.dblclick(chartPoint.x, chartPoint.y)
    const chartInput = page.getByRole('textbox', { name: '编辑图表文字', exact: true }); await chartInput.waitFor()
    const chartBox = await chartInput.boundingBox(), chartPaint = await chartInput.evaluate(element => { const css = getComputedStyle(element); return { fontSize: css.fontSize, color: css.color, background: css.backgroundColor } })
    facts.chart = { label: chartBefore, input: chartBox, paint: chartPaint }
    expect(chartPaint.background).toBe('rgba(0, 0, 0, 0)'); expect(chartPaint.color).toBe('rgb(243, 231, 191)')
    expect(Math.abs(chartBox!.x - chartBefore!.x)).toBeLessThan(2); expect(Math.abs(chartBox!.y - chartBefore!.y)).toBeLessThan(2)
    expect(Math.abs(chartBox!.width - chartBefore!.width)).toBeLessThan(2)
    expect(await chartLabel.evaluate(element => getComputedStyle(element).visibility)).toBe('hidden')
    await page.screenshot({ path: join(directory, '05-chart-label-input.png') })
    await chartInput.fill('图表已改'); await finish(chartInput)
    await expect.poll(async () => JSON.stringify((await snapshot()).model)).toContain('图表已改')
    const final = await snapshot(), filename = join(directory, `editing-roundtrip-${Date.now()}.glx`)
    await host.internalAPI.save(initial.documentId, filename)
    const reopenedHost = new DocumentHostService(join(directory, `reopen-${Date.now()}`))
    const reopened = await reopenedHost.internalAPI.open(filename)
    expect(reopened.model).toEqual(final.model)
    facts.roundtrip = { filename, revision: final.revision, undoDepth: final.undoDepth, equal: true }
    facts.errors = errors; expect(errors).toEqual([])
    await page.screenshot({ path: join(directory, '06-committed.png') })
  } finally {
    facts.lastState = await state().catch(() => undefined)
    facts.errors = errors
    await writeFile(join(directory, 'facts.json'), JSON.stringify(facts, null, 2))
    await page.screenshot({ path: join(directory, 'last-state.png') }).catch(() => {})
    await page.evaluate(async () => (window as any).editingHarness?.dispose()).catch(() => {})
    off(); await browser.close()
  }
}, 120000)
