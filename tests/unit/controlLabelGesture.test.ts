// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { prepareBuiltinComponentSources } from '../../src/core/components/source/builtinSources'
import { domAuthoringFactorySource, type createDomAuthoring } from '../../src/components/web/authoringDom'
import { prepareWebImageScopeEdits } from '../../src/components/web/authoringRecords'
import { installOwnedDocumentAuthoring } from '../../src/components/web/ownedDocumentAuthoring'
import { createAuthoringFrameGeometry } from '../../src/components/web/authoringFrame'
import { authorSpotEdits, authorSpotGeometryEdits } from '../../src/core/components/authoring/componentAuthorEdits'
import { IDENTITY_MATRIX } from '../../src/core/components/geometry'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { LocalAuthorTransformGesture } from '../../src/renderer/componentPlatform/surfaces/slide/freeTransformGesture'
import { webTextChoice } from '../../src/renderer/composition/properties/webTextChoice'
import { filterProgramLayers, programLayerTree } from '../../src/renderer/ui/programLayerTree'
import { componentAuthorGeometryObservationSchema } from '../../src/shared/contracts/component-platform/schema'
import type { ComponentAuthorRecord, ComponentAuthorSpot } from '../../src/shared/contracts/component-platform/runtime'

let browser: Browser
beforeAll(() => prepareBuiltinComponentSources(['guoling.html-program']))
async function openPage() {
  browser ??= await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  return browser.newPage({ viewport: { width: 800, height: 600 } })
}
afterAll(async () => { await browser?.close() })

const html = `<!doctype html><style>
body{margin:0} main{position:relative;width:100%;aspect-ratio:2}
button,a{position:absolute;left:25%;top:25%;transform:translate(-50%,-50%);height:40px;width:40px;
  box-sizing:border-box;border:2px solid;padding:0;border-radius:50%;background:orange}
.label{position:absolute;left:110%;white-space:nowrap;top:10px;pointer-events:none;background:#ddd}
a{left:75%} #ambiguous{top:80%;width:110px}
</style><main>
<button id="marker"><span aria-hidden="true">✦</span><span class="label">月亮</span></button>
<a href="#end"><svg width="16" height="16"><circle cx="8" cy="8" r="7"/></svg><span class="label">船</span></a>
<button id="ambiguous"><span>查看</span><span>详情</span></button></main>
<script>document.querySelector('button').onclick = () => document.body.dataset.clicked='yes'</script>`

type Records = Record<string, ComponentAuthorRecord>
type Harness = Window & typeof globalThis & { adapter: ReturnType<typeof createDomAuthoring>; records: Records }
async function mount(page: Page, source = html, records: Records = {}) {
  await page.setContent(source)
  await page.addScriptTag({ content: `window.records=${JSON.stringify(records)};window.adapter=${domAuthoringFactorySource()}(document.documentElement,{records:()=>window.records})` })
  return page.evaluate(() => {
    const { adapter } = window as Harness
    const labels = adapter.scan().map(({ authorKey, initialValue, geometry, record, bindingStatus }) => ({ authorKey, initialValue, geometry, record, bindingStatus }))
    const tag = document.querySelector('#marker .label')!.getBoundingClientRect()
    return { labels, hits: [[200, 100], [200, 81], [tag.left+tag.width/2, tag.top+tag.height/2], [590, 96]].map(([x,y]) => adapter.hit(x!, y!)?.initialValue) }
  })
}
async function center(page: Page, selector = '#marker') {
  return page.locator(selector).evaluate(el => {
    const rect = el.getBoundingClientRect()
    return [rect.left + rect.width / 2, rect.top + rect.height / 2]
  })
}

