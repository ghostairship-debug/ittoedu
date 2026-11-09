import { test, expect, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createCourseProjectV10Archive, openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { chartDataSchema } from '../../src/components/chart/data'
import { parseTableData, tableCellContent } from '../../src/components/table/data'
import { textComponentDataSchema } from '../../src/components/text/data'
import { plainDocumentText } from '../../src/shared/document/content'
import { resolveJobArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { committedFact } from '../../src/core/tools/modelToolResult'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import type { DocumentResources } from '../../src/shared/workbench/document'
import { configureActualOfficeModel } from './helpers/actualOfficeModel'
import { launchM20, chooseM20Workspace, m20Row, closeM20 } from './helpers/g20M20Harness'
import { observedMetricCard } from './helpers/observedMetricCard20261108'

// One explicitly selected route, one fresh submission, no automatic model retry.
// The fixture supplies business inputs only. The real product assistant authors
// every deliverable. Collaboration is audited separately from identical quality checks.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test.describe.configure({ retries: 0 })
type Route = 'single' | 'collaborative' | 'scoped'
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'interrupted'])
const outputName = '校园节水决策实验室.glx'
const sourceName = '用水.csv'
const rows = [
  { site: '图书馆', before: 1200, after: 960, saved: 240, rate: 20 },
  { site: '食堂', before: 2400, after: 1920, saved: 480, rate: 20 },
  { site: '教学楼', before: 1800, after: 1620, saved: 180, rate: 10 },
  { site: '宿舍', before: 3600, after: 3240, saved: 360, rate: 10 },
]
const csv = '\uFEFF场所,行动前每日用水量（升）,行动后每日用水量（升）\r\n'
  + rows.map(row => [row.site, row.before, row.after].join(',')).join('\r\n') + '\r\n'

export const parallelFollowupBusinessBrief = `请根据工作空间里的“用水.csv”，直接完成四页中文互动作品《校园节水决策实验室》，保存为“${outputName}”，不先确认计划或中间稿。
所有数据、措施成本、节水效果、流量和水费均为虚构教学样例；每页清楚标注“虚构样例数据”，不能包装成真实校园测量或工程预测。CSV原始内容保持不变。
四页采用连贯、精致的蓝绿配色16:9演示版式，认真处理层级、字号、留白、对齐和对比度，主要内容与控制在1280×720画幅内完整可用。各页标题为独立原生可编辑对象；第2页的表格与图表也必须原生可编辑。两页实验可用完整可编辑的Web程序承载，保存完整源码，不能用截图或静态模拟替代互动。成品保存后可重新打开并离线使用。不生成图片、不联网取材、不调用本机外部Agent或本服务之外的模型。
第1页“校园用水总览”：解释CSV的行动前后总量9000与7740升/日、节水1260升/日、总体节水率14%；说明总体比例按总量计算，不能简单平均各场所比例。给出三条具体可执行的校园节水建议。
第2页“场所用水对比”：用原生分组柱状图比较四个场所的行动前、行动后用水；用原生表格列出场所、行动前（升/日）、行动后（升/日）、节水量（升/日）、节水率及总计。四行依CSV，总计9000、7740、1260、14%。
第3页“预算组合实验”：这是与CSV历史结果分开的假设性决策实验，所有措施效果可相加。提供数值输入“可用预算（元）”，默认3000；四个初始均未勾选的真实复选框，名称分别为“图书馆查漏”“食堂节水龙头”“教学楼用水提示”“宿舍巡检”。对应一次性成本/每日节水分别为1200元/240升、2400元/480升、600元/180升、1800元/360升。每次改动立即更新名为“预算实验结果”的可见结果区，显示总成本、每日节水、行动后每日用水、总体节水率与回本天数；基线9000升/日，总体率=每日节水÷9000，固定单位水费0.005元/升，回本天数=成本÷(每日节水×0.005)。比例与回本天数保留两位小数，无措施时回本天数显示暂无即可。预算内明确反馈“可行”，超预算明确反馈“超预算”并显示差额，保留计算结果但不能误称可行。按钮“重置预算实验”恢复预算3000及全部未选。
预算的核对例：选择图书馆查漏+教学楼用水提示，成本1800、每日节水420、行动后8580、总体4.67%、回本857.14天，属于可行；再选食堂节水龙头，成本4200、每日节水900、行动后8100、总体10.00%、回本933.33天，超预算1200元。
第4页“夜间漏损实验”：这是另一个独立假设实验，不把其数值叠加到CSV或预算结果。三场所默认实测流量/正常流量/持续小时分别为图书馆120/40升每小时/8小时、食堂90/30升每小时/6小时、宿舍160/80升每小时/8小时。每场所三项均有清楚可编辑的数值输入；输入名称使用“图书馆实测流量（升/小时）”“图书馆正常流量（升/小时）”“图书馆持续小时”，其余场所同样命名。另有“单位水费（元/升）”数值输入，默认0.005。夜间漏量=max(0,实测流量−正常流量)×持续小时；固定按30日计算，总费用=30日总漏量×单位水费。给三场所真实复选框“已修复图书馆”“已修复食堂”“已修复宿舍”，默认全未选；选中某场所表示该处漏损归零，保留输入以便比较。提供会随改动变化的场所漏量柱状比较图，并在名为“漏损实验结果”的可见结果区显示每日总漏量、30日总漏量、30日费用，以及相对全部未修复状态减少的30日漏量和费用。按钮“重置漏损实验”恢复全部输入默认值及全部未修复。
漏损核对例：默认三场所每日漏量640、360、640升，总计1640升/日、49200升/30日、246元/30日；只选已修复图书馆后，剩余1000升/日、30000升/30日、150元/30日，减少19200升和96元；重置后回到默认全部值。两实验均说明公式、单位与假设，使用关联标签的可操作控件，修改、超预算、修复及重置都有清楚反馈。
另保存简短“来源说明.md”，说明CSV和两个实验的虚构性质、单位、公式及彼此独立的边界。`
export const parallelFollowupPrompt = (route: Route) => parallelFollowupBusinessBrief + (route === 'single'
  ? '\n本轮由主助手独立完成全部四页，不使用委派智能体。'
  : route === 'scoped'
    ? '\n本轮让主助手与最多一个果铃原生子助手直接协作同一份正式作品：子助手独立负责正式第4页“夜间漏损实验”的完整内容，包含本页独立原生可编辑标题、全部控件、计算、动态图、反馈、重置和完整源码。主助手在它执行期间同时完成第1至3页和其余交付，负责整体一致性、检查与保存。第4页由子助手在这份作品里完成，主助手不要同时另做或重做这一页。不要把子任务降为只分析、只写文案或交回供主助手重新制作的草稿。'
  : '\n本轮明确使用且最多使用一个果铃原生子智能体，独立完成第4页完整夜间漏损实验，包含本页所有控件、计算、动态图、反馈、重置和完整源码，交付实际保存的文件“leak-lab.html”，文件交付声明填写这个实际相对文件名。主助手在它执行期间并行完成第1至3页和其余交付，最后检查并把子智能体的实际成果直接采用到第4页，由主助手负责四页成品的一致性与完整保存。不要把任务降为只分析、只写文案或复述子任务结果。')

