import type { ProjectData } from '../../core/v2/guolingProject'
import { publicReadings } from '../../core/delivery/workbook'
import type { GlxSourceChange } from '../../shared/workbench/glxDesktop'
import { parseXlsxSelectionRange } from '../../shared/workbench/xlsxSelection'
import { cellName } from '../../shared/workbench/xlsxCoordinates'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import { prepareArtwork } from './GlxInsertMenu'
import { chartSettingsTag, type DataFigure } from './glxDataFigureSettings'
export { chartSettings, type DataFigure } from './glxDataFigureSettings'

type Trial = NonNullable<ProjectData['bindings']['trials']>[number]

export function figureDefaults(grid: string[][], header: boolean): DataFigure {
  const palette = ['#217969', '#d37e29', '#5865b2', '#bf506d', '#3479b1']
  const category = grid[0].length > 1
  return { grid, header, category, title: '', type: grid.flat().length === 1 ? 'value' : 'bar', axes: true,
    maximum: '', legend: true, trial: false, threshold: '', below: '尚未达到目标', above: '达到目标',
    columns: grid[0].map((_, i) => ({ enabled: true, color: palette[(i + palette.length - Number(category)) % palette.length] })) }
}

export function workbookGrid(sheet: Worksheet, range: string) {
  const { first, last } = parseXlsxSelectionRange(range)
  if ((last.row - first.row + 1) * (last.column - first.column + 1) > 20000)
    throw new Error('请缩小制图区域，单次最多选取 20,000 格。')
  const grid: string[][] = []
  for (let row = first.row; row <= last.row; row++) {
    const line: string[] = []
    for (let column = first.column; column <= last.column; column++) {
      if (sheet.hiddenRows?.includes(row) || sheet.hiddenColumns?.some(c => column >= c.min && column <= c.max))
        throw new Error('请选用可见行列。')
      line.push(cellName({ row, column }))
    }
    grid.push(line)
  }
  const values = new Map(sheet.cells.map(cell => [cell.cell, cell]))
  const header = grid.length > 1 && grid[0].every(key => typeof values.get(key)?.value !== 'number' && !values.get(key)?.formula)
  return { grid, header, values }
}

export function checkedFigure(config: DataFigure) {
  if (!config.columns.some((c, i) => c.enabled && (i || !config.category)) || config.grid.length <= Number(config.header))
    throw new Error('请至少保留一个数据系列和一行数据。')
  if ((config.maximum && !(+config.maximum > 0)) || (config.threshold && !Number.isFinite(+config.threshold)))
    throw new Error('请检查纵轴上限和反馈阈值。')
  return config
}

/** A normal HTML figure. Read either ordinary table cells in the same
 * document or the workbook API already supplied by preview and delivery. */