type Label = Awaited<ReturnType<typeof mount>>['labels'][number]
it('keeps a dragged button through startup counter writes without moving a replacement or adopting the old label', async () => {
  const page = await openPage()
  const record: ComponentAuthorRecord = { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'button', index: 1 }], baseline: '0' },
    overrides: { text: '旧标题', geometry: { control: true, translateX: 84, translateY: 38 } } }
  const button = '<button onclick="this.textContent=Number(this.textContent)+17">0</button>'
  try {
    for (const [source, changed, expected] of [
      [button, button, '84px 38px'],
      [button, button.replace('+17', '+19'), 'none'],
      [button + button, button, 'none'],
      [button, button + button, 'none'],
    ]) {
      await page.setContent('<h1>甲处</h1>' + changed + '<script>document.querySelectorAll("button").forEach(b=>b.textContent="2")</script>')
      await page.addScriptTag({ content: `window.records=${JSON.stringify({ drag: record })};
      window.adapter=${domAuthoringFactorySource()}(document.body,{
        sourceHtml:()=>${JSON.stringify('<h1>甲处</h1>' + source)},records:()=>window.records
      })` })
      const counter = page.locator('button').first()
      expect(await counter.evaluate(el => getComputedStyle(el).translate)).toBe(expected)
      expect(await counter.textContent()).toBe('2')
      if (expected === 'none') continue
      await counter.click()
      expect(await counter.textContent()).toBe('19')
      expect(await counter.evaluate(el => {
        const w = window as Harness
        w.adapter.refresh()
        const live = getComputedStyle(el).translate
        const other = el.cloneNode(true) as HTMLElement
        other.removeAttribute('style')
        el.replaceWith(other)
        w.adapter.refresh()
        return [live, getComputedStyle(other).translate]
      })).toEqual([expected, 'none'])
    }
  } finally { await page.close() }
})

it('lets the author release an equal local caption onto a new binding without dropping its presentation', () => {
  const project = createBlankProgramProject(), instance = project.instances[project.rootIds[0]]
  const binding = { kind: 'dom' as const, path: [{ tag: 'h1', index: 0 }], baseline: '周六' }
  const presentation = { geometry: { translateX: 45 }, style: { color: 'red' } }
  const prior: ComponentAuthorRecord = { kind: 'text', binding: { ...binding, baseline: '户外' }, overrides: { text: '周六', ...presentation } }
  instance.authoring = { records: { old: prior } }
  const field = { kind: 'text' as const, authorKey: 'next', bindingStatus: 'bound' as const, binding, initialValue: '周六' }
  let result = project
  const choice = webTextChoice(instance, field, prepare => {
    result = applyComponentOperation(project, captureComponentOperation(project, prepare(instance)))
  })
  expect(choice?.applied).toBe(false)
  choice!.choose(false)
  expect(result.instances[instance.id].authoring?.records).toEqual({ next: { kind: 'text', binding, overrides: presentation } })
  expect(instance.authoring.records).toEqual({ old: prior })
  const accepted = result.instances[instance.id]
  const sunday = { ...field, authorKey: 'sunday', binding: { ...binding, baseline: '周日' }, initialValue: '周日' }
  const restore = webTextChoice(accepted, sunday, prepare => {
    result = applyComponentOperation(result, captureComponentOperation(result, prepare(accepted)))
  })
  expect(restore?.presentation).toEqual({ caption: '周六', label: '位置和样式' })
  expect(restore?.source).toBe('周日')
  expect(restore?.local).toBeUndefined()
  expect(webTextChoice(accepted, { ...sunday, scope: { 'dom:0:data-id': 'other' } }, () => {})).toBeUndefined()
  restore!.choose(false)
  const resumed = result.instances[instance.id]
  expect(resumed.authoring?.records).toEqual({ sunday: { kind: 'text', binding: sunday.binding, overrides: presentation } })
  expect(webTextChoice(resumed, sunday, () => {})).toBeUndefined()
  instance.authoring.records = { old: prior, peer: prior }
  expect(webTextChoice(instance, field, () => {})).toBeUndefined()
})

