import { DismissibleError } from '../ui/DismissibleError'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, Calculator, Link2, Plus, Sheet, Trash2, X } from 'lucide-react'
import { nanoid } from 'nanoid'
import { updatedBindingSource, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { publicReadings, trialReadings } from '../../core/delivery/workbook'
import { linkedTextTarget, recordReadings } from '../../core/v2/guolingLinkageTargets'
import type { GlxOfficeData } from '../../shared/workbench/glxOffice'
import { displayCell, readCell } from '../../shared/workbench/officeCellValue'
import { cellName, position } from '../../shared/workbench/xlsxCoordinates'
import { parseXlsxSelectionRange } from '../../shared/workbench/xlsxSelection'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import { wordTargetKey } from '../../shared/workbench/workspaceOfficeLinks'
import { FormulaSources, GlxBindingsObservation } from './GlxBindingsObservation'
import { htmlReadingFields, stageReading, type GlxTargetField } from './GlxBindingsHtml'
import { allChartSettings } from './glxDataFigureSettings'
import { officePreviewPage, pptxReadingField, type OfficePoint } from './glxOfficeReading'
import { useGlxAiFocus } from './useGlxAiFocus'
import './GlxBindingsDialog.css'

type Bindings = ProjectData['bindings']
type Link = Bindings['links'][number]
type Trial = NonNullable<Bindings['trials']>[number]
type PublicCells = NonNullable<Bindings['publicCells']>[number]
type Mode = 'links' | 'publicCells' | 'trials'
export interface GlxBindingSeed {
  sourcePath?: string
  sheet?: string
  range?: string
  mode?: Mode
  index?: number
  targetPath?: string
  targetField?: string
  pageId?: string
  blockId?: string
  officePoint?: OfficePoint
  staged?: { before: string; after: string }
}

/** A canvas point belongs to this selection in this scene. Selecting the same
 * placement from the layers panel deliberately drops the more specific hit. */
export function useOfficeReadingPoint(selected: string[], pageId?: string, stateId?: string, cameraId?: string, revision?: number) {
  const scene = useMemo(() => ({}), [pageId, stateId, cameraId, revision])
  const last = useRef<{ ids: string[]; point: OfficePoint; scene: object } | undefined>(undefined)
  return {
    record(ids: string[], point?: OfficePoint) {
      last.current = point?.blockId && ids.length === 1 ? { ids, point, scene } : undefined
    },
    seed(project: ProjectData, blockId: string | undefined, holder?: HTMLElement | null): GlxBindingSeed | undefined {
      const block = blockId && project.canvas.blocks.find(b => b.id === blockId)
      if (!block || !office(block.path) || !project.bindings.links.some(link => link.to.path === block.path)) return
      const detail = last.current
      const seed = { pageId, blockId, targetPath: block.path }
      if (detail?.ids !== selected || detail.scene !== scene || detail.point.blockId !== blockId || !/\.pptx$/i.test(block.path)) return seed
      const view = block.officeView
      const shown = holder?.querySelector<HTMLIFrameElement>('iframe.glx-frame[data-office-page]')?.dataset.officePage
      return { ...seed, officePoint: { ...detail.point, page: officePreviewPage(shown),
        ...(view?.format === 'pptx' && { part: view.slidePart, singlePage: true }) } }
    },
  }
}
interface Props {
  project: ProjectData
  seed?: GlxBindingSeed
  onLocate?(path: string, point?: { x: number; y: number; sheet?: string; cell?: string }): void
  onClose(): void
  onEdit(operations: ProjectEditInput['operations']): Promise<void>
  onBindings(bindings: Bindings, change?: { path: string; before: string; after: string }): Promise<void>
  inspect(input: unknown): Promise<GlxOfficeData>
  edit(input: unknown, expectedRevision: number): Promise<GlxOfficeData>
}
const tabs = [
  { key: 'links', title: '字段联动', icon: Link2, add: '新建联动' },
  { key: 'publicCells', title: '公开单元格', icon: Sheet, add: '开放区域' },
  { key: 'trials', title: '离线试算', icon: Calculator, add: '添加试算' },
] as const
const name = (path: string) => path.split('/').at(-1)
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)
const office = (path: string) => /\.(docx|pptx)$/i.test(path)
const book = (path: string) => /\.xlsx$/i.test(path)
const normalize = (value: string) => value.trim().toUpperCase().replaceAll('$', '')

// The dialog edits a cell address. Keep the full source (including the row key)
// for both save paths unless the author actually selects a different cell.
export function cellBindingEdit(link: Link | undefined, { path, sheet, field }: Pick<Link['from'], 'path' | 'sheet' | 'field'>, to: Link['to']) {
  const from = updatedBindingSource(link?.from, { path, sheet, field: normalize(field) })
  const binding: Link = { id: link?.id ?? nanoid(), from, to }
  const operation = link ? { op: 'binding.update' as const, bindingId: link.id, patch: { from, to } }
    : { op: 'binding.link' as const, binding }
  return { binding, operation }
}

function describe(item: Link | PublicCells | Trial) {
  if ('from' in item) {
    const { from, to } = item
    const address = book(from.path) ? [from.sheet, from.field].filter(Boolean).join(' · ')
      : from.wordTarget?.kind === 'title' ? '主标题' : '段落'
    return [name(from.path) + ' · ' + address, name(to.path) + (office(to.path) ? '' : ' · ' + to.field)]
  }
  return [(item.frozen ? '已固定' : name(item.path)) + ' · ' + item.sheet, 'cells' in item
    ? item.cells.slice(0, 4).join('、') + (item.cells.length > 4 ? ' 等 ' + item.cells.length + ' 格' : '')
    : item.input + ' → ' + item.outputs.join('、')]
}