export function dataFigure(config: DataFigure) {
  return `<figure class="data-figure" style="margin:0;padding:12px;background:white;color:#163a3c;font:16px/1.45 system-ui">
<figcaption style="font-weight:600"></figcaption>
<div class="chart-tools"></div><div class="chart-view"></div><output aria-live="polite"></output>
${chartSettingsTag(checkedFigure(config))}
<script>
(() => {
  const figure = document.currentScript.parentElement
  const config = JSON.parse(figure.querySelector(".chart-settings").textContent)
  const view = figure.querySelector(".chart-view"), note = figure.querySelector("output")
  const id = key => config.sheet ? "reading-" + key : key
  const element = (parent, tag, text, key) => {
    const n = tag === "svg" || parent.namespaceURI === "http://www.w3.org/2000/svg"
      ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag)
    if (text != null) n.textContent = String(text)
    if (key) n.setAttribute("aria-describedby", id(key))
    parent.append(n)
    return n
  }
  try {
    const book = config.sheet && window.workbook.sheet(config.sheet, config.occurrence)
    const address = key => book?.addresses?.[key] ?? key
    const keys = config.grid.flat()
    const base = Object.fromEntries(keys.map(key => [key, book ? book.cell(key) : document.getElementById(key).textContent.trim()]))
    const series = config.columns.map((item, i) => ({ ...item, i })).filter(s => s.enabled && (!config.category || s.i))
    const rows = config.grid.slice(Number(config.header))
    const caption = figure.querySelector("figcaption")
    caption.textContent = config.title
    const refs = element(figure, "div")
    refs.hidden = true
    function draw(values) {
      view.replaceChildren()
      note.textContent = ""
      if (book) {
        refs.replaceChildren()
        for (const key of keys) element(refs, "span", address(key) + " " + (values[key] ?? "")).id = id(key)
      }
      if (config.legend) for (const s of series) {
        const key = config.grid[0][s.i]
        const name = config.header ? values[key] : "系列 " + (s.i+1-Number(config.category))
        const label = element(view, "span", "● " + (name || address(key)), key)
        label.style.cssText = "display:inline-block;margin-right:14px"
        label.style.color = s.color
      }
      const selected = rows.flatMap(row => series.map(s => row[s.i]))
      if (config.type === "value") {
        rows.forEach(row => {
          const line = element(view, "div")
          if (config.category) element(line, "span", values[row[0]] + " ", row[0])
          for (const s of series) {
            const key = row[s.i]
            const n = element(line, "strong", String(values[key] ?? "—") + " ", key)
            n.style.color = s.color
            n.style.fontSize = "1.5em"
          }
        })
      } else {
        const number = key => values[key] == null || values[key] === "" ? NaN : Number(values[key])
        const finite = selected.map(number).filter(Number.isFinite)
        if (!finite.length) { note.textContent = "请为图表选择数值系列。"; return }
        const low = Math.min(0, ...finite), high = Math.max(Number(config.maximum) || 0, ...finite) || (low ? 0 : 1)
        const y = n => 187 - (n - low) / (high - low) * 157
        const svg = element(view, "svg")
        svg.setAttribute("viewBox", "0 0 510 225")
        svg.style.cssText = "display:block;width:100%;font:13px system-ui"
        function shape(tag, attrs, content, key) {
          const n = element(svg, tag, content, key)
          for (const [k,v] of Object.entries(attrs)) n.setAttribute(k, v)
          return n
        }
        if (config.axes) {
          for (const value of [low, (low + high)/2, high]) {
            shape("line", { x1:55, x2:505, y1:y(value), y2:y(value), stroke:"#d9e5e4" })
            shape("text", { x:49, y:y(value)+4, "text-anchor":"end", fill:"#495f5d" }, +value.toPrecision(4))
          }
        }
        const slot = 450 / rows.length, width = slot * .76 / series.length
        const last = []
        rows.forEach((row, i) => {
          const cx = 55 + slot * (i + .5)
          if (config.axes) shape("text", { x:cx, y:212, "text-anchor":"middle" },
            config.category ? values[row[0]] : i + 1, config.category ? row[0] : undefined)
          series.forEach((s, j) => {
            const key = row[s.i], value = number(key)
            if (!Number.isFinite(value)) { last[j] = undefined; return }
            const x = config.type === "line" ? cx : cx + (j - (series.length-1)/2) * width
            const py = y(value)
            if (config.type === "line") {
              if (last[j]) shape("line", {x1:last[j].x, y1:last[j].y, x2:x, y2:py, stroke:s.color, "stroke-width":3}, null, key)
              last[j] = {x, y:py}
              shape("circle", {cx:x, cy:py, r:5, fill:s.color}, null, key)
            } else shape("rect", {x:x-width*.45,y:Math.min(y(0),py),width:width*.9,height:Math.abs(py-y(0)),fill:s.color},null,key)
            shape("text", { x, y:py + (value < 0 ? 16 : -8), "text-anchor":"middle" }, value, key)
          })
        })
      }
      if (config.trial && config.threshold && Number.isFinite(Number(values[selected[0]])))
        note.textContent = Number(values[selected[0]]) >= Number(config.threshold) ? config.above : config.below
    }
    if (!config.trial) return draw(base)
    const inputAddress = address(book.input)
    const tools = figure.querySelector(".chart-tools")
    const slider = element(tools, "input")
    slider.type = "range"
    slider.min = book.minimum
    slider.max = book.maximum
    slider.value = book.initial
    slider.setAttribute("aria-label", "试算 " + inputAddress)
    const number = element(tools, "span", "", book.input)
    const restore = element(tools, "button", "恢复实报")
    restore.type = "button"
    restore.style.marginLeft = "1em"
    const update = () => {
      const value = slider.valueAsNumber
      number.textContent = inputAddress + " = " + value
      draw({ ...base, [book.input]:value, ...book.trial({[book.input]:value}) })
    }
    slider.addEventListener("input", update)
    restore.onclick = () => {
      slider.value = book.original
      number.textContent = inputAddress + " = " + book.original
      draw({ ...base, ...book.restore() })
    }
    update()
  } catch (error) {
    note.textContent = "请核对图表来源。" + error.message
  }
})()
</script></figure>`
}