it('keeps a local image move on its named program step through a reorder, temporary removal and edits to the other step', async () => {
  const page = await openPage()
  const source = html.replace('</main>', '<nav><button aria-current="step" aria-label="出发">1</button><button aria-label="到达">2</button></nav>'
    + '<img width="42" height="42" src="lamp.png"></main>')
  try {
    const { labels } = await mount(page, source)
    const field = labels.find(value => value.record.kind === 'image')!
    const project = createBlankProgramProject(), instanceId = project.rootIds[0]!
    project.instances[instanceId].data = { html: source }
    const spot: ComponentAuthorSpot = { id: field.authorKey, instanceId, mountGeneration: 1, kind: 'image',
      initialValue: field.initialValue, authorKey: field.authorKey, binding: field.record.binding,
      bindingStatus: field.bindingStatus, geometry: componentAuthorGeometryObservationSchema.parse(field.geometry),
      localBounds: field.geometry!.frame }
    const move = authorSpotGeometryEdits(project, spot, { translateY: -8 })
    const shared = applyComponentOperation(project, captureComponentOperation(project, move))
    const local = applyComponentOperation(shared, captureComponentOperation(shared, prepareWebImageScopeEdits(shared, spot, true)))
    const records = local.instances[instanceId].authoring!.records!
    const { binding } = records[field.authorKey]
    const reset = prepareWebImageScopeEdits(local, { ...spot, binding }, false)
    expect(applyComponentOperation(local, captureComponentOperation(local, reset)).instances[instanceId].authoring)
      .toEqual(shared.instances[instanceId].authoring)
    const result = await page.evaluate(records => {
      const w = window as Harness, nav = document.querySelector('nav')!, img = document.querySelector('img')!
      w.records = records
      const delta = () => getComputedStyle(img).translate
      const steps = (first: string, second: string) => {
        nav.innerHTML = '<button aria-current="step" aria-label="' + first + '">1</button><button aria-label="' + second + '">2</button>'
        w.adapter.refresh()
        return delta()
      }
      const current = steps('出发', '到达'), next = steps('到达', '出发')
      const peer = w.adapter.describe(img)!
      w.records[peer.authorKey] = { ...peer.record, overrides: { geometry: { translateY: 12 } } }
      const changed = steps('到达', '出发')
      nav.innerHTML = ''
      w.adapter.refresh()
      nav.innerHTML = '<button aria-label="到达">1</button><button aria-current="step" aria-label="出发">2</button>'
      w.adapter.refresh()
      const afterReorder = delta()
      const ambiguous = steps('出发', '出发')
      return { current, next, changed, afterReorder, ambiguous, records: w.records }
    }, records)
    // Only the shared edit applies if the original step is absent or ambiguous.
    expect(result).toMatchObject({ current: '0px -8px', next: 'none', changed: '0px 12px', afterReorder: '0px -8px', ambiguous: '0px 12px' })
    const both = structuredClone(local)
    both.instances[instanceId].authoring!.records = result.records
    both.instances[instanceId].authoring!.programCameras = [{ id: 'close', title: '看灯', kind: 'follow', zoom: 2, authorKey: field.authorKey }]
    const restore = prepareWebImageScopeEdits(both, { ...spot, binding }, false)
    const restored = applyComponentOperation(both, captureComponentOperation(both, restore))
    const { records: final, programCameras } = restored.instances[instanceId].authoring!
    expect(Object.values(final!).map(r => r.overrides.geometry?.translateY)).toEqual([12])
    expect(programCameras![0]).toMatchObject({ authorKey: Object.keys(final!)[0] })
  } finally { await page.close() }
})

it('reuses the selected time across a keyed redraw and lists the changed row in current DOM order', async () => {
  const page = await openPage()
  const row = (key: string, time: string) => `<button style="display:grid;position:static;width:120px;height:70px;transform:none" data-id="${key}"><span>夜读</span><time>${time}</time></button>`
  const early = row('early','19:30'), late = row('late','20:45')
  try {
    const { labels } = await mount(page, html.replace('</main>', `<section>${early}${late}</section></main>`))
    const selected = labels.find(field => field.initialValue === '20:45')!
    const updated = await page.evaluate(({ reordered, selected }) => {
      const w = window as Harness
      const label = w.adapter.scan().find(item => item.authorKey === selected.geometry!.textBlock!.authorKey)!
      w.records[label.authorKey] = { ...label.record, overrides: { text: '加场', geometry: { textBlock:true, translateX:10 } } }
      document.querySelector('section')!.innerHTML = reordered
      return w.adapter.scan().filter(item => document.querySelector('section')!.contains(item.node)).map(field => ({
        initialValue: field.initialValue, authorKey: field.authorKey, layerPath: field.layerPath,
        geometry: field.geometry, binding: field.record.binding, scope: field.record.scope,
      }))
    }, { reordered: late + early, selected })
    const spots = updated.map((field): ComponentAuthorSpot => ({ ...field, instanceId: 'book', mountGeneration: 1,
      id: field.authorKey, kind: 'text', localBounds: field.geometry!.frame }))
    expect(spots[1].authorKey).toBe(selected.authorKey)
    expect(spots[0].binding!.path.at(-2)?.index).toBe(1)
    expect(spots[0].layerPath!.at(-2)?.index).toBe(0)
    expect(programLayerTree([...spots].reverse())[0].blocks.map(block => block.text)).toEqual(['加场20:45','夜读19:30'])
  } finally { await page.close() }
})