/** Resolve a visible address list without implicitly publishing the full sheet. */
function addresses(sheet: Worksheet, text: string) {
  const selected = new Set<string>()
  for (const token of text.split(/[\s,，、]+/).filter(Boolean)) {
    const { first, last } = parseXlsxSelectionRange(token)
    if ((last.row - first.row + 1) * (last.column - first.column + 1) > 20000)
      throw new Error('单次范围操作最多支持 20,000 个单元格，请缩小选择范围。')
    for (let row = first.row; row <= last.row; row++) {
      for (let column = first.column; column <= last.column; column++) {
        if (sheet.hiddenRows?.includes(row) || sheet.hiddenColumns?.some(c => column >= c.min && column <= c.max))
          throw new Error('所选范围包含隐藏的行或列，请改选可见单元格。')
        selected.add(cellName({ row, column }))
      }
    }
  }
  if (!selected.size) throw new Error('请指定单元格或范围。')
  return [...selected]
}

function fields(path: string, source: ProjectData['files'][string] | undefined): GlxTargetField[] {
  if (typeof source !== 'string') return []
  const text = /\.(?:html?|svg)$/i.test(path) ? htmlReadingFields(source, /\.svg$/i.test(path)) : []
  try {
    return text.concat(recordReadings(path, source).map(({ key, current }) =>
      ({ key, value: String(current), numeric: typeof current === 'number' })))
  } catch { return text }
}

function useProjection(inspect: Props['inspect'], project: ProjectData, path: string, word?: string) {
  const latest = useRef(inspect)
  latest.current = inspect
  const [state, set] = useState<{ project: ProjectData; path: string; word?: string; data?: GlxOfficeData; error?: string }>()
  useEffect(() => {
    if (!path) return
    let current = true
    const input = book(path) ? { path } : { path, links: word ? { path: word } : true }
    void latest.current(input).then(data => {
      if (current) set({ project, path, word, data })
    }, cause => { if (current) set({ project, path, word, error: message(cause) }) })
    return () => { current = false }
  }, [project, path, word])
  return state?.project === project && state.path === path && state.word === word ? state : undefined
}

function readingOrigin(item: Trial | PublicCells, path: string, sheet: string) {
  return item.path === path && item.sheet === sheet ? item.readingOrigin : undefined
}

function aliasInfo(item: Trial | PublicCells | undefined, path: string, sheet: string, cells: string[], retain = false) {
  if (item && (item.frozen || retain)) {
    // Keep every address that the copied program already reads. The new
    // physical sheet and cells can have different names and coordinates.
    const previous = 'cells' in item ? item.cells : [item.input, ...item.outputs]
    if (previous.length !== cells.length) throw new Error('请按原顺序选取相同数量的读数，以便网页继续使用原地址。')
    const mapping = new Map<string, string>()
    for (const [index, cell] of cells.entries()) {
      const key = item.aliases?.[previous[index]] ?? previous[index]
      if (mapping.has(cell) && mapping.get(cell) !== key) throw new Error('请选择能分别对应原地址的单元格。')
      mapping.set(cell, key)
    }
    const sheetAlias = item.sheetAlias ?? item.sheet
    const aliases = Object.fromEntries([...mapping].filter(([cell, key]) => cell !== key))
    return { readingOrigin: readingOrigin(item, path, sheet),
      ...(sheetAlias !== sheet && { sheetAlias }), ...(Object.keys(aliases).length && { aliases }) }
  }
  if (!item || item.path !== path || item.sheet !== sheet) return {}
  const aliases = Object.fromEntries(Object.entries(item.aliases ?? {}).filter(([key]) => cells.includes(key)))
  return { readingOrigin: item.readingOrigin,
    ...(item.sheetAlias && { sheetAlias: item.sheetAlias }), ...(Object.keys(aliases).length && { aliases }) }
}

/** Resume at the recorded physical positions, keeping the keys used by the web pages. */
export function reconnectWorkbook(bindings: Bindings, path: string): Bindings {
  function positionOf(row: PublicCells, cell: string) {
    const current = row.frozenView?.cells[cell]
    return current === null ? null : { sheet: row.frozenView?.sheet ?? row.sheet, cell: current ?? cell }
  }
  function trialPositions(row: Trial) {
    const grants = trialReadings(bindings, row)
    return [row.input, ...row.outputs].map(cell => {
      // Unpublished trial cells track their own positions. Reported ones
      // share the publication that supplied the value at freeze time.
      const key = row.aliases?.[cell] ?? cell
      const at = row.frozen?.placements?.[key]
      if (at !== undefined) return at
      const grant = grants.find(g => g.snapshot === row.frozen?.snapshot && g.cells.includes(cell))
      return grant ? positionOf(grant, cell) : { sheet: row.sheet, cell }
    })
  }
  function reconnect<T extends PublicCells | Trial>(row: T): T {
    if (row.path !== path || !row.frozen) return row
    const next = { ...row }
    const points = 'cells' in row ? row.cells.map(cell => positionOf(row, cell)) : trialPositions(row)
    const sheet = points[0]?.sheet ?? row.sheet
    const cells = points.map(point => {
      if (!point || point.sheet !== sheet) throw new Error('原单元格已删除或分属不同工作表，已保留固定值。请用“连接工作簿”重新选择。')
      return point.cell
    })
    delete next.frozen
    delete next.aliases
    delete next.sheetAlias
    if ('cells' in next) {
      delete next.snapshot
      delete next.frozenReports
      delete next.frozenView
      next.cells = cells
    } else [next.input, ...next.outputs] = cells
    return { ...next, sheet, ...aliasInfo(row, path, sheet, cells), readingOrigin: row.readingOrigin }
  }
  return { ...bindings, publicCells: bindings.publicCells?.map(reconnect), trials: bindings.trials?.map(reconnect) }
}

// Keep the fixed readings and the independent trial in the same reader sheet.
// Otherwise connecting one range would renumber sheet(name, occurrence).
function reconnectSheet(bindings: Bindings, previous: PublicCells | Trial, path: string, sheet: string) {
  function move<T extends PublicCells | Trial>(row: T) {
    if (!row.frozen || row.path !== previous.path || row.sheet !== previous.sheet) return row
    return { ...row, path, sheet, readingOrigin: readingOrigin(row, path, sheet), sheetAlias: row.sheetAlias ?? row.sheet }
  }
  return { ...bindings, publicCells: bindings.publicCells?.map(move), trials: bindings.trials?.map(move) }
}

interface EditorProps extends Props {
  mode: Mode
  index: number
  pending: boolean
  choose(mode: Mode, index: number): void
  run(task: () => Promise<string | void>, reset?: boolean): void
}