const clean = (value: string) => value.replace(/[,，\s]/g, '')
const json = (filename: string, value: unknown) => writeFileSync(filename, JSON.stringify(value, null, 2) + '\n', 'utf8')
function nativeFacts(project: CourseProjectV10) {
  const key = (id: string) => {
    const instance = project.instances[id], definition = project.definitions[instance.definitionId]
    const implementation = instance.implementationOverride ?? definition?.implementation
    return implementation?.kind === 'builtin' ? implementation.key : definition?.professionalBuiltinKey
  }
  const pages = project.rootIds.map(id => {
    const ids = new Set<string>()
    const visit = (id: string) => { if (ids.has(id)) return; ids.add(id); project.instances[id]?.childIds?.forEach(visit) }
    visit(id)
    const texts = [...ids].filter(id => key(id) === 'guoling.text')
    return { id, ids: [...ids], texts, kind: project.instances[id].container?.kind,
      text: texts.map(id => plainDocumentText(textComponentDataSchema.parse(project.instances[id].data).content)).join('\n') }
  })
  const chartId = pages[1]?.ids.find(id => key(id) === 'guoling.chart')
  const chart = chartId ? chartDataSchema.parse(project.instances[chartId].data) : undefined
  const tableId = pages[1]?.ids.find(id => key(id) === 'guoling.table')
  const table = tableId ? parseTableData(project.instances[tableId].data) : undefined
  const tableRows = table?.rows.map(row => table.columns.map(column => {
    const cell = row.cells.find(cell => cell.columnId === column.id)
    return cell ? plainDocumentText(tableCellContent(cell)).trim() : ''
  })) ?? []
  if (table?.headerEnabled !== false && table?.columns.some(column => column.header)) tableRows.unshift(table.columns.map(column => plainDocumentText(column.header ?? { inlines: [] })))
  return { pages, chart, tableRows }
}
function assertNative(project: CourseProjectV10) {
  const facts = nativeFacts(project)
  expect(facts.pages.map(page => page.kind)).toEqual(['slide', 'slide', 'slide', 'slide'])
  for (const page of facts.pages) expect(page.texts.length, 'independent native page title').toBeGreaterThan(0)
  expect(facts.chart, 'page 2 native grouped column chart').toBeDefined(); expect(facts.chart!.chartType).toBe('bar')
  for (const phase of ['前', '后'] as const) {
    const series = facts.chart!.series.filter(series => series.name.includes(phase) && !series.name.includes(phase === '前' ? '后' : '前'))
    expect(series).toHaveLength(1)
    for (const row of rows) {
      const category = facts.chart!.categories.find(category => category.label.trim() === row.site); expect(category).toBeDefined()
      expect(series[0].points.find(point => point.categoryId === category!.id)?.value).toBe(phase === '前' ? row.before : row.after)
    }
  }
  const header = facts.tableRows.find(row => row.some(cell => /行动前/.test(cell)) && row.some(cell => /行动后/.test(cell)))
  expect(header, 'page 2 native labeled table').toBeDefined()
  const columns = { before: header!.findIndex(cell => /行动前/.test(cell)), after: header!.findIndex(cell => /行动后/.test(cell)),
    saved: header!.findIndex(cell => /节水量/.test(cell)), rate: header!.findIndex(cell => /率/.test(cell)) }
  for (const value of Object.values(columns)) expect(value).toBeGreaterThanOrEqual(0)
  for (const expected of [...rows, { site: '总计', before: 9000, after: 7740, saved: 1260, rate: 14 }]) {
    const row = facts.tableRows.find(row => row.some(cell => expected.site === '总计' ? /^(总计|合计|总体|整体)$/.test(cell) : cell === expected.site))
    expect(row, expected.site).toBeDefined()
    for (const field of ['before', 'after', 'saved'] as const) expect(Number(clean(row![columns[field]]).replace(/升(?:\/日)?/g, ''))).toBe(expected[field])
    expect(clean(row![columns.rate])).toMatch(new RegExp('^' + expected.rate + '(?:\\.0+)?[%％]$'))
  }
  return facts
}
async function author(page: Page, documentId: string) {
  return page.evaluate(async id => {
    const snapshot = await window.desktopAPI.documents!.read(id)
    if (snapshot.model.kind !== 'course-v10') throw new Error('Expected formal GLX document')
    return { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, sequence: snapshot.sequence,
      project: snapshot.model.project, resources: snapshot.model.resources, dirty: snapshot.dirty }
  }, documentId)
}
function resourceJSON(resources: DocumentResources) {
  return { assets: Object.fromEntries(Object.entries(resources.assets).map(([id, bytes]) => [id, [...bytes]])),
    components: Object.fromEntries(Object.entries(resources.components).map(([id, files]) => [id, Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, [...bytes]]))])) }
}
type Control = { frame: Frame; locator: Locator }
async function control(page: Page, kind: 'button' | 'checkbox' | 'input' | 'region', name: string): Promise<Control | null> {
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue
    let visible = true
    for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
      const owner = await current.frameElement()
      if (!await owner.isVisible() || await owner.evaluate(element => element instanceof Element && !!element.closest('.scene-thumbnail'))) { visible = false; break }
    }
    if (!visible) continue
    const matches = kind === 'input' ? frame.getByLabel(name, { exact: true }) : kind === 'checkbox'
      ? frame.getByRole('checkbox', { name: new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })
      : frame.getByRole(kind, { name, exact: true })
    for (let i = 0; i < await matches.count(); i++) if (await matches.nth(i).isVisible()
      && !await matches.nth(i).evaluate(element => element instanceof Element && !!element.closest('.scene-thumbnail'))) return { frame, locator: matches.nth(i) }
  }
  return null
}
async function needControl(page: Page, kind: Parameters<typeof control>[1], name: string): Promise<Control> {
  let found: Control | null = null
  await expect.poll(async () => !!(found = await control(page, kind, name)), { timeout: 20000 }).toBe(true)
  return found!
}
async function click(page: Page, found: Control) {
  await found.locator.scrollIntoViewIfNeeded()
  let point = await found.locator.evaluate(element => {
    const rect = element.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
    let hit = document.elementFromPoint(x, y)
    while (hit?.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner }
    return { x, y, hit: !!hit && (hit === element || element.contains(hit)) }
  })
  expect(point.hit, 'authored control receives real pointer').toBe(true)
  for (let current = found.frame; current.parentFrame(); current = current.parentFrame()!) {
    const owner = await current.frameElement(), geometry = await owner.evaluate(element => {
      const node = element as HTMLElement, rect = node.getBoundingClientRect()
      return { x: rect.left, y: rect.top, sx: rect.width / node.offsetWidth, sy: rect.height / node.offsetHeight, bx: node.clientLeft, by: node.clientTop }
    })
    point = { x: geometry.x + (point.x + geometry.bx) * geometry.sx, y: geometry.y + (point.y + geometry.by) * geometry.sy, hit: true }
    expect(await owner.evaluate((element, point) => element.ownerDocument?.elementFromPoint(point.x, point.y) === element, point)).toBe(true)
  }
  await page.mouse.click(point.x, point.y)
}
async function resultArea(page: Page, name: string, labels: string[]): Promise<Control | null> {
  const named = await control(page, 'region', name)
  if (named) return named
  // The business brief names a visible results area, not an ARIA implementation.
  // Read its actual heading's nearest results container in the same real frame.
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue
    let visible = true
    for (let current = frame; current.parentFrame(); current = current.parentFrame()!) {
      const owner = await current.frameElement()
      if (!await owner.isVisible() || await owner.evaluate(element => element instanceof Element && !!element.closest('.scene-thumbnail'))) { visible = false; break }
    }
    if (!visible) continue
    for (const matches of [frame.getByRole('heading', { name, exact: true }), frame.getByText(name, { exact: true })]) {
      for (let index = 0; index < await matches.count(); index++) {
        const heading = matches.nth(index)
        if (!await heading.isVisible()) continue
        const distance = await heading.evaluate((element, labels) => {
          if (!(element instanceof HTMLElement) || element.closest('.scene-thumbnail')) return null
          const visible = (node: Element) => {
            const style = getComputedStyle(node)
            return !['SCRIPT', 'STYLE', 'TEMPLATE'].includes(node.tagName) && node.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden'
          }
          const hasOutsideContent = (node: HTMLElement) => {
            for (let current: HTMLElement | null = node; current?.parentElement; current = current.parentElement) {
              if ([...current.parentElement.children].some(sibling => sibling !== current && visible(sibling))) return true
              if (current.parentElement === document.body) break
            }
            return false
          }
          let distance = 0
          for (let node = element.parentElement; node && !['BODY', 'HTML'].includes(node.tagName); node = node.parentElement) {
            distance++
            if (!visible(node) || !hasOutsideContent(node)) continue
            const text = node.innerText
            if (labels.every(label => new RegExp(label).test(text.replace(/[,，\s]/g, '')))) return distance
          }
          return null
        }, labels)
        if (distance !== null) {
          let container = heading
          for (let step = 0; step < distance; step++) container = container.locator('xpath=..')
          return { frame, locator: container }
        }
      }
    }
  }
  return null
}
async function resultText(page: Page, name: string, labels: string[]) {
  const area = await resultArea(page, name, labels)
  return area ? clean(await area.locator.innerText()) : ''
}
const sharedReductionLabel = '相(?:对|较)(?:全部|全)未修复(?:状态)?减少(?:[（(]30日漏量[／/]费用[）)])?'
const reducedVolumeLabel = '(?:减少(?:的)?30日漏量|30日(?:减少|节省)(?:的)?漏量|(?:减少|节省)(?:的)?漏量|' + sharedReductionLabel + ')'
const reducedFeeLabel = '(?:减少(?:的)?(?:30日)?费用|30日(?:减少|节省)(?:的)?费用|(?:减少|节省)(?:的)?费用|(?:30日)?费用(?:减少|节省))'
const metricLabels: Record<string, string[]> = {
  预算实验结果: ['总成本', '每日节水', '行动后(?:每日)?用水', '总体节水率', '回本天数'],
  漏损实验结果: ['每日总漏量', '30日总漏量', '30日费用', reducedVolumeLabel, reducedFeeLabel],
}
async function expectMetrics(page: Page, region: string, expected: Record<string, string>) {
  const labels = [...new Set([...(metricLabels[region] ?? []), ...Object.keys(expected)])]
  const areaLabels = labels.map(label => label === reducedFeeLabel ? '(?:' + label + '|' + sharedReductionLabel + ')' : label)
  for (const [label, number] of Object.entries(expected)) {
    const unitPattern = label === reducedVolumeLabel ? '升' : /费用|成本/.test(label) ? '(?:元|[¥￥])' : /率/.test(label) ? '[%％]' : /回本/.test(label) ? '天' : '升'
    let lastObservation: unknown
    try {
    await expect.poll(async () => {
      const area = await resultArea(page, region, areaLabels)
      if (!area) return null
      const value = number.replace(/[%％]$/, '')
      const observed = await area.locator.evaluate(observedMetricCard, { labelPattern: label, otherLabelPatterns: labels.filter(other => other !== label), value, unitPattern })
      // The collaborative artifact presents both reduction quantities in one
      // labelled row. An existing, wrong fee card must never use this fallback.
      if (label === reducedFeeLabel && observed.reason === 'label-not-found') return lastObservation = await area.locator.evaluate(observedMetricCard,
        { labelPattern: sharedReductionLabel, otherLabelPatterns: labels.filter(other => other !== reducedFeeLabel && other !== reducedVolumeLabel), value, unitPattern, sharedRow: true })
      return lastObservation = observed
    }, { message: region + ': same visible metric card ' + label + '=' + number }).toMatchObject({ matched: true })
    } catch (error) {
      const area = await resultArea(page, region, areaLabels)
      const diagnostic = join(resolve(process.env.GUOLING_CREATION_PARALLEL_OUTPUT_BASE || 'output/creation-followup-20261108'), 'metric-read-failure-' + Date.now() + '.json')
      json(diagnostic, { region, label, number, unitPattern, lastObservation, html: area ? await area.locator.innerHTML() : null })
      throw error
    }
  }
  return resultText(page, region, areaLabels)
}
async function budgetInteraction(page: Page, shot: (suffix: string) => Promise<void>) {
  const budget = await needControl(page, 'input', '可用预算（元）'); await expect(budget.locator).toHaveValue('3000')
  for (const name of ['图书馆查漏', '食堂节水龙头', '教学楼用水提示', '宿舍巡检']) await expect((await needControl(page, 'checkbox', name)).locator).not.toBeChecked()
  await click(page, await needControl(page, 'checkbox', '图书馆查漏')); await click(page, await needControl(page, 'checkbox', '教学楼用水提示'))
  const feasible = await expectMetrics(page, '预算实验结果', { 总成本: '1800', 每日节水: '420', '行动后(?:每日)?用水': '8580', 总体节水率: '4.67%', 回本天数: '857.14' })
  expect(feasible).toContain('可行')
  await shot('budget-feasible')
  await click(page, await needControl(page, 'checkbox', '食堂节水龙头'))
  const over = await expectMetrics(page, '预算实验结果', { 总成本: '4200', 每日节水: '900', '行动后(?:每日)?用水': '8100', 总体节水率: '10.00%', 回本天数: '933.33' })
  expect(over).toContain('超预算'); expect(over).toContain('1200')
  await shot('budget-over')
  await budget.locator.fill('500')
  await click(page, await needControl(page, 'button', '重置预算实验'))
  await expect(budget.locator).toHaveValue('3000')
  for (const name of ['图书馆查漏', '食堂节水龙头', '教学楼用水提示', '宿舍巡检']) await expect((await needControl(page, 'checkbox', name)).locator).not.toBeChecked()
  const reset = await expectMetrics(page, '预算实验结果', { 总成本: '0', 每日节水: '0', '行动后(?:每日)?用水': '9000' })
  return { feasible, over, reset, actualPointer: true, at: Date.now() }
}
async function leakInteraction(page: Page, shot: (suffix: string) => Promise<void>, scopedComparison = false) {
  const defaults = { 图书馆: ['120', '40', '8'], 食堂: ['90', '30', '6'], 宿舍: ['160', '80', '8'] }
  const assertDefaults = async () => {
    for (const [site, values] of Object.entries(defaults)) {
      for (const [index, suffix] of ['实测流量（升/小时）', '正常流量（升/小时）', '持续小时'].entries()) await expect((await needControl(page, 'input', site + suffix)).locator).toHaveValue(values[index])
      await expect((await needControl(page, 'checkbox', '已修复' + site)).locator).not.toBeChecked()
    }
    await expect((await needControl(page, 'input', '单位水费（元/升）')).locator).toHaveValue('0.005')
  }
  await assertDefaults()
  const baseline = await expectMetrics(page, '漏损实验结果', { 每日总漏量: '1640', '30日总漏量': '49200', '30日费用': '246' })
  await shot('leak-baseline')
  await click(page, await needControl(page, 'checkbox', '已修复图书馆'))
  const repaired = await expectMetrics(page, '漏损实验结果', { 每日总漏量: '1000', '30日总漏量': '30000', '30日费用': '150',
    [reducedVolumeLabel]: '19200',
    [reducedFeeLabel]: '96' })
  // Exact 19200 liters and 96 yuan are checked in their own cards above,
  // independently of whether labels precede or follow their values.
  expect(repaired, 'the reduction is explicitly in the visible 30-day context').toContain('30日')
  await shot('leak-repaired')
  // Reset must restore edited inputs as well as repair switches.
  await (await needControl(page, 'input', '图书馆实测流量（升/小时）')).locator.fill('100')
  await (await needControl(page, 'input', '单位水费（元/升）')).locator.fill('0.01')
  await click(page, await needControl(page, 'button', '重置漏损实验')); await assertDefaults()
  const reset = await expectMetrics(page, '漏损实验结果', { 每日总漏量: '1640', '30日总漏量': '49200', '30日费用': '246' })
  let parameterChanges: Record<string, unknown> | undefined
  if (scopedComparison) {
    await (await needControl(page, 'input', '图书馆持续小时')).locator.fill('4')
    const hours = await expectMetrics(page, '漏损实验结果', { 每日总漏量: '1320', '30日总漏量': '39600', '30日费用': '198' })
    await (await needControl(page, 'input', '单位水费（元/升）')).locator.fill('0.01')
    const price = await expectMetrics(page, '漏损实验结果', { 每日总漏量: '1320', '30日总漏量': '39600', '30日费用': '396' })
    await (await needControl(page, 'input', '图书馆实测流量（升/小时）')).locator.fill('20')
    const nonnegative = await expectMetrics(page, '漏损实验结果', { 每日总漏量: '1000', '30日总漏量': '30000', '30日费用': '300' })
    await shot('leak-hours-price-and-zero-floor')
    await click(page, await needControl(page, 'button', '重置漏损实验')); await assertDefaults()
    const restored = await expectMetrics(page, '漏损实验结果', { 每日总漏量: '1640', '30日总漏量': '49200', '30日费用': '246' })
    parameterChanges = { hours, price, nonnegative, restored, actualInputs: true }
  }
  return { baseline, repaired, reset, ...(parameterChanges ? { parameterChanges } : {}), actualPointer: true, at: Date.now() }
}