it('keeps a verified keyed JSX literal local after a shared rename and releases a reused element on another branch', async () => {
  const page = await openPage()
  try {
    await mount(page, html.replace('</main>', '<h1 id="a" data-id="book">投票</h1></main>'))
    const values = await page.evaluate(() => {
      const w = window as Harness, title = document.querySelector('h1')!
      const field = w.adapter.describe(title.firstChild!)!
      w.records[field.authorKey] = { ...field.record, binding: { ...field.record.binding, jsxLiteral:true }, overrides: { text: '现场投票' } }
      const read = () => { w.adapter.refresh(); return title.textContent }
      const before = read()
      title.firstChild!.nodeValue = '支持'
      const local = read()
      title.id = 'b'
      const other = read()
      title.id = 'a'
      const returned = read()
      w.records = {}
      return [before, local, other, returned, read()]
    })
    expect(values).toEqual(['现场投票','现场投票','支持','现场投票','支持'])
  } finally { await page.close() }
})

it('moves the shadow lesson heading as a unit while keeping the emphasized word addressable in reading order', async () => {
  const page = await openPage()
  const source = html.replace('</main>', `<section>
    <h1 style="display:flex">影子为什么<em style="position:relative">变大</em>了？<svg aria-hidden="true" width="35" height="35"><path d="M3 5h15"/></svg></h1>
    <p>把小兔纸偶<strong>移近灯</strong>，白幕上的影子会怎么变？</p>
    <p id="more">打开<a href="#end">答案</a></p>
  </section></main>`)
  try {
    const { labels } = await mount(page, source)
    const fields = ['影子为什么', '变大', '了？', '把小兔纸偶', '移近灯', '，白幕上的影子会怎么变？']
      .map(text => labels.find(item => item.initialValue === text)!)
    const spots: ComponentAuthorSpot[] = fields.map(({ authorKey, initialValue, record, geometry }) => ({
      authorKey, initialValue, binding: record.binding, id: authorKey, instanceId: 'lesson', kind: 'text', mountGeneration: 1,
      geometry: componentAuthorGeometryObservationSchema.parse(geometry), localBounds: geometry!.frame,
    }))
    const [heading, emphasis, , paragraph] = spots
    expect(spots.map(s => s.geometry?.textBlock?.authorKey))
      .toEqual([heading.authorKey, heading.authorKey, heading.authorKey, paragraph.authorKey, paragraph.authorKey, paragraph.authorKey])
    expect(labels.find(item => item.initialValue === '打开')?.geometry?.textBlock).toBeUndefined()
    const tree = programLayerTree([...spots].reverse())
    expect(filterProgramLayers(tree, '么变大了')[0].blocks.map(b => b.fields.map(f => f.label)))
      .toEqual([['影子为什么', '变大', '了？']])
    const [x, y] = await center(page, 'em')
    const before = await center(page, 'h1'), rest = await center(page, 'p:first-of-type')
    const hit = (x: number, y: number) => page.evaluate(({ x, y }) => (window as Harness).adapter.hit(x, y)?.authorKey, { x, y })
    expect(await hit(x, y)).toBe(emphasis.authorKey)
    await page.evaluate(key => (window as Harness).adapter.previewGeometry(key!, { textBlock: true, translateX: 40 }), emphasis.authorKey)
    expect(await center(page, 'h1')).toEqual([before[0] + 40, before[1]])
    expect(await center(page, 'em')).toEqual([x + 40, y])
    expect(await center(page, 'p:first-of-type')).toEqual(rest)
    expect(await hit(x + 40, y)).toBe(emphasis.authorKey)
    expect(await hit(x, y)).not.toBe(emphasis.authorKey)
  } finally { await page.close() }
})