function Editor({ mode, project, index, inspect, edit, onEdit, onBindings, seed, onLocate, onClose, choose, pending, run }: EditorProps) {
  const initialProject = useRef(project)
  const changed = initialProject.current !== project
  const { bindings, files } = project
  const link = mode === 'links' ? bindings.links[index] : undefined
  const open = mode === 'publicCells' ? bindings.publicCells?.[index] : undefined
  const trial = mode === 'trials' ? bindings.trials?.[index] : undefined
  const generated = !!open?.figureId || open?.pages?.some(page => {
    const source = project.files[page]
    return typeof source === 'string' && source.includes('class="chart-settings"')
  })
  const [reconnecting, reconnect] = useState(false)
  const fixed = !reconnecting && !!(open?.frozen || trial?.frozen)
  const all = Object.keys(files)
  const canUseWord = mode === 'links' && (link ? /\.pptx$/i.test(link.to.path) : all.some(p => /\.pptx$/i.test(p)))
  const sources = all.filter(path => book(path) || canUseWord && /\.docx$/i.test(path))
  const [path, setPath] = useState(link?.from.path ?? open?.path ?? trial?.path ?? seed?.sourcePath ?? sources.find(book) ?? sources[0] ?? '')
  const word = /\.docx$/i.test(path)
  const targets = all.filter(p => word ? /\.pptx$/i.test(p) : /\.(?:docx|pptx|html?|svg|json|[cm]?js)$/i.test(p))
  const [destination, setDestination] = useState(link?.to.path ?? seed?.targetPath ?? targets.find(office) ?? targets[0] ?? '')
  const to = mode === 'links' ? targets.includes(destination) ? destination : link || seed?.targetPath ? '' : targets[0] ?? '' : ''
  const [tab, setTab] = useState(link?.from.sheet ?? open?.sheet ?? trial?.sheet ?? seed?.sheet ?? '')
  const [input, setInput] = useState(link?.from.field ?? open?.cells.join(', ') ?? trial?.input ?? seed?.range ?? '')
  const [outputs, setOutputs] = useState(trial?.outputs.join(', ') ?? '')
  const [min, setMin] = useState(String(trial?.minimum ?? 1)), [max, setMax] = useState(String(trial?.maximum ?? 10))
  const [initial, setInitial] = useState(String(trial?.initial ?? ''))
  const [sample, setSample] = useState(String(trial?.initial ?? trial?.minimum ?? 1))
  const [pages, setPages] = useState(open?.pages ?? trial?.pages)
  const [prefix, setPrefix] = useState(link?.to.prefix ?? ''), [suffix, setSuffix] = useState(link?.to.suffix ?? '')
  const [wordKey, setWordKey] = useState(link && !book(link.from.path)
    ? wordTargetKey(link.from.wordTarget ?? { kind: 'field', id: link.from.field }) : '')
  const [fieldId, setField] = useState(link?.to.field ?? seed?.targetField ?? '')
  const [paragraphId, setParagraph] = useState('')
  const [selection, setSelection] = useState<{ start: number; text: string }>()
  const [table, setTable] = useState(0), [row, setRow] = useState(1), [column, setColumn] = useState(1)
  const [preview, setPreview] = useState<{ key: string; data: GlxOfficeData }>()
  const sourcePath = !fixed && book(path) && sources.includes(path) ? path : ''
  const source = useProjection(inspect, project, sourcePath)
  const dest = useProjection(inspect, project, office(to) ? to : '', word ? path : '')
  const inspection = source?.data?.inspection
  const sheets = inspection?.format === 'xlsx' ? inspection.sheets.filter(s => !s.state) : []
  const sheet = tab ? sheets.find(s => s.name === tab) : sheets[0]
  const links = dest?.data?.links
  const words = links && 'word' in links ? links.word : []
  const chosen = wordKey ? words.find(item => wordTargetKey(item.target) === wordKey) : words[0]
  const paragraphs = links?.paragraphs.filter(p => p.text.trim()) ?? []
  const p = paragraphs.find(p => p.id === paragraphId) ?? paragraphs[0]
  const selected = selection ?? { start: 0, text: p?.text ?? '' }
  const range = mode === 'links' && !word && !link && office(to) && input.includes(':')
  const tableInfo = links?.tables[table]
  const tableTarget = tableInfo && { ...tableInfo.target, row: row - 1, column: column - 1 }
  const staged = seed?.targetPath === to && seed.targetField === fieldId ? seed.staged : undefined
  const targetSource = staged ? staged.before === files[to] ? staged.after : undefined : files[to]
  const candidates = useMemo(() => fields(to, targetSource), [to, targetSource])
  const field = fieldId ? candidates.find(f => f.key === fieldId) : candidates[0]
  const address = normalize(input)
  const cells = useMemo(() => sheet?.cells.flatMap(entry => {
    const value = displayCell(sheet, entry)
    return value ? [{ cell: entry.cell, value }] : []
  }) ?? [], [sheet])
  const cell = cells.find(c => c.cell === address)
  const key = JSON.stringify([source?.data?.revision, dest?.data?.revision, path, sheet?.name, input, to,
    table, row, column, outputs, min, max, initial, sample])
  const tested = preview?.key === key ? preview.data : undefined
  useEffect(() => { setPreview(undefined) }, [key])
  const area = tested?.links && 'range' in tested.links ? tested.links.range : undefined
  const currentField = link && links?.fields.find(f => f.id === link.to.field)
  const oldValue = office(to) ? link ? currentField?.value : selected.text : field?.value
  const decorate = !!field && !field.numeric && !office(to)
  const newValue = word ? chosen?.value : cell && (decorate ? prefix + cell.value + suffix : cell.value)
  const focusSheet = sheet?.name ?? tab
  const addReference = useGlxAiFocus(!fixed && path && (word ? chosen : address) ? {
    kind: 'binding', sourcePath: path, sheet: focusSheet || undefined, range: address || undefined,
    targetPath: to || undefined, targetField: field?.element ? undefined : field?.key ?? link?.to.field,
    pageId: seed?.pageId, blockId: seed?.blockId,
  } : undefined)

  async function writeOffice(action: object) {
    const data = dest?.data
    if (!data || data.binding.path !== to) throw new Error('请先读取目标原件。')
    const result = await edit({ path: to, expectedVersion: data.binding.fileVersion,
      content: { format: links?.format, field: action } }, data.revision)
    return result.notices?.length ? '已应用。' + result.notices.join('、') : undefined
  }
  function calculate(): Trial {
    if (!sheet) throw new Error('请选择工作表。')
    const original = sheet.cells.find(c => c.cell === address)
    if (!cell || !original || original.formula !== undefined || typeof original.value !== 'number')
      throw new Error((address ? sheet.name + '!' + address + ' · ' : '') + '请选择一个可见的数字输入格，公式格只能作为结果。')
    if (!min.trim() || !max.trim() || !Number.isSafeInteger(+min) || !Number.isSafeInteger(+max) || +min > +max)
      throw new Error('请输入有效的整数上下限。')
    if (initial.trim() && (!Number.isSafeInteger(+initial) || +initial < +min || +initial > +max))
      throw new Error('开场值须为区间内的整数。')
    if (bindings.trials?.some(t => t.path === path && t.sheet === sheet.name && t.id !== trial?.id))
      throw new Error('此工作表已有试算，请直接修改原配置。')
    const read = addresses(sheet, outputs)
    return { id: trial?.id ?? nanoid(), path, sheet: sheet.name, input: address, outputs: read,
      minimum: +min, maximum: +max, ...(initial.trim() && { initial: +initial }), ...(pages && { pages }),
      ...(trial?.transferOrder !== undefined && { transferOrder: trial.transferOrder }),
      ...aliasInfo(trial, path, sheet.name, [address, ...read]) }
  }
  async function test() {
    if (!sheet) throw new Error('请选择工作表。')
    if (range) {
      if (!tableTarget) throw new Error('请选择目标表格。')
      const data = await inspect({ path: to, links: { path, sheet: sheet.name, range: address, mode: 'live', target: tableTarget } })
      if (data.revision !== dest?.data?.revision) throw new Error('工程已改变，请重新选择区域。')
      setPreview({ key, data })
    } else {
      const config = calculate()
      if (!sample.trim() || !Number.isSafeInteger(+sample) || +sample < +min || +sample > +max)
        throw new Error('试算值须为区间内的整数。')
      const data = await inspect({ path, trial: { sheet: sheet.name, inputs: { [address]: +sample }, read: config.outputs } })
      if (data.revision !== source?.data?.revision) throw new Error('工程已改变，请重新选择输入格。')
      if (!data.trial?.read.length) throw new Error(data.trial?.diagnostics[0]?.message ?? '试算未完成，请核对输入与结果格。')
      setPreview({ key, data })
    }
  }
  const workbookRows = [...bindings.publicCells ?? [], ...bindings.trials ?? []].filter(row => row.path === path)
  const detached = workbookRows.length > 0 && workbookRows.every(row => row.frozen)
  async function toggleWorkbook() {
    if (detached) {
      await onBindings(reconnectWorkbook(bindings, path))
      return '已恢复这本工作簿的网页读数和试算。'
    }
    const data = await inspect({ path, freezeWorkbook: true })
    if (!data.frozenWorkbook || source?.data && data.revision !== source.data.revision) throw new Error('工作簿已有变化，请重新选择。')
    await onBindings({ ...bindings, ...data.frozenWorkbook })
    return '已固定这本工作簿的全部网页读数和试算。其他工作簿和正文联动保留原设置。'
  }
  async function setFrozen() {
    if (!trial) return
    const next = { ...trial }
    if (trial.frozen) delete next.frozen
    else {
      const data = await inspect({ path: trial.path, freezeTrial: trial.id })
      if (data.revision !== source?.data?.revision || !data.frozenTrial) throw new Error('无法读取已保存的试算，请重新选择。')
      next.frozen = data.frozenTrial
    }
    const trials = [...bindings.trials!]
    trials[index] = next
    await onBindings({ ...bindings, trials })
    return next.frozen ? '已断开试算与原表的同步，保留已保存的读数和结果序列。' : '已恢复跟随原表。'
  }
  async function save() {
    if (mode === 'publicCells') {
      const publicCells = [...bindings.publicCells ?? []]
      if (fixed && open) {
        publicCells[index] = { ...open, pages }
        return onBindings({ ...bindings, publicCells })
      }
      if (!sheet) throw new Error('请选择工作表。')
      const cells = addresses(sheet, input)
      publicCells[open ? index : publicCells.length] = { path, sheet: sheet.name, cells, ...(pages && { pages }),
        ...(open?.figureId && { figureId: open.figureId }),
        ...(open?.transferOrder !== undefined && { transferOrder: open.transferOrder }),
        ...aliasInfo(open, path, sheet.name, cells, generated) }
      const next = { ...bindings, publicCells }
      if (open && generated && (open.path !== path || open.sheet !== sheet.name || open.cells.some((c, i) => cells[i] !== c))) {
        const moved = new Map(open.cells.map((key, i) => [key, cells[i]]))
        const values = new Map(sheet.cells.map(c => [c.cell, c]))
        const trials = bindings.trials?.map(row => {
          if (row.path !== open.path || row.sheet !== open.sheet) return row
          // Granting all pages access to a chart's cells does not make every
          // trial on this worksheet part of that chart.
          const linked = (row.pages ?? open.pages ?? web).filter(page => {
            if (open.pages && !open.pages.includes(page)) return false
            const html = files[page]
            if (typeof html !== 'string') return false
            const matches = allChartSettings(html).some(({ value }) => value.trial &&
              (open.figureId ? value.figureId === open.figureId : !value.figureId && value.sheet === (open.sheetAlias ?? open.sheet)))
            // Copies can share a program. Move only the trial that reads this publication.
            return matches && (!open.figureId || publicReadings(project, page).some(view => view.publicCells.includes(open)))
          })
          if (!linked.length) return row
          if (!row.pages || linked.length !== row.pages.length)
            throw new Error('此试算还用于其他网页。先在离线试算中调整适用范围，已保留原图表。')
          // Outputs not shown by this chart stay in place on the same sheet.
          // Moving to a different sheet still needs every address mapped.
          const sameSheet = row.path === path && row.sheet === sheet.name
          const input = moved.get(row.input), outputs = row.outputs.map(key => moved.get(key) ?? (sameSheet ? key : undefined))
          const cell = input && values.get(input)
          if (!input || !cell || typeof cell.value !== 'number' || cell.formula || outputs.some(key => !key))
            throw new Error('新范围无法对应原试算的输入和结果，已保留原图表。')
          return { ...row, path, sheet: sheet.name, input, outputs: outputs as string[], frozen: undefined,
            aliases: undefined, sheetAlias: undefined, ...aliasInfo(row, path, sheet.name, [input, ...outputs as string[]], true) }
        })
        return onBindings({ ...next, trials })
      }
      return onBindings(open?.frozen ? reconnectSheet(next, open, path, sheet.name) : next)
    }
    if (mode === 'trials') {
      const trials = [...bindings.trials ?? []]
      trials[trial ? index : trials.length] = fixed && trial ? { ...trial, pages } : calculate()
      const next = { ...bindings, trials }
      return onBindings(reconnecting && trial && sheet ? reconnectSheet(next, trial, path, sheet.name) : next)
    }
    if (!to) throw new Error('请先添加接收读数的 Word、PPT、网页、SVG 或 JSON 原件。')
    if (range) {
      if (!area) throw new Error('请先预览关联区域。')
      return writeOffice({ action: 'bindRange', source: area.source, target: area.target, version: area.version })
    }
    if (word ? !chosen : !sheet || !position(address)) throw new Error('请选择来源文字或单元格。')
    if (office(to)) {
      const origin = word ? { kind: 'docx', path, target: chosen!.target, mode: 'live' }
        : { path, sheet: sheet!.name, cell: address, mode: 'live' }
      const sourceVersion = word && links && 'sourceVersion' in links ? links.sourceVersion : source?.data?.binding.fileVersion
      if (!link && (!p || !selected.text)) throw new Error('请选择目标段落中的文字。')
      return writeOffice({ ...(link ? { action: 'relink', id: link.to.field }
        : { action: 'bind', paragraphId: p.id, ...selected }), source: origin, sourceVersion })
    }
    const before = files[to]
    if (!field || !sheet || typeof before !== 'string' || typeof targetSource !== 'string') throw new Error('请先选择有文字或数字的目标字段。')
    const prepared = field.element ? stageReading(to, targetSource, field.element) : undefined
    const key = prepared?.targetField ?? field.key
    const html = prepared?.staged?.after ?? targetSource
    if (bindings.links.some(b => b.id !== link?.id && b.to.path === to && b.to.field === key))
      throw new Error('此字段已有关联，请从列表中修改。')
    const target = linkedTextTarget(to, key, html, files)
    const value = typeof target.current === 'number' ? sheet.cells.find(c => c.cell === address)?.value
      : readCell([sheet], { sheet: sheet.name, cell: address })
    if (!cell || typeof value !== 'string' && typeof value !== 'number' || typeof target.current === 'number' && typeof value !== 'number')
      throw new Error('请选择可见且类型匹配的单元格。')
    const reading = decorate ? prefix + value + suffix : value
    const { binding, operation } = cellBindingEdit(link, { path, field: address, sheet: sheet.name }, { path: to, field: key,
      ...(decorate && prefix && { prefix }), ...(decorate && suffix && { suffix }) })
    if (!prepared && !staged && reading === target.current) return onEdit([operation])
    const next = [...bindings.links]
    next[link ? index : next.length] = binding
    const after = html.slice(0, target.start) + target.encode(reading) + html.slice(target.end)
    return onBindings({ ...bindings, links: next }, { path: to, before, after })
  }
  async function remove() {
    if (link) return office(link.to.path) ? writeOffice({ action: 'unlink', id: link.to.field })
      : onEdit([{ op: 'binding.unlink', bindingId: link.id }])
    return onBindings({ ...bindings, [mode]: bindings[mode]?.filter((_, i) => i !== index) })
  }

  const error = source?.error ?? dest?.error
  const loading = !!sourcePath && !source || office(to) && !dest
  const locateCell = open && seed?.mode === 'publicCells' && seed?.index === index && seed.range &&
    path === seed.sourcePath && tab === seed.sheet && input === open.cells.join(', ') ? seed.range : address.split(/[:,，、\s]/)[0]
  const canLocate = !!onLocate && !!sheet && !!position(locateCell)
  const web = all.filter(p => /\.html?$/i.test(p))
  const savedTrial = trial && (trial.frozen || (trial.path === path && trial.sheet === sheet?.name && trial.input === address
    && outputs === trial.outputs.join(', ') && initial === String(trial.initial ?? '')
    && min === String(trial.minimum) && max === String(trial.maximum))) && pages === trial.pages
  const apply = reconnecting ? '确认连接' : index >= 0 ? '保存修改' : mode === 'links' ? '建立联动' : mode === 'trials' ? '保存试算' : '开放所选格'
  if (changed && !pending) return <form><p role="alert">工程已更新，请在左侧重新选择要编辑的联动。</p></form>
  return <form onSubmit={event => { event.preventDefault(); if (!changed) run(save, true) }}>
    <fieldset disabled={pending}>
      {fixed && open?.frozen && <div className="glx-bind-preview" aria-label="固定读数">
        <strong>已固定 · {open.sheetAlias ?? open.sheet}</strong>
        <p>网页读取复制时保存的值。移除后将停止提供这组读数。</p>
        {open.cells.map(cell => <span key={cell}>{open.aliases?.[cell] ?? cell} = {Object.hasOwn(open.frozen!, cell)
          ? String(open.frozen![cell] ?? '空') : '尚未保存'}</span>)}
      </div>}
      {fixed && trial?.frozen && <div className="glx-bind-preview">
        <strong>已固定 · {trial.sheet}!{trial.input}</strong>
        <p>试算值 {trial.minimum} 至 {trial.maximum}，结果为 {trial.outputs.join('、')}。保留了当时的试算序列和已开放的实报读数，单独公开的格仍跟随原表。</p>
        <p>重新连接前请核对原表坐标。</p>
      </div>}
      {fixed && (sources.length
        ? <button type="button" className="secondary-button" onClick={() => {
          const origin = open ?? trial!
          setPath(sources.includes(origin.path) ? origin.path : sources[0])
          setTab(sources.includes(origin.path) ? origin.sheet : '')
          setInput(open?.cells.join(', ') ?? trial!.input)
          setOutputs(trial?.outputs.join(', ') ?? '')
          reconnect(true)
        }}>连接工作簿</button>
        : <small>可以继续使用固定值。要重新连接，请先向当前稿加入 Excel 工作簿。</small>)}
      {reconnecting && <p>按原顺序选择表格读数，网页中的地址保持不变。确认前仍使用固定值。
        <button type="button" className="secondary-button" onClick={() => reconnect(false)}>取消连接</button></p>}
      {!fixed && (!sources.length ? <p>请先向工程添加 Excel 工作簿，或添加可互相联动的 Word 与 PPT 原件。</p> : <>
        <div className="glx-bind-row">
          <label>来源原件<select aria-label="来源原件" value={path} onChange={e => {
            setPath(e.target.value); setTab(''); setInput(''); setWordKey(''); setSelection(undefined); setParagraph('')
          }}>{!sources.includes(path) && <option value={path}>{path} · 来源失联</option>}
            {sources.map(s => <option key={s}>{s}</option>)}</select></label>
          {!word && <label>工作表<select aria-label="工作表" value={sheet?.name ?? ''} onChange={e => { setTab(e.target.value); setInput('') }}>
            {!sheet && <option value="">请选择可见工作表</option>}
            {sheets.map(s => <option key={s.name}>{s.name}</option>)}</select></label>}
        </div>
        {!word && <>
          <div className="glx-bind-row">
          <label>{mode === 'trials' ? '数字输入格' : mode === 'publicCells' ? '公开范围' : '来源单元格或区域'}
            <input value={input} placeholder={mode === 'trials' ? 'A1' : mode === 'publicCells' ? 'A1:C1, D4' : 'A1 或 A1:C3'}
              onChange={e => setInput(e.target.value)} />
          </label>
          {onLocate && <button type="button" className="secondary-button" disabled={!canLocate}
            title={sheet ? sheet.name + '!' + locateCell : undefined}
            onClick={() => onLocate(path, { x: 0, y: 0, sheet: sheet!.name, cell: locateCell })}>定位原格</button>}
          {address && <button type="button" className="secondary-button" disabled={!sheet} onClick={() => run(async () => {
            await addReference(); onClose()
          })}>引用到助手</button>}
          </div>
          {sheet && address && <div className="glx-bind-origin">
            <strong>{sheet.name}!{address}</strong>
            {cell && <span>{cell.value}</span>}
            <FormulaSources sheet={sheet} sheets={sheets} address={address}
              locate={onLocate && ((name, cell) => onLocate(path, { x: 0, y: 0, sheet: name, cell }))} />
            {link && link.from.field !== address && <small>原来源 {link.from.sheet}!{link.from.field} · 只换当前字段</small>}
            {mode === 'links' && !range && address.includes(':') ? <small>单个字段只能取一格。整片关联请新建联动并选择 Word 或 PPT 中的表格。</small>
              : link && !cell && !loading && <small>当前来源没有可用读数，保留原值。可重新选格。</small>}
          </div>}
          {cells.length > 0 && <div className="glx-bind-values" aria-label="可选单元格">
            {cells.slice(0, 24).map(c => <button key={c.cell} type="button" title={c.value} aria-pressed={address === c.cell}
              onClick={e => setInput(e.shiftKey && position(address) && mode !== 'trials' ? address + ':' + c.cell : c.cell)}>
              <b>{c.cell}</b>{c.value}</button>)}
          </div>}
          {cells.length > 24 && <small>显示前 24 个读数，可直接输入其他地址。</small>}
          {sheet && address && <GlxBindingsObservation project={project} path={path} sheet={sheet.name} input={address}
            inspect={inspect} choose={choose} />}
        </>}
        {mode === 'links' && <>
          <label>目标原件<select aria-label="目标原件" value={to} disabled={!!link} onChange={e => {
            setDestination(e.target.value); setParagraph(''); setField(''); setSelection(undefined); setTable(0)
            setPrefix(''); setSuffix('')
          }}>{targets.map(s => <option key={s}>{s}</option>)}</select></label>
          {word && <label>来源文字<select aria-label="来源文字" value={chosen && wordTargetKey(chosen.target)} onChange={e => setWordKey(e.target.value)}>
            {words.map(item => <option key={wordTargetKey(item.target)} value={wordTargetKey(item.target)}>{item.label} · {item.value}</option>)}
          </select>{!loading && !chosen && <small>未找到可定位的段落，请先在 Word 中设置主标题或关联 Excel 字段。</small>}</label>}
          {range ? <>
            <label>目标表格<select aria-label="目标表格" value={table} onChange={e => setTable(+e.target.value)}>
              {links?.tables.map((t, i) => <option key={i} value={i}>{t.slide === undefined ? '' : '第 ' + (t.slide + 1) + ' 页 · '}
                表 {i + 1} · {t.rows} 行 × {t.columns} 列</option>)}
            </select></label>
            {!tableInfo && !loading ? <p>该原件没有可用表格，单个读数可直接关联到段落。</p> : <div className="glx-bind-row">
              <label>起始行<input type="number" min={1} max={tableInfo?.rows} value={row} onChange={e => setRow(+e.target.value)} /></label>
              <label>起始列<input type="number" min={1} max={tableInfo?.columns} value={column} onChange={e => setColumn(+e.target.value)} /></label>
              <button type="button" className="secondary-button" disabled={loading || !tableInfo || !sheet} onClick={() => run(test)}>预览区域</button>
            </div>}
            {area?.cells && <div className="glx-bind-preview">{area.cells.map(item => <p key={item.cell}>
              <b>{item.cell}</b> {item.reason || item.before + ' → ' + item.value}</p>)}</div>}
          </> : office(to) ? link ? <div className="glx-bind-preview">
            <span>当前字段　{currentField?.value || '未找到原字段'}</span>
            <button type="button" disabled={loading || !currentField} className="secondary-button"
              onClick={() => run(() => writeOffice({ action: 'refresh', id: link.to.field }), true)}>从已存来源刷新</button>
            {currentField?.conflict && <small>字段有手改，请核对原文和来源后再刷新。</small>}
          </div>
            : <>
              <label>目标段落<select aria-label="目标段落" value={p?.id ?? ''} onChange={e => { setParagraph(e.target.value); setSelection(undefined) }}>
                {paragraphs.map(item => <option key={item.id} value={item.id}>{item.slide === undefined
                  ? '第 ' + (item.paragraph + 1) + ' 段' : '第 ' + (item.slide + 1) + ' 页'} · {item.text}</option>)}
              </select></label>
              {p && <label>在原文中选取要替换的部分，默认整段
                <textarea readOnly rows={2} value={p.text} onSelect={e => {
                  const { selectionStart: start, selectionEnd: end } = e.currentTarget
                  if (end > start) setSelection({ start, text: p.text.slice(start, end) })
                }} /></label>}
            </> : <label>目标字段<select aria-label="目标字段" value={field?.key ?? ''} disabled={!!link} onChange={e => {
              setField(e.target.value); setPrefix(''); setSuffix('')
            }}>
              {!field && <option value="">请重新选择可定位的字段</option>}
              {candidates.map((f, i) => <option key={f.key} value={f.key}>{f.element ? '文字 ' + (i + 1) : f.key} · {f.value}</option>)}
            </select>{!field && <small>选择网页或 SVG 中的独立文字，或可定位的数据记录字段。</small>}</label>}
          {decorate && !link && field && <label>在原文中选取要联动的部分
            <textarea readOnly rows={2} value={field.value} onSelect={e => {
              const { selectionStart: start, selectionEnd: end, value } = e.currentTarget
              if (end > start) { setPrefix(value.slice(0, start)); setSuffix(value.slice(end)) }
            }} /></label>}
          {decorate && <div className="glx-bind-row">
            <label>前缀<input placeholder="例如 本场 " value={prefix} onChange={e => setPrefix(e.target.value)} /></label>
            <label>后缀或单位<input placeholder="例如 人" value={suffix} onChange={e => setSuffix(e.target.value)} /></label>
          </div>}
          {onLocate && to && <button type="button" className="secondary-button glx-bind-destination"
            onClick={() => onLocate(to)}>查看目标原件</button>}
        </>}
        {mode === 'publicCells' && <p>{generated
          ? '图表跟随原格。更换来源时按原顺序选择相同数量的单元格，试算同步换到对应的新格。'
          : '读者页只获得你指定的单元格结果。用逗号分隔多个区域，按住 Shift 点选第二格可选连续范围。'}</p>}
        {mode === 'trials' && <>
          <label>结果单元格<input value={outputs} placeholder="B1:C1, D3" onChange={e => setOutputs(e.target.value)} /></label>
          <div className="glx-bind-row">
            <label>最小整数<input type="number" value={min} onChange={e => setMin(e.target.value)} /></label>
            <label>最大整数<input type="number" value={max} onChange={e => setMax(e.target.value)} /></label>
          </div>
          <label>开场值<input type="number" value={initial} placeholder="可选，默认采用范围内的公开实报，否则取最小值" onChange={e => setInitial(e.target.value)} /></label>
          <p>每张表可设一个整数参数，导出会公开区间内的结果序列。试算不改原表。需要在网页中恢复实报时，请另外公开输入格与所需实际读数。</p>
          {min && max && +max >= +min && <small>离线交付时将预计算 {(+max - +min + 1).toLocaleString()} 个整数结果。</small>}
          <div className="glx-bind-row">
            <label>试算值<input type="number" value={sample} onChange={e => setSample(e.target.value)} /></label>
            <button type="button" className="secondary-button" disabled={loading || !sheet} onClick={() => run(test)}>试算一次</button>
            <button type="button" className="secondary-button" onClick={() => { setSample(''); setPreview(undefined) }}>恢复实报</button>
          </div>
          {tested?.trial && <div className="glx-bind-preview">{tested.trial.read.map(c =>
            <p key={c.cell}><b>{c.cell}</b> {String(c.before ?? '空')} → {String(c.after ?? '未计算')}</p>)}</div>}
          {!sample && cell && <p>实报 · {address} = {cell.value}</p>}
        </>}
        {loading && <p>正在读取原件…</p>}
        <DismissibleError message={error} />
      </>)}
      {trial && !reconnecting && sources.includes(trial.path) && <div className="glx-bind-row">
        <button className="secondary-button" type="button" disabled={!savedTrial || loading || !sources.includes(trial.path)}
          onClick={() => run(setFrozen, true)}>{trial.frozen ? '重新跟随原表' : '断开并保留试算序列'}</button>
        {!savedTrial && <small>先保存当前设置再切换来源。</small>}
      </div>}
      {mode !== 'links' && (trial || open) && sources.includes(path) && workbookRows.length > 0 &&
        <div className="glx-bind-row">
          <button className="secondary-button" type="button" disabled={loading || reconnecting}
            onClick={() => run(toggleWorkbook, true)}>{detached ? '整本恢复跟随' : '整本固定读数与试算'}</button>
          <small>{name(path)} · {workbookRows.length} 项已保存配置，保留各网页的可读范围。</small>
        </div>}
      {mode !== 'links' && web.length > 0 && <div className="glx-bind-publish">
        <label>哪些网页可以读取<select aria-label="哪些网页可以读取" value={pages ? 'some' : 'all'} onChange={e => setPages(e.target.value === 'all' ? undefined : [])}>
          <option value="all">全部网页</option><option value="some">仅勾选的网页</option>
        </select></label>
        {pages && web.map(page => <label key={page}><input type="checkbox" checked={pages.includes(page)}
          onChange={event => setPages(event.target.checked ? [...pages, page] : pages.filter(p => p !== page))} />{page}</label>)}
        {pages?.length === 0 && <small>尚未勾选网页，当前配置不会随网页交付。</small>}
      </div>}
    </fieldset>
    <footer>
      {index >= 0 && <button type="button" className="secondary-button" disabled={pending || !!link && office(to) && !dest?.data}
        onClick={() => run(remove, true)}><Trash2 size={14} />{link ? '断开并保留文字' : open?.frozen ? '移除固定读数' : '移除配置'}</button>}
      {mode === 'links' && !range && newValue && <div className="glx-bind-preview" title={oldValue + ' → ' + newValue}>
        <span>{oldValue}</span><ArrowRight size={15} /><strong>{newValue}</strong>
      </div>}
      <button type="submit" className="primary-button" disabled={pending || loading || !!error ||
        !fixed && (!sources.length || !word && !sheet) || mode === 'links' && (!to || range && !area || !range && !newValue || !office(to) && !field)}>{apply}</button>
    </footer>
  </form>
}