function pageProjection(project: CourseProjectV10, surfaceId: string, resources?: DocumentResources) {
  if (!project.instances[surfaceId]) return null
  const ids = new Set<string>()
  const visit = (id: string) => { if (ids.has(id)) return; ids.add(id); project.instances[id]?.childIds?.forEach(visit) }
  visit(surfaceId)
  const instances = [...ids].sort().map(id => project.instances[id])
  const definitions = [...new Set(instances.map(instance => instance.definitionId))].sort().map(id => project.definitions[id])
  const ownerIds = new Set(instances.map(instance => instance.implementationOverride ?? project.definitions[instance.definitionId]?.implementation)
    .flatMap(implementation => implementation?.kind === 'source' && implementation.workspace ? [implementation.workspace.ownerId] : []))
  return { instances, definitions, sourceFiles: [...ownerIds].sort().map(ownerId => ({ ownerId,
    files: Object.fromEntries(Object.entries(resources?.components[ownerId] ?? {}).map(([name, bytes]) => [name, [...bytes]])) })) }
}
function pageSourceFacts(project: CourseProjectV10, resources: DocumentResources, surfaceId: string) {
  const page = pageProjection(project, surfaceId, resources)
  return (page?.instances ?? []).flatMap((instance): any[] => {
    const definition = project.definitions[instance.definitionId], implementation = instance.implementationOverride ?? definition?.implementation
    const data = instance.data as Record<string, any>
    if (typeof data.html === 'string' && data.html.trim()) return [{ id: instance.id, kind: 'editable-web-source',
      htmlCharacters: data.html.length, cssCharacters: typeof data.css === 'string' ? data.css.length : 0,
      modules: Object.fromEntries(Object.entries(data.modules ?? {}).map(([name, source]) => [name, String(source).length])) }]
    if (implementation?.kind !== 'source') return []
    const files = implementation.workspace ? resources.components[implementation.workspace.ownerId] ?? {} : {}
    return [{ id: instance.id, kind: 'editable-component-source', sourceCharacters: implementation.source?.length ?? 0,
      workspace: implementation.workspace, files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, bytes.length])) }]
  })
}
function union(intervals: number[][]) {
  let result = 0, start = 0, end = 0
  for (const [a, b] of intervals.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b >= a).sort((a, b) => a[0] - b[0])) {
    if (a > end) { result += end - start; start = a; end = b } else end = Math.max(end, b)
  }
  return result + end - start
}
const providerIntervals = (runs: any[]) => runs.flatMap(run => run.requests).map(request => request.timing?.provider)
  .filter(time => time?.terminalEventAt !== undefined).map(time => [time.startedAt, time.terminalEventAt])