function dragAndReopen(field: Label) {
  const geometry = componentAuthorGeometryObservationSchema.parse(field.geometry)
  expect(geometry.frame.width).toBe(40)
  const gesture = new LocalAuthorTransformGesture({ geometry, kind: 'text', mode: 'drag', rootToSurface: IDENTITY_MATRIX,
    surfaceToPointer: IDENTITY_MATRIX, pointer: { x: 200, y: 100 } })
  const delta = gesture.update({ x: 400, y: 200 }).geometry
  expect(delta).toEqual({ control: true, fractionX: .25, fractionY: .25 })
  const key = field.authorKey
  const project = createBlankProgramProject('Control'), instanceId = project.rootIds[0]!
  project.instances[instanceId]!.data = { html }
  const start = html.indexOf('月亮')
  const spot: ComponentAuthorSpot = { id: 'spot', instanceId, mountGeneration: 1, kind: 'text', initialValue: field.initialValue,
    authorKey: key, geometry, localBounds: geometry.frame, binding: field.record.binding, bindingStatus: field.bindingStatus, scope: field.record.scope,
    sourceRegion: { kind: 'data', path: ['html'], start, end: start + 2, encoding: 'html-text' } }
  const moved = applyComponentOperation(project, captureComponentOperation(project, authorSpotGeometryEdits(project, spot, delta)))
  const renamed = applyComponentOperation(moved, captureComponentOperation(moved, authorSpotEdits(moved, spot, '新月', { assets: {}, components: {} })))
  const driver = new CourseV10Driver()
  const cold = driver.load(driver.serialize({ kind: 'course-v10', project: renamed, resources: { assets: {}, components: {} } }))
  if (cold.kind !== 'course-v10') throw new Error('Expected course')
  const instance = cold.project.instances[instanceId]!
  const source = (instance.data as { html: string }).html
  expect(source).toBe(html.replace('月亮', '新月'))
  return { delta, key, instance, source }
}

it('keeps a move on the keyed paragraph after a reorder, even when both paragraphs have the same text', async () => {
  const page = await openPage()
  const row = (id: string) => `<p data-id="${id}">还剩<strong>六</strong>席</p>`
  const source = html.replace('</main>', row('early') + row('late') + '</main>')
  try {
    const { labels } = await mount(page, source)
    const project = createBlankProgramProject(), instanceId = project.rootIds[0]!
    project.instances[instanceId].data = { html: source }
    const toSpot = (field: Label): ComponentAuthorSpot => ({
      id: field.authorKey, instanceId, mountGeneration: 1, kind: 'text', initialValue: field.initialValue,
      authorKey: field.authorKey, geometry: field.geometry, binding: field.record.binding, bindingStatus: field.bindingStatus,
      scope: field.record.scope, localBounds: field.geometry!.frame,
    })
    const words = labels.filter(field => field.initialValue === '六').map(toSpot)
    const first = words[0], second = words[1], delta = { textBlock: true, translateX: 40 } as const
    expect(first.geometry!.textBlock!.authorKey).not.toEqual(second.geometry!.textBlock!.authorKey)
    expect(() => authorSpotGeometryEdits(project, { ...first, geometry: second.geometry }, delta)).toThrow(/唯一对应/)
    const moved = applyComponentOperation(project, captureComponentOperation(project, authorSpotGeometryEdits(project, first, delta)))
    await page.reload()
    const reordered = await mount(page, html.replace('</main>', row('late') + row('early') + '</main>'), moved.instances[instanceId].authoring!.records!)
    const next = toSpot(reordered.labels.filter(field => field.initialValue === '六')[1])
    expect(await page.locator('p').evaluateAll(rows => rows.map(el => getComputedStyle(el).translate))).toEqual(['none', '40px'])
    expect(next.geometry!.textBlock!.authorKey).toBe(first.geometry!.textBlock!.authorKey)
    const edits = authorSpotGeometryEdits(moved, next, { ...delta, translateX: 48 })
    const again = applyComponentOperation(moved, captureComponentOperation(moved, edits))
    const records = again.instances[instanceId].authoring!.records!
    expect(Object.keys(records)).toEqual([first.geometry!.textBlock!.authorKey])
    expect(Object.values(records)[0].overrides.geometry!.translateX).toBe(48)
  } finally { await page.close() }
})

