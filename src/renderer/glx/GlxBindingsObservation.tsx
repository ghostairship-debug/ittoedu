import { useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { publicReadings as readerSheets } from '../../core/delivery/workbook'
import type { GlxOfficeData } from '../../shared/workbench/glxOffice'
import { wordTargetKey } from '../../shared/workbench/workspaceOfficeLinks'
import { parseXlsxSelectionRange, xlsxSelectionContains } from '../../shared/workbench/xlsxSelection'

type Mode = 'links' | 'publicCells' | 'trials'
type Usage = { mode: Mode; index: number; label: string }
const name = (path: string) => path.split('/').at(-1)

export function glxBindingLabel(project: ProjectData, path: string) {
  const sources = new Set(project.bindings.links.flatMap(({ from, to }) => {
    if (to.path !== path || !from.sheet) return []
    return [from.sheet + '!' + from.field + (to.suffix?.trim() ? ' · ' + to.suffix.trim() : '')]
  }))
  if (!sources.size) return
  return [...sources][0] + (sources.size > 1 ? ' 等 ' + sources.size + ' 处' : '')
}

/** Present exactly the addresses used by the reader, including post-insertion aliases. */
export function publicReadings(project: ProjectData, pagePath: string) {
  return readerSheets(project, pagePath).map(({ path, name: sheet, occurrence, publicCells, trial }) => {
    const cells = [...new Set([...publicCells.flatMap(item => item.cells.map(cell => item.aliases?.[cell] ?? cell)),
      ...Object.keys(trial?.frozen?.cells ?? {})])]
    const label = publicCells.every(row => row.frozen) && (!trial || trial.frozen) ? '固定读数' : path
    return { path, label, sheet, occurrence, cells, trial: trial && {
      input: trial.aliases?.[trial.input] ?? trial.input, minimum: trial.minimum, maximum: trial.maximum,
      outputs: trial.outputs.map(cell => trial.aliases?.[cell] ?? cell), initial: trial.initial,
    } }
  })
}

type Props = {
  project: ProjectData; path: string; sheet: string; input: string
  inspect(input: unknown): Promise<GlxOfficeData>
  choose(mode: Mode, index: number): void
}

/** Resolve Word paragraph/title references against their real field locations, never displayed text. */
export function GlxBindingsObservation({ project, path, sheet, input, inspect, choose }: Props) {
  const { links, trials, publicCells } = project.bindings
  const inspectRef = useRef(inspect)
  inspectRef.current = inspect
  const direct = useMemo(() => {
    const uses: Usage[] = []
    const docs = new Map<string, string[]>()
    const areas: ReturnType<typeof parseXlsxSelectionRange>[] = []
    try {
      for (const token of input.split(/[\s,，、]+/).filter(Boolean)) areas.push(parseXlsxSelectionRange(token))
    } catch { return }
    if (!areas.length) return
    const selected = (cell: string) => xlsxSelectionContains(areas, cell)
    links.forEach(({ from, to }, index) => {
      if (from.path !== path || from.sheet !== sheet || !selected(from.field)) return
      const office = /\.(docx|pptx)$/i.test(to.path)
      uses.push({ mode: 'links', index, label: from.field + ' → ' + name(to.path)
        + (office ? ' · 字段 ' + (index + 1) : ' · ' + to.field) })
      if (/\.docx$/i.test(to.path)) docs.set(to.path, [...docs.get(to.path) ?? [], to.field])
    })
    publicCells?.forEach((open, index) => {
      if (!open.frozen && open.path === path && open.sheet === sheet && open.cells.some(selected))
        uses.push({ mode: 'publicCells', index, label: '已开放 · ' + (open.pages ? open.pages.length + ' 个网页' : '全部网页') })
    })
    trials?.forEach((trial, index) => {
      if (trial.path === path && trial.sheet === sheet && !trial.frozen && [trial.input, ...trial.outputs].some(selected))
        uses.push({ mode: 'trials', index, label: '试算 · ' + trial.input + ' → ' + trial.outputs.join('、') })
    })
    return { uses, docs }
  }, [input, path, sheet, links, publicCells, trials])
  const [resolved, setResolved] = useState<{ direct: typeof direct; uses: Usage[]; failed: boolean }>()
  useEffect(() => {
    if (!direct?.docs.size) return
    let active = true
    let failed = false
    void Promise.all([...direct.docs].map(async ([doc, ids]) => {
      const downstream = links.filter(link => link.from.path === doc)
      if (!downstream.length) return []
      const fields = new Set(ids.map(id => wordTargetKey({ kind: 'field', id })))
      if (downstream.some(link => link.from.wordTarget && link.from.wordTarget.kind !== 'field')) {
        try {
          const { links: info } = await inspectRef.current({ path: downstream[0].to.path, links: { path: doc } })
          if (info && 'word' in info) {
            const paragraphs = new Set(info.word.filter(w => fields.has(wordTargetKey(w.target))).map(w => w.paragraph))
            for (const w of info.word) if (paragraphs.has(w.paragraph)) fields.add(wordTargetKey(w.target))
          } else failed = true
        } catch { failed = true }
      }
      return downstream.flatMap(link => fields.has(wordTargetKey(link.from.wordTarget ?? { kind: 'field', id: link.from.field }))
        ? [{ mode: 'links' as const, index: links.indexOf(link), label: '经 ' + name(doc) + ' → ' + name(link.to.path) }] : [])
    })).then(rows => { if (active) setResolved({ direct, uses: rows.flat(), failed }) })
    return () => { active = false }
  }, [direct, links])
  if (!direct) return null
  const more = resolved?.direct === direct ? resolved : undefined
  const uses = [...direct.uses, ...more?.uses ?? []]
  return <div className="glx-bind-uses" aria-label="已有使用处">
    <small>使用处 · {uses.length}</small>
    {uses.map(({ mode, index, label }) => <button key={mode + index} type="button"
      onClick={() => choose(mode, index)} title="查看并修改这处联动">{label}</button>)}
    {more?.failed && <small>未能核对全部 Word 段落。</small>}
    {direct.uses.some(item => item.mode !== 'links') && <small>公开范围只说明允许读取，脚本中的实际使用请查看源码。</small>}
  </div>
}