const runEndedAt = (run: any, events: any[]) => events.findLast(event => event.runId === run.runId && event.type === 'run.end')?.time ?? run.updatedAt
function totals(runs: any[]) {
  const requests = runs.flatMap(run => run.requests), tools = runs.flatMap(run => run.tools)
  const usage = Object.fromEntries(['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens'].map(field => {
    const known = requests.filter(request => Number.isFinite(request.usage?.[field]))
    return [field, { knownSubtotal: requests.length === 0 ? 0 : known.length ? known.reduce((n, request) => n + request.usage[field], 0) : null,
      knownRequests: known.length, totalRequests: requests.length, complete: known.length === requests.length }]
  }))
  const uncached = requests.filter(request => Number.isFinite(request.usage?.inputTokens) && Number.isFinite(request.usage?.cachedInputTokens))
  usage.uncachedInputTokens = { knownSubtotal: requests.length === 0 ? 0 : uncached.length ? uncached.reduce((n, request) => n + request.usage.inputTokens - request.usage.cachedInputTokens, 0) : null,
    knownRequests: uncached.length, totalRequests: requests.length, complete: uncached.length === requests.length }
  return { runCount: runs.length, requests: requests.length, failedRequests: requests.filter(request => request.state === 'failed').length,
    unfinishedRequests: requests.filter(request => request.state === 'sending').length, missingUsageRequests: requests.filter(request => !request.usage).length,
    usage, actualModels: [...new Set(requests.map(request => request.actualModel).filter(Boolean))],
    requestPurposes: Object.fromEntries([...new Set(requests.map(request => request.kind ?? 'creation'))].map(kind => [kind, requests.filter(request => (request.kind ?? 'creation') === kind).length])),
    tools: tools.length, toolErrors: tools.filter(tool => tool.result?.kind === 'error').length,
    rejectedOperations: tools.filter(tool => tool.result?.kind === 'document-operation' && ['rejected', 'conflict', 'failed'].includes(tool.result.result?.status)).length,
    notCommitted: tools.filter(tool => tool.result?.data?.commit === 'not_committed').length,
    unknownOutcomes: tools.filter(tool => tool.result?.data?.commit === 'unknown' || tool.result?.result?.status === 'unknown').length,
    providerBusyUnionMs: union(providerIntervals(runs)), providerRoundtripSummedMs: providerIntervals(runs).reduce((n, [a, b]) => n + b - a, 0) }
}
function collaborationAudit(runs: any[], jobs: any[], events: any[], root: string) {
  const parent = runs.find(run => run.runId === root), children = runs.filter(run => run.runId !== root)
  const sources = new Map<string, any>(), visit = (value: any, callback: (node: any) => void) => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) { value.forEach(item => visit(item, callback)); return }
    callback(value); Object.values(value).forEach(item => visit(item, callback))
  }
  for (const tool of parent?.tools ?? []) if (/^(delegate\.|job\.)/.test(tool.call.name)) visit(tool.result, node => {
    if (typeof node.source !== 'string') return
    const ref = resolveJobArtifactSource(node.source)
    if (ref?.kind === 'delegation') sources.set(node.source, { source: node.source, ...ref, version: node.version ?? node.digest, childRunId: node.childRunId })
  })
  const applies: any[] = []
  for (const tool of parent?.tools ?? []) if (tool.call.name === 'project.apply') {
    const input = tool.call.input, operations = input.operations ?? [input]
    for (const [index, operation] of operations.entries()) for (const source of [operation.from, ...(operation.pages ?? []).map((page: any) => page.from)]) {
      if (typeof source !== 'string' || resolveJobArtifactSource(source)?.kind !== 'delegation') continue
      const receipt = input.operations ? tool.result?.data?.operations?.[index]?.data : tool.result?.data
      applies.push({ source, observedSealedSource: sources.has(source), callId: tool.callId, receiptTime: tool.receiptTime,
        commit: receipt?.commit ?? null, usability: receipt?.usability ?? null, receipt: receipt?.receipt ?? null,
        formallyApplied: sources.has(source) && receipt?.commit === 'committed' })
    }
  }
  const parentIntervals = providerIntervals(parent ? [parent] : []), childIntervals = providerIntervals(children)
  const duringChild = (time: number) => children.some(child => time >= child.createdAt && time <= runEndedAt(child, events))
  return { actualChildren: children.map(child => ({ runId: child.runId, delegatedBy: child.delegatedBy, status: child.status })), jobs,
    delegateAgentCalls: (parent?.tools ?? []).filter((tool: any) => tool.call.name === 'delegate.agent').length,
    providerOverlapMs: union(parentIntervals) + union(childIntervals) - union([...parentIntervals, ...childIntervals]),
    // Formal content commits are evidence for review; empty file creation is excluded.
    parentContentCommitsDuringChild: events.filter(event => event.runId === root && event.type === 'document.commit'
      && event.data.applicationStatus === 'applied' && duringChild(event.time)),
    parentWriteReceiptsDuringChild: (parent?.tools ?? []).filter((tool: any) => /^(project\.apply|object\.(insert|update)|batch|surface\.recipe)$/.test(tool.call.name)
      && duringChild(tool.receiptTime)).map((tool: any) => ({ callId: tool.callId, name: tool.call.name, input: tool.call.input, result: tool.result, receiptTime: tool.receiptTime })),
    sealedSources: [...sources.values()], directAdoptionAttempts: applies,
    effectiveParallelism: 'pending independent audit of actual parent content and saved child behavior; overlap/spawn alone is insufficient',
    netBenefit: 'pending paired equal-quality result; failures and necessary repairs must remain cumulative' }
}