it('persists the same control anchor through native gesture, text edit and GLX serialization', () => {
  const { instance, key, delta } = dragAndReopen({
    initialValue: '月亮', authorKey: 'label', bindingStatus: 'bound',
    record: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'main', index: 0 },
      { tag: 'button', index: 0, attributes: { id: 'marker' } }, { tag: 'span', index: 1, attributes: { class: 'label' } }],
      textIndex: 0, baseline: '月亮' }, overrides: {} },
    geometry: { control: { width: 800, height: 400 }, frame: { width: 40, height: 40, transform: [1,0,0,1,180,80] },
      author: {}, parentToInstance: [1,0,0,1,0,0], boxInsets: { width: 0, height: 0 } },
  })
  expect(instance.authoring!.records![key]).toMatchObject({ binding: { baseline: '新月' }, overrides: { geometry: delta } })
})

it('moves the interactive control, edits only its label and preserves percentage anchoring on resize and GLX reload', async () => {
  const page = await openPage()
  try {
    const { labels, hits } = await mount(page)
    expect(hits).toEqual(['月亮', '月亮', '月亮', '船'])
    expect(labels.find(value => value.initialValue === '查看')?.geometry?.control).toBeUndefined()
    expect(labels.find(value => value.initialValue === '船')?.geometry?.control).toEqual({ width: 800, height: 400 })
    const field = labels.find(value => value.initialValue === '月亮')!
    const { key, delta, instance, source } = dragAndReopen(field)
    const [x, y] = await center(page, '#marker span:first-child')
    await page.evaluate(({ key, delta }) => (window as Harness).adapter.previewGeometry(key, delta), { key, delta })
    expect(await center(page)).toEqual([400, 200])
    expect(await center(page, '#marker span:first-child')).toEqual([x + 200, y + 100])
    expect(await page.evaluate(() => (window as Harness).adapter.hit(200,100)?.authorKey)).toBeUndefined()
    await page.evaluate(key => (window as Harness).adapter.previewGeometry(key, null), key)
    expect(await center(page)).toEqual([200, 100])

    await page.reload()
    const reopened = await mount(page, source, instance.authoring!.records!)
    expect(reopened.labels.find(value => value.initialValue === '新月')?.authorKey).toBe(key)
    expect(await center(page)).toEqual([400, 200])
    await page.mouse.click(200, 100)
    expect(await page.locator('body').getAttribute('data-clicked')).toBeNull()
    await page.mouse.click(400, 200)
    expect(await page.locator('body').getAttribute('data-clicked')).toBe('yes')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => center(page)).toEqual([195, 97.5])
    await page.evaluate(() => { const w = window as Harness; w.records = {}; w.adapter.refresh() })
    expect(await center(page)).toEqual([97.5, 48.75])
  } finally { await page.close() }
}, 20000)

