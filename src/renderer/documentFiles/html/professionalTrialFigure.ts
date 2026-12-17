import { createNativeChartLayout } from '../../../shared/nativeChartView'
import { createNativeChartPainter } from '../../../shared/nativeChartSvg'
import { cellName } from '../../../shared/workbench/xlsxCoordinates'
import type { XlsxTrialSeries } from '../../../shared/workbench/xlsxTrialSeries'
import { trialJson } from '../../../core/course/trialFigure'
import {
  checkedTrialChart, createTrialPresentation, trialProjection,
  type TrialColumns, type TrialPresentation, type TrialSelection,
} from '../../../core/course/trialPresentation'

/** Standalone HTML. The same chart layout, painter and data projection are
 * embedded once. No hosting application, workbook path or reader writes. */
function mountTrial(project: typeof trialProjection, paint: ReturnType<typeof createNativeChartPainter>) {
  const figure = document.currentScript!.parentElement!
  const series: XlsxTrialSeries = JSON.parse(figure.querySelector('[data-trial-data]')!.textContent!)
  const view: TrialPresentation = JSON.parse(figure.querySelector('[data-trial-view]')!.textContent!)
  const get = (id: string) => document.getElementById('trial-' + id)!
  const number = get('number') as HTMLInputElement, slider = get('slider') as HTMLInputElement
  const title = get('title'), chart = get('chart'), notice = get('notice')
  const unit = series.decision!.unit ?? ''
  const original = project(view, series, series.original)
  const ratio = (reading: typeof original) => reading.numerator !== undefined && reading.denominator !== undefined
    ? reading.numerator + ' / ' + reading.denominator : ''
  const difference = (reading: typeof original) => reading.difference === undefined ? ''
    : reading.difference > 0 ? '还差 ' + reading.difference + unit
      : reading.difference === 0 ? '刚好达标' : '已超过 ' + -reading.difference + unit
  const summary = (reading: typeof original) =>
    [ratio(reading), reading.reading, reading.result, difference(reading)].filter(Boolean).join(' · ')
  const initial = view.value ?? series.original
  for (const input of [number, slider]) {
    input.min = String(series.minimum)
    input.max = String(series.maximum)
    input.value = String(initial)
  }
  view.label = get('label').textContent!
  get('min').textContent = number.min
  get('max').textContent = number.max
  title.textContent = view.title
  title.style.cssText = 'font-size:' + view.style.fontSize + 'px'
  title.style.color = view.style.textColor
  title.style.fontFamily = view.style.fontFamily
  get('facts').textContent = '实报 ' + series.original + '　' + summary(original)
  get('threshold').textContent = original.referenceLabel
  figure.style.setProperty('--accent', view.accent)
  const feedback = view.feedback.map((entry, i) => {
    const node = document.createElement('span')
    node.id = 'trial-feedback-' + i
    node.textContent = entry.text
    get('feedback').append(node)
    return node
  })
  let reading = project(view, series, initial), previousWidth = 0
  function draw() {
    const { chart: data, labels, focus, percent, reference } = reading
    const width = chart.clientWidth || 540
    previousWidth = width
    const horizontal = data.chartType === 'bar' && data.style.barDirection === 'horizontal'
    const legend = data.style.showLegend && /^(top|bottom)$/.test(data.style.legendPosition) ? 30 : 0
    const height = Math.max(164, horizontal ? 52 + Math.max(31, data.style.fontSize * 1.8) * data.categories.length : 196) + legend
    chart.style.height = height + 'px'
    chart.innerHTML = paint({ ...data, title: '' }, width, height, figure.dataset.trialTable, {
      pointLabels: labels, formatTick: value => String(Math.round(value * 100) / 100) + (percent ? '%' : ''),
      categoryColors: { [focus.categoryId]: view.accent }, identifyPoints: true,
      reference: view.showThreshold ? { value: reference, color: '#a1411f' } : undefined,
    })
    for (const [attr, part] of [['category', 'category'], ['series', 'series'], ['point', 'point']]) {
      const name = 'data-chart-' + attr + '-id'
      for (const label of chart.querySelectorAll('text[' + name + ']')) label.id = 'trial-' + part + '-' + label.getAttribute(name)
    }
    get('threshold').classList.toggle('marked', !!chart.querySelector('[data-chart-reference]'))
  }
  function update() {
    const n = number.valueAsNumber
    const bad = !Number.isInteger(n) || n < series.minimum || n > series.maximum
    number.setAttribute('aria-invalid', String(bad))
    notice.textContent = bad ? '请输入 ' + number.min + ' 至 ' + number.max + ' 的整数。仍显示 ' + reading.value + ' 的结果。' : ''
    if (bad) return
    reading = project(view, series, n)
    const actual = n === series.original
    const state = actual ? '实报' : '假设'
    figure.dataset.achieved = String(reading.achieved)
    slider.value = String(n)
    slider.setAttribute('aria-valuetext', state + ' ' + n + unit)
    get('state').textContent = state
    get('result').textContent = reading.result
    get('ratio').textContent = ratio(reading)
    get('reading').textContent = (reading.focus.alias ?? reading.focus.source) + ' ' + reading.reading
    get('gap').textContent = difference(reading)
    feedback.forEach((el, i) => { el.hidden = i !== reading.feedbackIndex })
    draw()
  }
  slider.addEventListener('input', () => { number.value = slider.value; update() })
  number.addEventListener('input', update)
  get('reset').addEventListener('click', () => { number.value = String(series.original); update() })
  get('download')?.addEventListener('click', event => {
    if (number.getAttribute('aria-invalid') === 'true') return event.preventDefault()
    const text = [get('facts').textContent, get('threshold').textContent,
      get('state').textContent + ' ' + view.label + ' ' + reading.value, summary(reading),
      ...reading.chart.categories.map((category, i) => category.label + '\t' + reading.labels[view.points[i].id])].join('\n')
    const target = event.currentTarget as HTMLAnchorElement
    const area = get('copy') as HTMLTextAreaElement
    area.value = text
    area.hidden = false
    if (document.baseURI.startsWith('courseware-preview:')) {
      event.preventDefault()
      area.focus()
      area.select()
      return
    }
    const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/plain;charset=utf-8' }))
    target.href = url
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })
  update()
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => {
    if (previousWidth !== chart.clientWidth) draw()
  }).observe(chart)
}