function scopedProductionAudit(runs: any[], jobs: any[], candidates: any[], rootRunId: string, project: CourseProjectV10, events: any[]) {
  const parent = runs.find(run => run.runId === rootRunId), children = runs.filter(run => run.delegatedBy?.runId === rootRunId)
  const surfaceId = project.rootIds[3]
  const snapshots = candidates.map(candidate => {
    const observed = JSON.parse(readFileSync(candidate.path, 'utf8'), (_key, value) => value?.__bytes ? new Uint8Array(Buffer.from(value.__bytes, 'base64')) : value)
    return { ...candidate, snapshot: observed.snapshot }
  }).filter(candidate => candidate.snapshot.model.kind === 'course-v10' && candidate.snapshot.model.project.id === project.id)
    .sort((a, b) => a.observedAt - b.observedAt || a.revision - b.revision)
  const masterDocuments = [...new Set(snapshots.map(candidate => candidate.documentId))]
  const receipts = runs.flatMap(run => run.tools.flatMap((tool: any) => {
    const receipt = committedFact(tool.call.name, tool.result)
    return receipt?.status === 'applied' ? [{ runId: run.runId, callId: tool.callId, tool: tool.call.name,
      receiptTime: tool.receiptTime, receipt, effectTargets: tool.effectTargets, writeScopes: tool.writeScopes }] : []
  }))
  const mutations: any[] = [], otherPageMutations: any[] = []
  const previousByDocument = new Map<string, any>()
  for (const candidate of snapshots) {
    const key = candidate.documentId + '/' + candidate.epoch, previous = previousByDocument.get(key)
    previousByDocument.set(key, candidate)
    if (!previous) continue
    const owners = receipts.filter(receipt => receipt.receipt.operationId === candidate.operationId)
    const changedOtherSurfaces = project.rootIds.slice(0, 3).filter(surface => {
      const before = pageProjection(previous.snapshot.model.project, surface, previous.snapshot.model.resources)
      const after = pageProjection(candidate.snapshot.model.project, surface, candidate.snapshot.model.resources)
      return after && !isDeepStrictEqual(before, after)
    })
    if (changedOtherSurfaces.length) otherPageMutations.push({ operationId: candidate.operationId, surfaceIds: changedOtherSurfaces,
      observedAt: candidate.observedAt, receiptTime: owners[0]?.receiptTime ?? null, runIds: owners.map(receipt => receipt.runId), snapshotPath: candidate.path })
    const before = pageProjection(previous.snapshot.model.project, surfaceId, previous.snapshot.model.resources)
    const after = pageProjection(candidate.snapshot.model.project, surfaceId, candidate.snapshot.model.resources)
    if (!before || !after || isDeepStrictEqual(before, after)) continue
    mutations.push({ operationId: candidate.operationId, documentId: candidate.documentId, epoch: candidate.epoch, revision: candidate.revision,
      observedAt: candidate.observedAt, snapshotPath: candidate.path, runIds: owners.map(receipt => receipt.runId),
      receiptTime: owners[0]?.receiptTime ?? null, callIds: owners.map(receipt => receipt.callId) })
  }
  const child = children[0], job = child ? jobs.find(job => job.jobId === child.delegatedBy.jobId) : undefined
  const childEndedAt = child ? runEndedAt(child, events) : null
  const delegateCall = (parent?.tools ?? []).find((tool: any) => tool.call.name === 'delegate.agent')
  const grants = child?.input.documents ?? []
  const writable = grants.flatMap((grant: any) => grant.writable.map((target: any) => ({ documentId: grant.documentId, epoch: grant.epoch, revision: grant.revision, target })))
  const pageGrant = grants.find((grant: any) => masterDocuments.includes(grant.documentId)
    && grant.writable.some((target: any) => target.kind === 'course-surface' && target.surfaceId === surfaceId))
  const observedBeforeChild = pageGrant && snapshots.findLast(candidate => candidate.documentId === pageGrant.documentId
    && candidate.epoch === pageGrant.epoch && candidate.revision <= pageGrant.revision && candidate.observedAt <= child.createdAt
    && candidate.snapshot.model.project.rootIds.includes(surfaceId))
  const duringChild = (mutation: any) => child && (mutation.receiptTime ?? mutation.observedAt) >= child.createdAt
    && (mutation.receiptTime ?? mutation.observedAt) <= childEndedAt
  const childMutations = mutations.filter(mutation => mutation.runIds.includes(child?.runId))
  const parentDuringChild = mutations.filter(mutation => mutation.runIds.includes(rootRunId) && duringChild(mutation))
  const unownedDuringChild = mutations.filter(mutation => !mutation.runIds.length && duringChild(mutation))
  const parentDuringOtherPages = receipts.filter(receipt => receipt.runId === rootRunId && child
    && receipt.receiptTime >= child.createdAt && receipt.receiptTime <= childEndedAt
    && masterDocuments.includes(receipt.receipt.documentId)
    && otherPageMutations.some(mutation => mutation.operationId === receipt.receipt.operationId))
  // Link generated tool payloads to their actual provider request, independently
  // of when a later tool batch commits. No business-keyword guess assigns a page.
  const page4InstanceIds = new Set<string>([...(pageProjection(project, surfaceId)?.instances ?? []).map(instance => instance.id),
    ...snapshots.flatMap(candidate => (pageProjection(candidate.snapshot.model.project, surfaceId)?.instances ?? []).map(instance => instance.id))])
  const childProvider = providerIntervals(children)
  const overlap = (intervals: number[][]) => union(intervals) + union(childProvider) - union([...intervals, ...childProvider])
  const authoringTools = new Set(['project.apply', 'object.insert', 'object.update', 'batch', 'surface.recipe', 'surface.add', 'file.write'])
  const parentContentGeneration = (parent?.tools ?? []).filter((tool: any) => authoringTools.has(tool.call.name)).map((tool: any) => {
    const request = parent.requests.find((request: any) => request.requestId === tool.requestId)
    const time = request?.timing?.provider
    const intervals = Number.isFinite(time?.startedAt) && Number.isFinite(time?.terminalEventAt) ? [[time.startedAt, time.terminalEventAt]] : []
    const receipt = receipts.find(receipt => receipt.runId === rootRunId && receipt.callId === tool.callId)
    const formalPage4Changes = mutations.filter(mutation => receipt && mutation.operationId === receipt.receipt.operationId)
    const formalOtherPageChanges = otherPageMutations.filter(mutation => receipt && mutation.operationId === receipt.receipt.operationId)
    const hostPage4Targets = (tool.effectTargets ?? []).filter((effect: any) => masterDocuments.includes(effect.documentId)
      && (effect.target?.surfaceId === surfaceId || effect.target?.instanceId && page4InstanceIds.has(effect.target.instanceId)))
    const hostPage4Fields = (tool.writeScopes ?? []).flatMap((scope: any) => !masterDocuments.includes(scope.documentId) ? []
      : scope.paths.filter((path: string[]) => path[0] === '@surface' && path[1] === surfaceId
        || path[0] === 'instances' && page4InstanceIds.has(path[1])).map((path: string[]) => ({ documentId: scope.documentId, path })))
    return { callId: tool.callId, requestId: tool.requestId, providerCallId: tool.providerCallId, tool: tool.call.name,
      input: tool.call.input, result: tool.result, requestState: request?.state ?? null, providerTiming: time ?? null,
      providerWindowOverlapWithChildMs: intervals.length ? overlap(intervals) : null,
      receiptTime: tool.receiptTime ?? null, committedAfterChildFinished: child && Number.isFinite(tool.receiptTime) ? tool.receiptTime > childEndedAt : null,
      formalPage4Changes, formalOtherPageChanges, hostPage4Targets, hostPage4Fields,
      page4Attribution: formalPage4Changes.length ? 'formal-author-diff-attributed-to-this-call'
        : hostPage4Targets.length || hostPage4Fields.length ? 'host-resolved-page4-intent' : 'not-resolved-to-page4',
      meaning: 'Actual payload generated by the linked request. Provider-window overlap is observable; exact token production time and whether a later page-4 edit is duplicate production or necessary integration require manual review.' }
  })
  const contentRequestIds = new Set(parentContentGeneration.map((call: any) => call.requestId))
  const parentContentIntervals = providerIntervals(parent ? [{ ...parent, requests: parent.requests.filter((request: any) => contentRequestIds.has(request.requestId)) }] : [])
  const frozenChildInput = child ? { instruction: child.input.instruction, context: child.input.context,
    initialUserMessage: child.messages?.[child.initialUserMessageIndex] } : null
  const frozenTexts: string[] = []
  const collectText = (value: any) => {
    if (typeof value === 'string') frozenTexts.push(value)
    else if (Array.isArray(value)) value.forEach(collectText)
    else if (value && typeof value === 'object') Object.values(value).forEach(collectText)
  }
  collectText(frozenChildInput)
  const requirementSource = 'task-requirements:' + rootRunId
  const originalInstruction = parent?.input.instruction ?? ''
  const originalRequirementPresent = Boolean(originalInstruction) && frozenTexts.some(text => text.includes(requirementSource)
    && (text.includes(originalInstruction) || text.includes(JSON.stringify(originalInstruction).slice(1, -1))))
  const checks = {
    oneNativeChild: children.length === 1 && (parent?.tools ?? []).filter((tool: any) => tool.call.name === 'delegate.agent').length === 1,
    explicitDocumentDelivery: delegateCall?.call.input.delivery === 'document',
    originalRequirementsPreserved: originalRequirementPresent,
    onlyFormalPage4Writable: writable.length === 1 && writable[0].target.kind === 'course-surface'
      && writable[0].target.surfaceId === surfaceId && masterDocuments.includes(writable[0].documentId),
    pageExistedAtFrozenGrant: Boolean(observedBeforeChild),
    childDirectMasterCommit: childMutations.length > 0 && receipts.some(receipt => receipt.runId === child?.runId && masterDocuments.includes(receipt.receipt.documentId)),
  }
  return { status: Object.values(checks).every(Boolean) ? 'formal-scoped-production-evidenced' : 'scoped-route-not-proven', checks,
    surfaceId, masterDocuments, childRunId: child?.runId ?? null, childJobId: job?.jobId ?? null,
    childGrants: grants, delegateCall: delegateCall ? { callId: delegateCall.callId, input: delegateCall.call.input, result: delegateCall.result } : null,
    targetContext: job?.targetContext ?? null, requirementSource, originalRequirementPresent,
    frozenChildInput, frozenJobSources: job?.sources ?? null,
    page4AtGrant: observedBeforeChild ? { documentId: observedBeforeChild.documentId, epoch: observedBeforeChild.epoch,
      revision: observedBeforeChild.revision, snapshotPath: observedBeforeChild.path } : null,
    page4Mutations: mutations, childMasterReceipts: receipts.filter(receipt => receipt.runId === child?.runId),
    childPage4Mutations: childMutations, parentPage4MutationsDuringChild: parentDuringChild, unownedPage4MutationsDuringChild: unownedDuringChild,
    parentOtherMasterReceiptsDuringChild: parentDuringOtherPages,
    otherPageMutations,
    diagnostics: {
      parentProducedMasterContentDuringChild: parentDuringOtherPages.length > 0,
      parentDidNotConcurrentlyAuthorPage4: 'manual-audit-required; commit timestamps alone cannot decide production timing',
      page4CommitTiming: { parentAppliedDuringChild: parentDuringChild.length, unownedChangesDuringChild: unownedDuringChild.length },
      parentProviderOverlapWithChildMs: overlap(providerIntervals(parent ? [parent] : [])),
      parentAuthoringRequestOverlapWithChildMs: overlap(parentContentIntervals), parentContentGeneration,
      possibleDuplicateProductionEvidence: parentContentGeneration.filter((call: any) => call.page4Attribution !== 'not-resolved-to-page4'
        && call.providerWindowOverlapWithChildMs > 0),
      automaticDuplicateProductionVerdict: null,
      rule: 'Preserve request/payload/host-target/formal-diff links, including late commits. Do not require microtransactions while a child runs; unresolved page attribution or provider timing is unknown, not a keyword-based failure or proof of absence.' },
    boundary: 'Formal route checks use frozen page grants, actual child master commits and original requirements. Parallel production and duplication are separately audited diagnostics; identical quality, saved Source and independent visual acceptance remain separate.' }
}