it('anchors an icon-only button at the control edge and moves its hit area with the painted icon', async () => {
  const page = await openPage()
  try {
    const source = html.replace(/<button id="marker">.*?<\/button>/,
      '<button id="marker" aria-label="探索月亮" style="border:0;background:transparent;display:grid;place-items:center">'
      + '<span class="label" aria-hidden="true" style="position:static;pointer-events:auto">✦</span></button>')
    const { labels, hits } = await mount(page, source)
    expect(hits.slice(0, 3)).toEqual(['✦', '✦', '✦'])
    const icon = labels.find(value => value.initialValue === '✦')!
    expect(icon.geometry?.control).toEqual({ width: 800, height: 400 })
    const [x, y] = await center(page, '#marker .label')
    const gesture = new LocalAuthorTransformGesture({ geometry: icon.geometry!, kind: 'text', mode: 'drag',
      rootToSurface: IDENTITY_MATRIX, surfaceToPointer: IDENTITY_MATRIX, pointer: { x: 200, y: 81 } })
    const delta = gesture.update({ x: 400, y: 181 }).geometry
    await page.evaluate(({ key, delta }) => (window as Harness).adapter.previewGeometry(key, delta), { key: icon.authorKey, delta })
    expect(await center(page)).toEqual([400, 200])
    expect(await center(page, '#marker .label')).toEqual([x + 200, y + 100])
    expect(await page.evaluate(() => [200, 400].map((x, i) => (window as Harness).adapter.hit(x, 81 + i * 100)?.authorKey)))
      .toEqual([undefined, icon.authorKey])
    await page.mouse.click(200, 81)
    expect(await page.locator('body').getAttribute('data-clicked')).toBeNull()
    await page.mouse.click(400, 181)
    expect(await page.locator('body').getAttribute('data-clicked')).toBe('yes')
    expect(await page.locator('#marker').getAttribute('aria-label')).toBe('探索月亮')
  } finally { await page.close() }
})

it('keeps pre-existing leaf geometry on the leaf and does not widen ambiguous controls or pierce an overlay', async () => {
  const page = await openPage()
  try {
    const { labels } = await mount(page)
    const label = labels.find(value => value.initialValue === '月亮')!
    const records = { [label.authorKey]: { ...label.record, overrides: { geometry: { translateX: 36 } } } }
    await page.reload()
    const cold = await mount(page, html, records)
    expect(cold.labels.find(value => value.initialValue === '月亮')?.geometry?.control).toBeUndefined()
    expect(await center(page)).toEqual([200, 100])
    expect(await page.locator('#marker .label').evaluate(el => getComputedStyle(el).translate)).toBe('36px')
    await page.addStyleTag({ content: 'main::after{content:"";position:absolute;inset:0;background:black}' })
    expect(await page.evaluate(() => (window as Harness).adapter.hit(200,100)?.initialValue)).toBeUndefined()
  } finally { await page.close() }
})

it('reports settled geometry when restoring a saved position starts a CSS transition', async () => {
  const page = await openPage()
  try {
    const { labels } = await mount(page, html.replace('</style>', '#marker{transition:translate .15s linear}</style>'))
    const field = labels.find(item => item.initialValue === '月亮')!
    await page.addScriptTag({ content: `
      window.owner=(${installOwnedDocumentAuthoring.toString()})('test','',${domAuthoringFactorySource()},{
        observe:true,records:()=>window.records,onChange:()=>{
          window.outlineX=window.adapter.scan().find(item=>item.initialValue==='月亮').geometry.frame.transform[4]
        }
      },(${createAuthoringFrameGeometry.toString()}))
    ` })
    const result = await page.evaluate(async field => {
      const w = window as Harness & { owner: ReturnType<typeof installOwnedDocumentAuthoring>; outlineX: number }
      const marker = document.querySelector('#marker')!
      const before = marker.getBoundingClientRect().x
      w.records = { [field.authorKey]: { ...field.record, overrides: { geometry: { control: true, translateX: 48 } } } }
      w.adapter.refresh()
      const transitions = marker.getAnimations()
      await Promise.all(transitions.map(animation => animation.finished))
      await new Promise(requestAnimationFrame)
      w.owner.dispose()
      return { before, transitions: transitions.length, final: marker.getBoundingClientRect().x, reported: w.outlineX }
    }, field)
    expect(result.transitions).toBe(1)
    expect(result.final).toBeCloseTo(result.before + 48)
    expect(result.reported).toBeCloseTo(result.final)
  } finally { await page.close() }
})