export function figurePlacement(project: ProjectData, pageId: string, stateId: string | undefined, path: string, sheet: string,
  config: DataFigure, trial?: Trial) {
  const page = project.deck.pages.find(p => p.id === pageId)
  if (!page) throw new Error('目标页已改变。')
  const cells = [...new Set([...config.grid.flat(), ...(trial ? [trial.input, ...trial.outputs] : [])])]
  // A book already exposing another sheet can precede other books with
  // the same sheet name. Resolve the new chart in the reader's actual order.
  const series = trial ?? project.bindings.trials?.find(row => row.path === path && row.sheet === sheet && !row.pages)
  const selection = { path, sheet, cells, sheetAlias: series?.sheetAlias }
  const bindings = { ...project.bindings, publicCells: [...project.bindings.publicCells ?? [], selection] }
  const { name, occurrence, publicCells } = publicReadings({ bindings }).find(row => row.path === path && row.sheet === sheet)!
  // The selection uses physical addresses. Earlier pages keep their original
  // script keys when the corresponding records move during a sort.
  const published = new Map<string, string>()
  for (const row of publicCells) {
    if (row === selection) continue
    for (const cell of row.cells) published.set(cell, row.aliases?.[cell] ?? cell)
  }
  for (const [cell, key] of Object.entries(series?.aliases ?? {})) published.set(cell, key)
  const occupied = new Map([...published].map(([cell, key]) => [key, cell]))
  const aliases: Record<string, string> = {}
  for (const cell of cells) {
    let key = published.get(cell)
    if (!key) {
      // A newly selected B2 may already name the record now at B3. Follow
      // that chain to its unused key without changing any existing reader.
      key = cell
      while (occupied.has(key)) key = occupied.get(key)!
    }
    if (key !== cell) aliases[cell] = key
  }
  const names = (keys: string[]) => {
    const moved = keys.filter(key => aliases[key])
    return { ...(name !== sheet && { sheetAlias: name }),
      ...(moved.length > 0 && { aliases: Object.fromEntries(moved.map(key => [key, aliases[key]])) }) }
  }
  const grid = config.grid.map(row => row.map(cell => aliases[cell] ?? cell))
  const html = '<!doctype html><meta charset="utf-8"><style>body{margin:0}</style>' + dataFigure({ ...config, grid, sheet:name, occurrence })
  const { block } = prepareArtwork(project, page, { html, height: config.trial ? 365 : 315 })
  block.path = 'figures/' + block.id + '.html'
  block.name = config.trial ? '试算' : config.type === 'value' ? '读数' : '图表'
  const sources: GlxSourceChange[] = [{ path: block.path, after: html,
    trial: trial && { ...trial, ...names([trial.input, ...trial.outputs]) } }]
  const operations = [
    { op: 'workbook.publish' as const, path, sheet, cells, pages: [block.path], ...names(cells) },
    { op: 'block.place' as const, block },
  ]
  const state = project.canvas.states.find(s => s.pageId === pageId && (stateId ? s.id === stateId : s.initial))
  return { sources, ids: [block.id], operations: state?.visibleBlockIds ? [...operations, { op: 'state.update' as const,
    stateId: state.id, patch: { visibleBlockIds: [...state.visibleBlockIds, block.id] } }] : operations }
}