test('Creation parallel followup 20261108: selected actual route', async ({}, info) => {
  const selected = process.env.GUOLING_CREATION_PARALLEL_ROUTE?.trim()
  const retainedPath = process.env.GUOLING_CREATION_PARALLEL_RETAINED_EVIDENCE?.trim()
  test.skip(process.platform !== 'win32' || (!retainedPath && process.env.GUOLING_CREATION_PARALLEL_REAL !== '1') || !selected,
    'Explicit actual-provider opt-in and one selected route are required')
  if (selected !== 'single' && selected !== 'collaborative' && selected !== 'scoped') throw new Error('GUOLING_CREATION_PARALLEL_ROUTE must be single, collaborative or scoped')
  const route: Route = selected
  const resumePath = process.env.GUOLING_CREATION_PARALLEL_RESUME_EVIDENCE?.trim()
  const repairPrompt = process.env.GUOLING_CREATION_PARALLEL_REPAIR_PROMPT?.trim()
  if (retainedPath && (resumePath || repairPrompt)) throw new Error('RETAINED_EVIDENCE is a zero-model observation and cannot be combined with real repair parameters')
  if (!!resumePath !== !!repairPrompt) throw new Error('An explicit repair requires both RESUME_EVIDENCE and REPAIR_PROMPT; the original task is never resubmitted')
  const priorPath = retainedPath ?? resumePath
  const prior = priorPath ? JSON.parse(readFileSync(resolve(priorPath), 'utf8')) : undefined
  if (prior && prior.route !== route) throw new Error('Repair must retain the original selected route')
  const originalCandidate = prior ? openCourseProjectV10Archive(new Uint8Array(readFileSync(prior.finalCandidate.path))) : undefined
  if (prior) {
    const disk = openCourseProjectV10Archive(new Uint8Array(readFileSync(prior.filename)))
    expect(disk.project, 'original saved project must equal its retained candidate before repair').toEqual(originalCandidate!.project)
    expect(resourceJSON(disk.resources), 'original saved resources must equal its retained candidate before repair').toEqual(resourceJSON(originalCandidate!.resources))
  }
  const excludedRunIds = new Set<string>(prior ? [...(prior.repairOf?.excludedRunIds ?? prior.retainedOf?.excludedRunIds ?? []), ...prior.runs.map((run: any) => run.runId)] : [])
  const originalParent = prior?.runs.find((run: any) => run.runId === prior.rootRunId)
  test.setTimeout(2400000)
  const scopedComparison = route === 'scoped' || process.env.GUOLING_CREATION_PARALLEL_SUITE === 'scoped' || prior?.comparisonSuite === 'scoped-page-production'
  const base = resolve(process.env.GUOLING_CREATION_PARALLEL_OUTPUT_BASE?.trim()
    || (scopedComparison ? 'output/scoped-page-production-20261108' : 'output/creation-followup-20261108')); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'parallel-' + route + (retainedPath ? '-posterior-' : prior ? '-repair-' : '-')))
  const workspace = prior?.workspace ?? join(directory, 'workspace'), profile = prior?.profile ?? join(directory, 'profile')
  if (!prior) { mkdirSync(workspace); writeFileSync(join(workspace, sourceName), csv, 'utf8') }
  const filename = prior?.filename ?? join(workspace, outputName), evidence = join(directory, 'evidence.json')
  const facts: Record<string, any> = { status: 'running', route, directory, workspace, profile, filename,
    comparisonSuite: scopedComparison ? 'scoped-page-production' : 'historical-file-delegation',
    businessBrief: prior?.businessBrief ?? parallelFollowupBusinessBrief, prompt: retainedPath ? null : prior ? repairPrompt : parallelFollowupPrompt(route),
    model: retainedPath ? null : 'gpt-6-luna', effort: retainedPath ? null : 'high', nativeConcurrency: retainedPath ? null : 'owner-snapshot',
    automaticRetry: false, submittedPrompts: 0, startedAt: Date.now(), runs: [], jobs: [], events: [], candidates: [], screenshots: [], errors: [],
    acceptanceScope: { checks: ['content', 'experiment-interaction', 'save', 'cold-reopen'],
      authorNavigation: { status: 'not-verified', reason: 'Page changes use editor tabs; authored entry, progression, choice and return paths are not exercised.' },
      fullDelivery: 'not-established' },
    independentAcceptance: { T1: null, T3: null, visual: 'pending independent screenshot review',
      rule: 'Only an independently accepted exact candidate supplies its observed appearance time; run.end is never quality acceptance.' } }
  if (scopedComparison) facts.appearanceSamples = []
  if (prior) facts[retainedPath ? 'retainedOf' : 'repairOf'] = { evidencePath: resolve(priorPath!), originalEvidencePreserved: true, status: prior.status, failure: prior.failure ?? null,
    rootRunId: prior.rootRunId, excludedRunIds: [...excludedRunIds], candidate: prior.finalCandidate, originalAccounting: prior.accounting,
    originalTiming: prior.timing, originalCollaboration: prior.collaboration, originalRouteAdherence: prior.routeAdherence,
    originalRuns: prior.runs.map((run: any) => ({ runId: run.runId, delegatedBy: run.delegatedBy, status: run.status, path: join(prior.directory, 'run-' + run.runId + '.json') })),
    earlierRepair: prior.repairOf ?? prior.retainedOf ?? null, sameWorkspaceAndProfile: true, newDelegationRequested: false,
    accountingBoundary: retainedPath ? 'Zero-model posterior observation only; its elapsed time is not model repair. Original creation/repair costs and failures remain linked.'
      : 'This evidence accounts only for the new repair stage. Original parent/child costs and failures remain in the linked evidence and must be accumulated.' }
  if (retainedPath) {
    // Preserve provenance by link, without copying prior raw collaboration
    // receipts into this zero-model stage's observations.
    delete facts.retainedOf.originalCollaboration
    delete facts.retainedOf.earlierRepair
    facts.retainedOf.earlierEvidencePath = prior.repairOf?.evidencePath ?? prior.retainedOf?.evidencePath ?? null
    facts.zeroModelPosterior = { modelRequests: 0, submittedPrompts: 0, modelCallsPermitted: false, notModelRepair: true }
    facts.accounting = { tree: totals([]), parent: totals([]), children: totals([]), usageBoundary: 'No model is invoked in this offline posterior observation.' }
    facts.collaboration = { status: 'not-run-zero-model-posterior', actualChildren: [], jobs: [], delegateAgentCalls: 0 }
  }
  const persist = () => json(evidence, facts)
  let app: ElectronApplication | undefined, page: Page | undefined, currentRunId = '', collecting = true
  const editor = () => page!.locator('.course-editor-frame').filter({ visible: true })
  const shot = async (name: string) => { const path = join(directory, name + '.png'); await editor().screenshot({ path }); facts.screenshots.push({ name, path, at: Date.now() }); persist() }
  const launch = async (model: boolean, startupKey = model ? 'modelStartup' : 'coldStartup') => {
    const startupStartedAt = Date.now()
    facts[startupKey] = { startedAt: startupStartedAt, status: 'starting', modelTimingIncluded: false }; persist()
    const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    if (model) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
    try { ({ app, page } = await launchM20({ directory, workspace, profile }, { visible: true, windowTimeoutMs: 90000, ...(model ? { oauthEffort: 'high', oauthNativeConcurrency: 'owner' } : {}) })) }
    catch (error) { Object.assign(facts[startupKey], { status: 'failed', finishedAt: Date.now(), wallMs: Date.now() - startupStartedAt }); persist(); throw error }
    finally { if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE; else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous }
    Object.assign(facts[startupKey], { status: 'ready', firstWindowReadyAt: Date.now(), wallMs: Date.now() - startupStartedAt })
    persist()
    page!.on('pageerror', error => { facts.errors.push({ at: Date.now(), message: error.message }); persist() })
    return app!.evaluate(({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      return { pid: process.pid, buildInfo: load('./dist-electron/main/buildInfo.js').BUILD_INFO, userData: app.getPath('userData'), appPath: app.getAppPath() }
    })
  }
  const observe = async () => {
    if (retainedPath) {
      facts.posteriorObserver = 'Actual renderer IPC author reads, real UI and archive round-trip only; no optional Main-debugger event sampler.'
      persist(); return
    }
    const candidateDirectory = join(directory, 'candidates'); mkdirSync(candidateDirectory)
    await app!.evaluate(({ app }, directory) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json'), fs = load('node:fs'), path = load('node:path')
      const state: any = globalThis, host = load('./dist-electron/main/workbench/documentHost.js').documentHost()
      state.__parallelCandidates = []; state.__parallelSaves = []; state.__parallelObservationErrors = []
      const encode = (_key: string, value: unknown) => value instanceof Uint8Array ? { __bytes: Buffer.from(value).toString('base64') } : value
      state.__parallelDocumentOff = host.subscribeEvents((event: any) => {
        try {
          const at = Date.now(), snapshot = event.type === 'changed' ? event.snapshot : undefined
          fs.appendFileSync(path.join(directory, 'document-events.ndjson'), JSON.stringify({ observedAt: at, ...event }, encode) + '\n')
          if (snapshot?.model.kind !== 'course-v10') return
          const candidatePath = path.join(directory, snapshot.documentId + '-r' + snapshot.revision + '-s' + snapshot.sequence + '.json')
          fs.writeFileSync(candidatePath, JSON.stringify({ observedAt: at, operationId: event.operationId, snapshot }, encode))
          state.__parallelCandidates.push({ path: candidatePath, documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, sequence: snapshot.sequence, observedAt: at, operationId: event.operationId })
        } catch (error) { state.__parallelObservationErrors.push({ at: Date.now(), message: String(error) }) }
      })
      state.__parallelSaveOff = host.subscribeSaves((fact: any) => { state.__parallelSaves.push(fact); fs.appendFileSync(path.join(directory, 'save-events.ndjson'), JSON.stringify(fact) + '\n') })
    }, candidateDirectory)
    if (!retainedPath) await page!.evaluate(() => {
      const state = window as any; state.__parallelEvents = []
      state.__parallelExecutionOff = window.desktopAPI.execution!.subscribe(event => state.__parallelEvents.push({ observedAt: Date.now(), ...event }))
    })
  }
  const captureOnce = async () => {
    if (!collecting || !app || !page) return
    const child = app.process()
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Parallel observer: Electron process exited')
    if (page.isClosed()) throw new Error('Parallel observer: observed page closed')
    if (retainedPath) {
      // Deliberately do not read old conversations, runs or delegation jobs.
      // The immutable prior evidence remains the owner of their model costs.
      persist(); return
    }
    const receivedEvents = await page.evaluate(() => (window as any).__parallelEvents ?? [])
    const events = receivedEvents.filter((event: any) => !excludedRunIds.has(event.runId))
    facts.excludedPriorEventRunIds = [...new Set(receivedEvents.filter((event: any) => excludedRunIds.has(event.runId)).map((event: any) => event.runId))]
    const ids = new Set<string>([currentRunId, ...facts.runs.map((run: any) => run.runId), ...events.map((event: any) => event.runId)].filter(Boolean))
    // Read the existing durable owner as well as UI events, including jobs that
    // failed before a child started. Recursion preserves all descendant requests.
    let changed = true
    while (changed) {
      const jobs = await app.evaluate(async ({ app }, ids) => {
        const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
        return load('./dist-electron/main/workbench/workbenchToolServices.js').workbenchDelegationService().listNative(ids)
      }, [...ids])
      facts.jobs = [...new Map([...facts.jobs, ...jobs].map((job: any) => [job.jobId, job])).values()]
      changed = false
      for (const job of jobs) if (job.childRunId && !ids.has(job.childRunId)) { ids.add(job.childRunId); changed = true }
    }
    const records = await page.evaluate(async ids => Promise.all(ids.map(id => window.desktopAPI.execution!.run(id))), [...ids])
    for (const run of records) if (run) {
      const safeSelection = (selection: any) => selection && ({ model: selection.model, parameters: selection.parameters,
        connection: { id: selection.connection.id, revision: selection.connection.revision, provider: selection.connection.provider,
          protocol: selection.connection.protocol, auth: { kind: selection.connection.auth.kind } } })
      const safe = { ...run, input: { ...run.input, selection: safeSelection(run.input.selection), visionSelection: safeSelection(run.input.visionSelection),
        compressionSelection: safeSelection(run.input.compressionSelection) } }
      facts.runs = [...facts.runs.filter((item: any) => item.runId !== run.runId), safe]; json(join(directory, 'run-' + run.runId + '.json'), safe)
    }
    facts.events = events; json(join(directory, 'execution-events.json'), events)
    const observations = await app.evaluate(() => ({ candidates: (globalThis as any).__parallelCandidates ?? [], saves: (globalThis as any).__parallelSaves ?? [], errors: (globalThis as any).__parallelObservationErrors ?? [] }))
    facts.candidates = observations.candidates; facts.saveEvents = observations.saves; facts.observerErrors = observations.errors
    const parent = facts.runs.filter((run: any) => run.runId === currentRunId), children = facts.runs.filter((run: any) => run.runId !== currentRunId)
    facts.accounting = { tree: totals(facts.runs), parent: totals(parent), children: totals(children), usageBoundary: 'Provider-reported counters only; missing values stay unknown. No monetary cost inferred.' }
    facts.collaboration = collaborationAudit(facts.runs, facts.jobs, events, currentRunId); persist()
  }
  const capture = async () => {
    try { await captureOnce() }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const preciseTransient = /^(?:(?:electronApplication|page)\.evaluate: )?Execution context was destroyed(?:, most likely because of a navigation\.)?$/.test(message.split('\n')[0])
      const child = app?.process()
      if (!preciseTransient || !collecting || !app || !page || page.isClosed() || !child?.pid
        || child.exitCode !== null || child.signalCode !== null) throw error
      try { process.kill(child.pid, 0) } catch { throw error }
      ;(facts.observerReadErrors ??= []).push({ at: Date.now(), message, action: 'skip-this-capture-only',
        pid: child.pid, processExitCode: child.exitCode, processSignalCode: child.signalCode, pageClosed: false, processAliveConfirmed: true })
      persist()
      // No model or tool is retried. The next ordinary poll reads current state.
    }
  }
  const sampleAppearance = async () => {
    if (!scopedComparison || !page || page.isClosed()) return
    try {
    const frame = editor().first()
    if (!await frame.count() || !await frame.isVisible()) return
    const stage = frame.locator('[data-observation-source="authoring"][data-observation-project-id][data-observation-revision]').filter({ visible: true }).first()
    if (!await stage.count()) return
    const documentId = await frame.getAttribute('data-document-id')
    if (!documentId) return
    const state = await author(page, documentId)
    const candidate = facts.candidates.findLast((candidate: any) => candidate.documentId === documentId && candidate.epoch === state.epoch && candidate.revision === state.revision)
    if (!candidate || facts.appearanceSamples.some((sample: any) => sample.documentId === documentId && sample.epoch === state.epoch && sample.revision === state.revision)) return
    const sample: any = { documentId, epoch: state.epoch, revision: state.revision, formalObservedAt: candidate.observedAt,
      snapshotPath: candidate.path, startedAt: Date.now(), independentlyQualifiedAt: null, continuousFirstPixelClaim: false }
    try {
      await stage.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      const projection = () => stage.evaluate(element => ({ projectId: element.getAttribute('data-observation-project-id'), revision: Number(element.getAttribute('data-observation-revision')),
        surfaceId: element.getAttribute('data-observation-surface-id') }))
      sample.before = await projection(); sample.path = join(directory, `appearance-${documentId}-r${state.revision}.png`)
      sample.screenshotStartedAt = Date.now(); await frame.screenshot({ path: sample.path }); sample.screenshotFinishedAt = Date.now()
      sample.after = await projection()
      sample.identityBracketed = sample.before.projectId === state.project.id && sample.after.projectId === state.project.id
        && sample.before.revision === state.revision && sample.after.revision === state.revision && sample.before.surfaceId === sample.after.surfaceId
      sample.meaning = 'Read-only sampled render opportunity for this exact candidate; independent visual confirmation and first-qualified time remain unset.'
    } catch (error) { sample.error = String(error) }
    facts.appearanceSamples.push(sample); persist()
    } catch (error) {
      facts.appearanceSamples.push({ startedAt: Date.now(), error: String(error), identityBracketed: false, independentlyQualifiedAt: null }); persist()
    }
  }
  const open = async () => {
    await m20Row(page!, outputName).dblclick(); await expect(editor()).toBeVisible({ timeout: 45000 })
    const id = await editor().getAttribute('data-document-id'); expect(id).toBeTruthy(); return id!
  }
  const go = async (id: string) => {
    // Locate content for its behavior checks; editor tabs do not verify an authored navigation path.
    const button = editor().getByTestId('bottom-scene-' + id).locator('.bottom-scene-card__main')
    await button.click(); await expect(button).toHaveAttribute('aria-current', 'page')
  }
  const exercise = async (id: string, label: string) => {
    const before = await author(page!, id), native = assertNative(before.project)
    for (const [index, root] of before.project.rootIds.entries()) { await go(root); await shot(label + '-page-' + (index + 1)) }
    const chrome = editor().getByTestId('course-try-run-chrome'); await chrome.getByRole('button', { name: '试运行', exact: true }).click()
    await go(before.project.rootIds[2]); const budget = await budgetInteraction(page!, suffix => shot(label + '-' + suffix)); await shot(label + '-budget-reset')
    await go(before.project.rootIds[3]); const leak = await leakInteraction(page!, suffix => shot(label + '-' + suffix), scopedComparison); await shot(label + '-leak-reset')
    await chrome.getByRole('button', { name: '编辑', exact: true }).click()
    const after = await author(page!, id)
    expect(after.project, 'runtime tests retain author state').toEqual(before.project)
    expect(resourceJSON(after.resources)).toEqual(resourceJSON(before.resources))
    const source = scopedComparison ? pageSourceFacts(after.project, after.resources, after.project.rootIds[3]) : undefined
    if (scopedComparison) expect(source!.length, 'page 4 retains editable authored Source alongside actual runtime behavior').toBeGreaterThan(0)
    facts[label] = { native, budget, leak, ...(source ? { page4AuthorSource: source } : {}), at: Date.now() }; persist(); return after
  }
  try {
    persist(); facts.runtime = await launch(!retainedPath, retainedPath ? 'posteriorStartup' : 'modelStartup')
    const expectedBuild = process.env.GUOLING_CREATION_PARALLEL_EXPECTED_BUILD_ID?.trim()
    if (scopedComparison) expect(expectedBuild, 'new matched scoped/single comparison fixes its source build explicitly').toBeTruthy()
    expect(facts.runtime.buildInfo.buildId).not.toBe('source-unbuilt')
    if (expectedBuild) expect(facts.runtime.buildInfo.buildId).toBe(expectedBuild)
    const carrierCheck = process.env.GUOLING_CREATION_PARALLEL_CARRIER_CHECK === '1'
    if (carrierCheck) {
      expect(retainedPath, 'carrier check is zero-model retained-artifact verification only').toBeTruthy()
      expect(expectedBuild, 'a carrier check pins its new build explicitly').toBeTruthy()
      facts.carrierCheck = { originalBuild: prior.runtime.buildInfo, currentBuild: facts.runtime.buildInfo,
        boundary: 'Final carrier compatibility only; never a new model timing or matched-route comparison.' }
    } else if (prior) expect(facts.runtime.buildInfo, 'continuation observes the exact original build').toEqual(prior.runtime.buildInfo)
    if (!retainedPath) {
      facts.modelConfiguration = await configureActualOfficeModel(page!, 'high')
      facts.nativeConcurrencyLimit = await page!.evaluate(async () => (await window.desktopAPI.executionSettings!.read()).profile.nativeConcurrencyLimit)
    } else {
      facts.posteriorSessionOffline = { privateElectronHttpAndHttpsBlocked: true, chromiumOffline: true, ordinaryAppLaunch: true, oauthBootstrapUsed: false }
      facts.posteriorStartedAt = Date.now()
      facts.timing = { phase: 'zero-model-posterior-not-model-repair', modelWallMs: 0, modelRequests: 0 }
    }
    await chooseM20Workspace(app!, page!, workspace); await observe()
    const assistant = page!.getByRole('region', { name: '创作助手', exact: true })
    if (prior && !retainedPath) {
      expect(readFileSync(join(workspace, sourceName), 'utf8'), 'repair never rewrites the retained CSV').toBe(csv)
      const id = await open(), before = await author(page!, id)
      expect(before.project, 'actual reopened author project matches the original candidate before any model repair').toEqual(originalCandidate!.project)
      expect(resourceJSON(before.resources), 'actual reopened author resources match the original candidate before any model repair').toEqual(resourceJSON(originalCandidate!.resources))
      facts.repairBefore = { documentId: id, epoch: before.epoch, revision: before.revision, dirty: before.dirty, checkedAt: Date.now() }; persist()
      for (const [index, root] of before.project.rootIds.entries()) { await go(root); await shot('repair-before-page-' + (index + 1)) }
      const afterObservation = await author(page!, id)
      expect(afterObservation.project, 'repair-before screenshots never edit the author project').toEqual(before.project)
      expect(resourceJSON(afterObservation.resources)).toEqual(resourceJSON(before.resources))
      const disk = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
      expect(disk.project).toEqual(originalCandidate!.project); expect(resourceJSON(disk.resources)).toEqual(resourceJSON(originalCandidate!.resources))
      const back = page!.getByRole('button', { name: '返回工作台', exact: true })
      if (await back.isVisible()) await back.click()
      const space = await page!.evaluate(root => window.desktopAPI.execution!.workspace(root), workspace)
      const conversation = space.conversations.find(conversation => conversation.conversationId === originalParent?.input.conversationId)
      expect(conversation, 'the original conversation still owns this repair').toBeDefined()
      const conversationButton = page!.getByRole('navigation', { name: '工作空间会话', exact: true }).getByRole('button', { name: conversation!.title || '新会话', exact: true })
      await expect(conversationButton).toHaveCount(1); await conversationButton.click(); await expect(conversationButton).toHaveAttribute('aria-current', 'page')
      facts.repairBefore.conversationId = conversation!.conversationId; facts.repairBefore.screenshotsFinishedAt = Date.now(); persist()
    }
    if (!retainedPath) {
      await assistant.getByRole('button', { name: /^权限：/ }).click(); await assistant.getByRole('menuitemradio', { name: /^完全访问（工作空间）/ }).click()
      facts.phase = prior ? 'necessary-repair' : 'creation'; facts.submissionStartedAt = Date.now(); persist()
      await assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true }).fill(facts.prompt)
      facts.submissionAttemptedAt = Date.now(); facts.submittedPrompts = 1; persist()
      await assistant.getByRole('button', { name: '发送', exact: true }).click()
      await expect.poll(async () => currentRunId = await page!.evaluate(excluded => (window as any).__parallelEvents.find((event: any) => event.runId && !excluded.includes(event.runId))?.runId ?? '', [...excludedRunIds]), { timeout: 45000 }).not.toBe('')
      facts.rootRunId = currentRunId; persist()
      await expect.poll(async () => { await capture(); await sampleAppearance(); const run = facts.runs.find((run: any) => run.runId === currentRunId); return run && terminal.has(run.status) ? run.status : null }, { timeout: 1800000, intervals: [1000, 2000] }).not.toBeNull()
      facts.parentTerminalObservedAt = Date.now(); persist()
      await expect.poll(async () => {
        await capture()
        return facts.runs.every((run: any) => terminal.has(run.status) && run.requests.every((request: any) => request.state !== 'sending')
          && run.tools.every((tool: any) => !['pending', 'executing'].includes(tool.state))) && facts.jobs.every((job: any) => job.terminal)
      }, { timeout: 60000, intervals: [500, 1000] }).toBe(true)
      facts.treeSettledObservedAt = Date.now(); await sampleAppearance()
      const parent = facts.runs.find((run: any) => run.runId === currentRunId)
      if (prior) expect(parent.input.conversationId, 'new necessary repair continues the selected original conversation').toBe(originalParent.input.conversationId)
      facts.timing = { parentWallMs: parent.updatedAt - parent.createdAt,
        treeSettledWallMs: Math.max(...facts.runs.map((run: any) => run.updatedAt)) - parent.createdAt,
        submissionToTreeSettledObservationMs: facts.treeSettledObservedAt - facts.submissionStartedAt,
        firstCandidateIsNotQualified: true, phase: prior ? 'necessary-repair-only-original-costs-excluded' : 'initial-creation' }
      for (const run of facts.runs) {
        expect(run.input.selection).toMatchObject({ model: 'gpt-6-luna', parameters: { reasoning: { effort: 'high' } }, connection: { provider: 'openai', protocol: 'chatgpt-responses', auth: { kind: 'oauth' } } })
        expect(run.requests.every((request: any) => !request.actualModel || /^gpt-6-luna(?:-|$)/.test(request.actualModel))).toBe(true)
      }
      // No adoption-count gate is substituted for the actual four-page quality
      // contract. The independent audit can reject a claimed collaborative route.
      facts.routeAdherence = { requested: prior ? 'necessary-repair-without-new-delegation' : route, actualNativeChildren: facts.runs.length - 1, actualDelegateAgentCalls: facts.collaboration.delegateAgentCalls, status: 'pending audit' }
      persist(); expect(parent.status, 'failed/partial first attempt is retained without resubmission').toBe('completed')
    }
    expect(readFileSync(join(workspace, sourceName), 'utf8'), 'the actual source CSV remains unchanged').toBe(csv)
    expect(existsSync(filename), 'only the real assistant creates the delivered GLX').toBe(true)
    facts.sourceNote = readFileSync(join(workspace, '来源说明.md'), 'utf8'); expect(facts.sourceNote).toMatch(/虚构/)
    const id = await open(), initial = await author(page!, id)
    if (retainedPath) {
      expect(initial.project, 'posterior observes the exact retained project before interacting').toEqual(originalCandidate!.project)
      expect(resourceJSON(initial.resources), 'posterior observes the exact retained Source/resources before interacting').toEqual(resourceJSON(originalCandidate!.resources))
      facts.posteriorBefore = { documentId: id, epoch: initial.epoch, revision: initial.revision, dirty: initial.dirty, checkedAt: Date.now() }
    }
    const candidate = facts.candidates.findLast((candidate: any) => candidate.documentId === id && candidate.epoch === initial.epoch && candidate.revision === initial.revision)
    const candidatePath = join(directory, 'candidate.glx'); writeFileSync(candidatePath, createCourseProjectV10Archive({ project: initial.project, resources: initial.resources }))
    facts.finalCandidate = { path: candidatePath, documentId: id, epoch: initial.epoch, revision: initial.revision,
      observedAt: candidate?.observedAt ?? null, observationPath: candidate?.path ?? null, qualifiedAt: null }; persist()
    if (scopedComparison) {
      facts.finalCandidate.appearanceSamples = facts.appearanceSamples.filter((sample: any) => sample.documentId === id && sample.epoch === initial.epoch && sample.revision === initial.revision)
      facts.firstFormalCandidate = facts.candidates[0] ?? null
      facts.stageTimeline = { submittedAt: facts.submissionAttemptedAt ?? null, firstFormalCandidateAt: facts.candidates[0]?.observedAt ?? null,
        parentTerminalObservedAt: facts.parentTerminalObservedAt ?? null, treeSettledObservedAt: facts.treeSettledObservedAt ?? null,
        independentQualification: 'pending; no candidate appearance or run end is promoted to accepted T1' }
      if (route === 'scoped' && !prior) facts.scopedProduction = scopedProductionAudit(facts.runs, facts.jobs, facts.candidates, currentRunId, initial.project, facts.events)
      else if (route === 'scoped') facts.scopedProduction = { status: 'linked-original-stage-not-repeated', evidencePath: resolve(priorPath!), original: prior.scopedProduction ?? null }
      persist()
    }
    await exercise(id, 'hot'); facts.hotMechanicalPassedAt = Date.now()
    facts.phase = 'save'; facts.saveStartedAt = Date.now(); await editor().getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await author(page!, id)).dirty).toBe(false)
    const saved = await author(page!, id), archive = openCourseProjectV10Archive(new Uint8Array(readFileSync(filename)))
    expect(archive.project).toEqual(saved.project); expect(resourceJSON(archive.resources)).toEqual(resourceJSON(saved.resources))
    facts.savedAt = Date.now(); await capture(); collecting = false
    await closeM20(app!); app = undefined
    facts.phase = 'cold'; facts.coldRuntime = await launch(false)
    expect(facts.coldRuntime.pid).not.toBe(facts.runtime.pid); expect(facts.coldRuntime.buildInfo).toEqual(facts.runtime.buildInfo)
    facts.coldOffline = { privateElectronHttpAndHttpsBlocked: true, chromiumOffline: true, hostNetworkDisabled: false }
    await chooseM20Workspace(app!, page!, workspace)
    const coldId = await open(), cold = await author(page!, coldId)
    expect(cold.dirty).toBe(false); expect(cold.project).toEqual(saved.project); expect(resourceJSON(cold.resources)).toEqual(resourceJSON(saved.resources))
    await exercise(coldId, 'cold'); facts.coldMechanicalPassedAt = Date.now()
    if (route === 'scoped' && !prior) {
      persist()
      expect(facts.scopedProduction.checks, 'formal page collaboration is a separate measured route contract after identical quality/save/cold checks')
        .toEqual(Object.fromEntries(Object.keys(facts.scopedProduction.checks).map(key => [key, true])))
      facts.routeAdherence.status = 'formal-scoped-production-evidenced-content-mechanical-pass-author-navigation-and-visual-pending'
    }
    facts.status = 'content-interaction-save-cold-pass-author-navigation-visual-and-collaboration-audit-pending'; facts.phase = 'complete'
    if (retainedPath) facts.timing.posteriorToMechanicalAcceptanceMs = facts.coldMechanicalPassedAt - facts.posteriorStartedAt
    else facts.timing.submissionToMechanicalAcceptanceMs = facts.coldMechanicalPassedAt - facts.submissionStartedAt
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.stack ?? error.message : String(error)
    await capture().catch(() => undefined)
    if (page && !page.isClosed()) await shot('failure').catch(() => undefined)
    if (collecting && page && !page.isClosed()) {
      const pending = facts.runs.filter((run: any) => !terminal.has(run.status) || run.requests.some((request: any) => request.state === 'sending')).map((run: any) => run.runId)
      if (pending.length) {
        facts.cleanupStop = { at: Date.now(), runIds: pending, reason: 'acceptance failure; no replay' }; persist()
        await page.evaluate(async ids => { for (const id of ids) await window.desktopAPI.execution!.stop(id) }, pending).catch(() => undefined)
        await expect.poll(async () => { await capture(); return facts.runs.every((run: any) => terminal.has(run.status) && run.requests.every((request: any) => request.state !== 'sending')) }, { timeout: 30000, intervals: [500, 1000] }).toBe(true).catch(() => undefined)
      }
    }
    throw error
  } finally {
    await capture().catch(() => undefined)
    facts.finishedAt = Date.now(); facts.sourceUnchanged = readFileSync(join(workspace, sourceName), 'utf8') === csv
    facts.assertionFailures = info.errors.map(error => error.message ?? String(error)); persist()
    if (app) await closeM20(app)
    await info.attach('parallel followup evidence', { path: evidence, contentType: 'application/json' })
  }
})