const escaped = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')

export function createProfessionalTrialFigure(table: TrialSelection, options: TrialColumns, tableId: string, series: XlsxTrialSeries) {
  const view = createTrialPresentation(table, options, series)
  checkedTrialChart(view, series)
  const address = (index: number) => cellName({ row: table.coordinates.rows.at(index)!, column: table.coordinates.columns.at(index)! })
  const id = escaped(tableId), { label, ...presentation } = view
  const script = '(' + mountTrial.toString() + ')(' + trialProjection.toString()
    + ',(' + createNativeChartPainter.toString() + ')((' + createNativeChartLayout.toString() + ')()))'
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>数据试算</title><style>
*{box-sizing:border-box}
body{margin:0;color:#19364a;font:15px/1.42 system-ui,sans-serif;font-variant-numeric:tabular-nums;background:white}
figure{--rule:#a1411f;max-width:52rem;margin:0 auto;padding:clamp(9px,2vw,17px);overflow-wrap:anywhere}
h2{margin:0;font-weight:700;line-height:1.35}
.row{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center}
.top{justify-content:space-between}
#trial-threshold{font-size:14px;color:var(--rule);font-weight:650}
.marked::before{content:"";display:inline-block;vertical-align:middle;width:18px;border-top:2px dashed;margin-right:6px}
.summary{background:#fff4e8;color:#81421d;border-radius:10px;padding:10px 12px}
[data-achieved=true] .summary{background:#e7f5ef;color:#085947}
#trial-reading,#trial-result{font-size:clamp(17px,3.8vw,22px);font-weight:750}
#trial-state{font-weight:650}
#trial-gap{font-weight:700}
#trial-feedback{font-size:14px;line-height:1.5}
#trial-facts{font-size:14px;color:#385169;margin:8px 0}
label{font-weight:650}
button,input,textarea{font:inherit;color:inherit}
input,button{min-height:42px;border:1px solid #98adba;background:#fff;border-radius:8px;padding:5px 10px}
input[type=number]{width:5.1em}
button{font-weight:600;cursor:pointer}
.range{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:10px;align-items:center}
input[type=range]{width:100%;padding:0;margin:0;cursor:pointer;accent-color:var(--accent)}
#trial-notice{color:#953917}
textarea{width:100%}
@media(max-width:420px){.row{gap:5px 8px}figure{font-size:14px}input,button{padding-inline:7px}}
</style></head><body>
<figure data-trial-table="${id}" data-id="${id}" data-trial-input="${escaped(series.input)}" data-trial-range="${address(0)}:${address(-1)}">
<div data-cw-move-anchor="trial-title">
<div class="row top"><h2 id="trial-title"></h2><span id="trial-threshold"></span></div>
<div id="trial-chart"></div>
</div>
<div class="summary" aria-live="polite" aria-atomic="true">
<div class="row"><span id="trial-state"></span><strong id="trial-result"></strong><span id="trial-ratio"></span><output id="trial-reading"></output><span id="trial-gap"></span></div>
<div id="trial-feedback"></div></div>
<div id="trial-facts"></div>
<div class="row"><label class="row"><span id="trial-label">${escaped(label)}</span><input type="number" inputmode="numeric" step="1" id="trial-number" aria-describedby="trial-notice"></label>
<button id="trial-reset" type="button">恢复原值</button></div>
<div class="range"><span id="trial-min"></span><input id="trial-slider" type="range" step="1" aria-label="调整${escaped(label)}"><span id="trial-max"></span></div>
<div id="trial-notice" role="status"></div>
${view.takeaway ? '<a href="#" id="trial-download" download="试算结果.txt">带走试算结果</a><textarea id="trial-copy" hidden readonly rows="6" aria-label="本次试算结果"></textarea>' : ''}
<script type="application/json" data-trial-data>${trialJson(series)}</script>
<script type="application/json" data-trial-view>${trialJson(presentation)}</script>
<script>${script}</script></figure></body></html>`
}