it.each(['block', 'flex'])('moves a positioned multiline button with a %s label, keeping each run editable and old leaf changes local', async display => {
  const page = await openPage()
  const source = html.replace('</main>', '<button id="note" style="left:40%;top:50%;width:166px;height:104px;'
    + 'cursor:pointer;transform:rotate(-8deg);border-radius:0" onclick="this.dataset.clicked=1">'
    + `<b style="display:${display}">标题</b><span>第一行<br>第二行</span></button></main>`)
  try {
    const { labels } = await mount(page, source)
    const fields = ['标题', '第一行', '第二行'].map(text => labels.find(value => value.initialValue === text)!)
    const [title, , last] = fields
    expect(fields.map(field => field.geometry?.textBlock?.authorKey)).toEqual(Array(3).fill(title!.authorKey))
    expect(await page.evaluate(() => {
      const adapter = (window as Harness).adapter
      return adapter.scan().filter(field => document.querySelector('#note')!.contains(field.node)).map(({ node }) => {
        const range = document.createRange()
        range.selectNodeContents(node)
        const r = range.getBoundingClientRect()
        return adapter.hit(r.left + r.width / 2, r.top + r.height / 2)?.initialValue
      })
    })).toEqual(['标题', '第一行', '第二行'])
    const geometry = componentAuthorGeometryObservationSchema.parse(last!.geometry)
    expect(geometry.frame.width).toBe(166)
    const gesture = new LocalAuthorTransformGesture({ geometry, kind: 'text', mode: 'drag', rootToSurface: IDENTITY_MATRIX,
      surfaceToPointer: IDENTITY_MATRIX, pointer: { x: 400, y: 270 } })
    const delta = gesture.update({ x: 448, y: 228 }).geometry
    expect(delta.textBlock).toBe(true)
    const boxes = () => Promise.all(['#note', '#note b', '#note span'].map(selector => center(page, selector)))
    const before = await boxes()
    await page.evaluate(({ key, delta }) => (window as Harness).adapter.previewGeometry(key, delta), { key: last!.authorKey, delta })
    for (const [index, [x, y]] of (await boxes()).entries()) {
      expect(x - before[index]![0]!).toBeCloseTo(48)
      expect(y - before[index]![1]!).toBeCloseTo(-42)
    }
    await page.evaluate(({ title, last, delta }) => {
      const w = window as Harness
      w.records = {
        [title.authorKey]: { ...title.record, overrides: { geometry: delta } },
        [last.authorKey]: { ...last.record, overrides: { text: '只改末行' } },
      }
      w.adapter.previewGeometry(last.authorKey, null)
    }, { title: title!, last: last!, delta })
    expect(await page.locator('#note').textContent()).toBe('标题第一行只改末行')
    await page.locator('#note').click()
    expect(await page.locator('#note').getAttribute('data-clicked')).toBe('1')
    await page.reload()
    const legacy = await mount(page, source, { [title!.authorKey]: { ...title!.record, overrides: { geometry: { translateX: 18 } } } })
    expect(legacy.labels.find(field => field.initialValue === '第二行')?.geometry?.textBlock).toBeUndefined()
    expect(await center(page, '#note')).toEqual(before[0])
    expect(await page.locator('#note b').evaluate(el => getComputedStyle(el).translate)).toBe('18px')
  } finally { await page.close() }
})

it('lets the author restore only the displaced presentation at a changed heading', () => {
  const project = createBlankProgramProject(), instance = project.instances[project.rootIds[0]]
  const binding = { kind: 'dom' as const, path: [{ tag: 'h1', index: 0 }], baseline: '春季' }
  const overrides = { geometry: { translateX: 45 }, style: { color: 'red' } }
  const prior: ComponentAuthorRecord = { kind: 'text', binding: { ...binding, baseline: '冬季' }, overrides }
  instance.authoring = { unplacedCaptions: { old: prior } }
  const field = { kind: 'text' as const, authorKey: 'next', bindingStatus: 'bound' as const, binding, initialValue: '春季' }
  let result = project
  const choice = webTextChoice(instance, field, prepare => {
    result = applyComponentOperation(project, captureComponentOperation(project, prepare(instance)))
  })
  expect(choice?.unplaced).toEqual([{ key: 'old', local: '「冬季」的位置和样式' }])
  choice!.choose(true, 'old')
  expect(result.instances[instance.id].authoring?.records).toEqual({ next: { kind: 'text', binding, overrides } })
  expect(result.instances[instance.id].authoring?.unplacedCaptions).toEqual({})
})