export function GlxBindingsDialog(props: Props) {
  const { project, onClose } = props
  const targetPath = props.seed?.targetPath
  const linkedOffice = targetPath && office(targetPath) && project.bindings.links.some(link => link.to.path === targetPath)
    ? targetPath : undefined
  const [all, showAll] = useState(false)
  const [mode, setMode] = useState<Mode>(props.seed?.mode ?? 'links')
  const [index, setIndex] = useState(() => {
    const seed = props.seed
    if (!seed) return -1
    if (seed.index !== undefined && project.bindings[mode]?.[seed.index]) return seed.index
    if (mode === 'trials') return project.bindings.trials?.findIndex(t => t.path === seed.sourcePath && t.sheet === seed.sheet) ?? -1
    if (mode === 'links') return project.bindings.links.findIndex(t => t.to.path === seed.targetPath && t.to.field === seed.targetField)
    return -1
  })
  const [sequence, setSequence] = useState(0)
  const [error, setError] = useState(''), [status, setStatus] = useState('')
  const point = props.seed?.officePoint
  const inspect = useRef(props.inspect)
  inspect.current = props.inspect
  const [resolving, setResolving] = useState(!!(linkedOffice && point))
  useEffect(() => {
    if (sequence || !linkedOffice || !point) return
    let active = true
    const path = linkedOffice
    void Promise.all([inspect.current({ path }), inspect.current({ path, links: true })]).then(([doc, links]) => {
      if (!active || doc.revision !== links.revision || doc.inspection?.format !== 'pptx' || !links.links) return
      const field = pptxReadingField(doc.inspection, links.links, point)
      if (field) setIndex(project.bindings.links.findIndex(link => link.to.path === path && link.to.field === field))
    }).catch(reason => { if (active) setError(message(reason)) })
      .finally(() => { if (active) setResolving(false) })
    return () => { active = false }
  }, [sequence, linkedOffice, point, project])
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  function choose(next: Mode, i = -1) {
    if (next === 'links' && i >= 0 && project.bindings.links[i]?.to.path !== linkedOffice) showAll(true)
    setResolving(false); setMode(next); setIndex(i); setError(''); setStatus(''); setSequence(v => v + 1)
  }
  async function run(task: () => Promise<string | void>, reset = false) {
    if (inFlight.current) return
    inFlight.current = true; setPending(true); setError(''); setStatus('')
    try {
      const notice = await task()
      if (reset) { choose(mode); setStatus(notice || '已更新工程，可撤销。') }
    } catch (cause) { setError(message(cause)) }
    finally { inFlight.current = false; setPending(false) }
  }
  function keyboard(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape' && !e.nativeEvent.isComposing && !pending) onClose()
    if (e.key !== 'Tab') return
    const controls = e.currentTarget.querySelectorAll<HTMLElement>('input:enabled,button:enabled,textarea:enabled,select:enabled')
    const first = controls[0], last = controls[controls.length - 1]
    if (e.target === (e.shiftKey ? first : last)) { e.preventDefault(); (e.shiftKey ? last : first)?.focus() }
  }
  const records = project.bindings[mode] ?? []
  const add = tabs.find(t => t.key === mode)!.add
  const scoped = mode === 'links' && !all && linkedOffice
  const picking = scoped && index < 0 && sequence === 0
  return createPortal(<div className="modal-backdrop" role="presentation">
    <section className="modal glx-bind" role="dialog" aria-modal="true" aria-label="原件联动" aria-busy={pending} onKeyDown={keyboard}>
      <header><h2 className="modal__title">原件联动</h2>
        <button className="icon-button" disabled={pending} aria-label="关闭原件联动" onClick={onClose}><X size={17} /></button>
      </header>
      <nav>{tabs.map(({ key, title, icon: Icon }) => <button key={key} autoFocus={key === 'links'} disabled={pending}
        aria-pressed={key === mode} onClick={() => choose(key)}><Icon size={15} />{title}</button>)}</nav>
      <div className="glx-bind-body">
        <aside><button aria-pressed={index < 0 && !picking} disabled={pending} onClick={() => choose(mode)}><Plus size={15} />{add}</button>
          {scoped && <small>当前原件 · {name(scoped)}</small>}
          {records.map((record, i) => {
            if (scoped && 'to' in record && record.to.path !== scoped) return null
            const [a, b] = describe(record)
            return <button key={i} disabled={pending} aria-pressed={i === index} onClick={() => choose(mode, i)}>
              <span>{a}</span><small>{b}</small></button>
          })}
          {scoped && <button type="button" disabled={pending} onClick={() => {
            showAll(true)
            if (picking) choose(mode)
          }}>显示全部联动</button>}
          {!records.length && <small>暂无已保存的配置</small>}
        </aside>
        {picking ? <fieldset><p role="status">{resolving ? '正在核对所选读数…' : '请选择左侧联动，查看原格和使用处。'}</p></fieldset>
          : <Editor key={sequence} {...props} seed={sequence === 0 ? props.seed : scoped
            ? { targetPath: scoped, pageId: props.seed?.pageId, blockId: props.seed?.blockId } : undefined}
            mode={mode} index={index} pending={pending} run={run} choose={choose} />}
      </div>
      {error ? <DismissibleError message={error} onDismiss={() => setError('')} /> : status && <p role="status">{status}</p>}
    </section>
  </div>, document.body)
}
