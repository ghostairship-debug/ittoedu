import { nanoid } from 'nanoid'
import {
  type ClipboardEvent,
  useEffect,
  useRef,
  useState,
  useContext,
} from 'react'
import type {
  NativeChartCommonStyle,
  NativeChartContent,
} from '../../../shared/contracts/native-v1/types'
import type { ChartCandidateData } from '../../course/chartContentOperations'
import { chartSeriesColors } from '../../../components/chart/contentOperations'
import { parseTsv } from '../../documentFiles/office/xlsxGridModel'
import type { ChartCanvasTextPort } from '../../authoring/chartCanvasTextBridge'
import { ColorInput } from '../ColorInput'
import { NativeColorInput, NativeColorPreviewContext } from './NativeColorPreview'
import { isCourseComponentInputFailure, settleCourseComponentInput } from '../../documents/CourseV10DocumentBridge'
import {
  BufferedInput,
  FontFamilyPicker,
  RangeField,
  SelectField,
  ToggleRow,
  usePropertyDraftFlush,
  type PropertyCommitFailure,
} from './PropertyControls'

export type ChartType = NativeChartContent['chartType']

export type ChartPropertiesView = {
  id: string
  type: 'chart'
} & NativeChartContent

export type ChartStylePatch = Partial<NativeChartCommonStyle> & Partial<{
  showCategoryAxis: boolean
  showValueAxis: boolean
  showGridLines: boolean
  barDirection: 'vertical' | 'horizontal'
  valueMin: number | undefined
  valueMax: number | undefined
  holeSize: number
}>

export interface ChartPropertiesCommands {
  readonly connectCanvasText?: (port: ChartCanvasTextPort) => () => void
  readonly patchTitle: (title: string) => void | Promise<void>
  readonly patchType: (newType: ChartType, retainedSeriesId?: string) => void | Promise<void>
  readonly patchStyle: (patch: ChartStylePatch) => void | Promise<void>
  /** Null acknowledges success; a Promise retains the draft until the writer acknowledges it. */
  readonly commitTableData: (candidateData: ChartCandidateData) => string | null | Promise<string | null>
}

const CHART_TYPE_OPTIONS: ReadonlyArray<{ value: ChartType; label: string }> = [
  { value: 'bar', label: '柱状图' },
  { value: 'line', label: '折线图' },
  { value: 'area', label: '面积图' },
  { value: 'pie', label: '饼图' },
  { value: 'donut', label: '环形图' },
]

function isCircularType(type: ChartType): boolean {
  return type === 'pie' || type === 'donut'
}

interface DraftCategory {
  readonly key: string
  readonly id?: string
  label: string
}

interface DraftSeries {
  readonly key: string
  readonly id?: string
  name: string
  color: string
  // Untouched gaps stay distinct from incomplete input in the editor.
  values: (string | null)[]
}

interface ChartDataDraft {
  categories: DraftCategory[]
  series: DraftSeries[]
}

function draftFromView(node: ChartPropertiesView): ChartDataDraft {
  const colors = chartSeriesColors(node.series.map(series => series.color || undefined))
  return {
    categories: node.categories.map((category) => ({
      key: category.id,
      id: category.id,
      label: category.label,
    })),
    series: node.series.map((series, seriesIndex) => ({
      key: series.id,
      id: series.id,
      name: series.name,
      color: colors[seriesIndex]!,
      values: node.categories.map((category) => {
        const point = series.points.find((candidate) => candidate.categoryId === category.id)
        return point?.value == null ? null : String(point.value)
      }),
    })),
  }
}

function draftSignature(node: ChartPropertiesView): string {
  return JSON.stringify({ categories: node.categories, series: node.series })
}

function tableValueSignature(candidate: ChartCandidateData): string {
  return JSON.stringify({
    categories: candidate.categories.map(category => category.label),
    series: candidate.series.map(series => ({ name: series.name, color: series.color, values: series.values })),
  })
}

interface DraftValidation {
  readonly cellErrors: Record<string, string>
  readonly formErrors: readonly string[]
  readonly candidate: ChartCandidateData | null
}

function validateDraft(draft: ChartDataDraft, chartType: ChartType): DraftValidation {
  const cellErrors: Record<string, string> = {}
  const formErrors: string[] = []
  const circular = isCircularType(chartType)
  if (draft.categories.length === 0) formErrors.push('至少需要一个分类。')
  if (draft.series.length === 0) formErrors.push('至少需要一个数据系列。')
  if (circular && draft.series.length > 1) {
    formErrors.push('饼图/环形图只支持一个数据系列，请删除多余系列。')
  }
  for (const category of draft.categories) {
    if (!category.label.trim()) {
      cellErrors[`cat:${category.key}`] = '分类标签不能为空。'
    }
  }
  for (const series of draft.series) {
    if (!series.name.trim()) {
      cellErrors[`series:${series.key}`] = '系列名称不能为空。'
    }
    draft.categories.forEach((category, categoryIndex) => {
      if (series.values[categoryIndex] === null) return
      const raw = (series.values[categoryIndex] ?? '').trim()
      const key = `value:${series.key}:${category.key}`
      if (!raw) {
        cellErrors[key] = '请输入数值。'
        return
      }
      const parsed = Number(raw)
      if (!Number.isFinite(parsed)) {
        cellErrors[key] = '必须是有效数字。'
        return
      }
      if (circular && parsed < 0) {
        cellErrors[key] = '饼图/环形图不支持负值。'
      }
    })
  }
  const hasErrors = formErrors.length > 0 || Object.keys(cellErrors).length > 0
  return {
    cellErrors,
    formErrors,
    candidate: hasErrors
      ? null
      : {
          categories: draft.categories.map((category) => ({
            id: category.id,
            label: category.label.trim(),
          })),
          series: draft.series.map((series) => ({
            id: series.id,
            name: series.name.trim(),
            color: series.color,
            values: draft.categories.map((_, categoryIndex) => (
              series.values[categoryIndex] === null ? null : Number(series.values[categoryIndex])
            )),
          })),
        },
  }
}

export function ChartProperties({
  node,
  bindingKey,
  linked = false,
  selectedPart,
  commands,
}: {
  node: ChartPropertiesView
  bindingKey: string
  linked?: boolean
  selectedPart?: 'value-axis' | 'legend'
  commands: ChartPropertiesCommands
}) {
  const chartType = node.chartType as ChartType
  const circular = isCircularType(chartType)
  const cartesian = !circular
  const style = node.style
  const preview = useContext(NativeColorPreviewContext)
  useEffect(() => () => preview?.(null), [bindingKey])

  const [pendingType, setPendingType] = useState<{
    target: ChartType
    seriesId: string
  } | null>(null)
  const [draft, setDraftState] = useState<ChartDataDraft>(() => draftFromView(node))
  const draftRef = useRef(draft)
  const setDraft = (update: ChartDataDraft | ((current: ChartDataDraft) => ChartDataDraft)) => {
    const next = typeof update === 'function' ? update(draftRef.current) : update
    draftRef.current = next
    setDraftState(next)
  }
  const [dirty, setDirty] = useState(false)
  const [applyError, setApplyError] = useState<string | null>(null)
  const dirtyRef = useRef(false)
  const targetRef = useRef(bindingKey)
  const composingRef = useRef(false)
  const resumeRequired = useRef(false)
  const blurPendingRef = useRef(false)
  const resetButtonRef = useRef<HTMLButtonElement>(null)
  const baselineRef = useRef(draftSignature(node))
  const signatureRef = useRef(draftSignature(node))
  const preparedCanvasCommit = useRef<{ signature: string; raw: string; nodeId: string; bindingKey: string } | null>(null)
  const pendingApply = useRef<Promise<string | null> | null>(null)
  const pendingInput = useRef<{ source: Promise<string | null>; ready: Promise<boolean> } | null>(null)
  const inFlight = () => {
    const source = pendingApply.current
    if (!source) return undefined
    if (pendingInput.current?.source !== source) pendingInput.current = { source, ready: source.then(reason => !reason) }
    return pendingInput.current.ready
  }
  const inputFailure = useRef<PropertyCommitFailure | undefined>(undefined)
  const nodeRef = useRef(node); nodeRef.current = node

  const commitCandidate = (candidate: ChartCandidateData, explicit = true): string | null | Promise<string | null> => {
    if (pendingApply.current) return pendingApply.current
    if (inputFailure.current && !explicit) return inputFailure.current.error.message
    const raw = JSON.stringify(draftRef.current), target = targetRef.current, nodeId = nodeRef.current.id
    const finish = (reason: string | null) => {
      if (targetRef.current !== target) return reason
      if (reason) { preparedCanvasCommit.current = null; setApplyError(reason); return reason }
      inputFailure.current = undefined
      preparedCanvasCommit.current = { signature: tableValueSignature(candidate), raw, nodeId, bindingKey: target }
      const acknowledged = validateDraft(draftFromView(nodeRef.current), chartType).candidate
      if (acknowledged && tableValueSignature(acknowledged) === tableValueSignature(candidate)) baselineRef.current = draftSignature(nodeRef.current)
      if (JSON.stringify(draftRef.current) === raw && !composingRef.current && !resumeRequired.current) {
        dirtyRef.current = false; setDirty(false)
      }
      setApplyError(null)
      return null
    }
    const fail = async (error: unknown): Promise<string | null> => {
      if (isCourseComponentInputFailure(error)) {
        // The raw table remains in this owner before its known-unapplied
        // proposal is released. Unknown outcomes only query the original ID.
        inputFailure.current = { error, value: raw, bindingKey: target, label: '图表数据', kind: 'chart' }
        try {
          const outcome = await settleCourseComponentInput(error)
          if (outcome === 'applied' && inputFailure.current?.error === error) return finish(null)
        } catch (reason) { return finish(reason instanceof Error ? reason.message : String(reason)) }
      }
      return finish(error instanceof Error ? error.message : String(error))
    }
    try {
      const previous = inputFailure.current
      const result = previous ? previous.error.resolveInput('retry').then(outcome => {
        if (outcome === 'pending') return previous.error.message
        if (inputFailure.current !== previous || targetRef.current !== bindingKey || JSON.stringify(draftRef.current) !== raw) return '图表新输入仍保留，请继续应用。'
        if (outcome === 'applied') {
          inputFailure.current = undefined
          baselineRef.current = draftSignature(nodeRef.current)
          return raw === previous.value ? null : '原修改已确认，当前新输入仍保留，请继续应用。'
        }
        inputFailure.current = undefined
        return commands.commitTableData(candidate)
      }) : commands.commitTableData(candidate)
      if (!(result instanceof Promise)) return finish(result)
      const pending = result.then(finish, fail)
        .finally(() => { if (pendingApply.current === pending) pendingApply.current = null })
      pendingApply.current = pending
      return pending
    } catch (error) {
      const pending = fail(error).finally(() => { if (pendingApply.current === pending) pendingApply.current = null })
      pendingApply.current = pending; return pending
    }
  }

  const markDirty = () => {
    resumeRequired.current = false
    if (!dirtyRef.current) { targetRef.current = bindingKey; baselineRef.current = draftSignature(node) }
    dirtyRef.current = true
    setDirty(true)
    setApplyError(null)
  }

  // Rebase the local draft whenever the binding changes, or when canonical
  // data moves while no local edit is in flight (undo, external command).
  useEffect(() => {
    if (dirtyRef.current && targetRef.current !== bindingKey) return
    const signature = draftSignature(node)
    if (signatureRef.current === signature) return
    signatureRef.current = signature
    const canonical = validateDraft(draftFromView(node), chartType).candidate
    const prepared = preparedCanvasCommit.current
    if (!pendingApply.current && canonical && prepared?.bindingKey === bindingKey && prepared.nodeId === node.id
      && prepared.signature === tableValueSignature(canonical)) {
      preparedCanvasCommit.current = null
      baselineRef.current = signature
      // prepare captures the canvas label without changing the inspector draft.
      // Its matching canonical save acknowledges only that captured raw draft.
      if (JSON.stringify(draftRef.current) === prepared.raw && !composingRef.current && !resumeRequired.current) {
        dirtyRef.current = false
        setDirty(false)
      }
      setApplyError(null)
    }
    if (!dirtyRef.current) setDraft(draftFromView(node))
  })
  // The binding key identifies the document, surface, state and selection;
  // canonical revisions keep it stable. Retain unfinished input when its
  // owner changes until the user applies or discards that captured draft.
  useEffect(() => {
    if (dirtyRef.current) return
    dirtyRef.current = false
    setDirty(false)
    setApplyError(null)
    setPendingType(null)
    preparedCanvasCommit.current = null
    signatureRef.current = draftSignature(node)
    setDraft(draftFromView(node))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id, bindingKey])

  const validation = validateDraft(draft, chartType)

  useEffect(() => commands.connectCanvasText?.({
    prepare: (kind, id, value) => {
      if (resumeRequired.current) return { candidate: null, error: '恢复的输入法草稿尚未完成，请先在属性栏继续编辑。' }
      if (dirtyRef.current && (targetRef.current !== bindingKey || baselineRef.current !== draftSignature(node))) {
        return { candidate: null, error: '图表数据草稿对应的目标或数据已经改变，请先处理属性栏保留的输入。' }
      }
      const exists = kind === 'category'
        ? draft.categories.some(entry => entry.id === id)
        : draft.series.some(entry => entry.id === id)
      if (!exists) return { candidate: null, error: '该分类或系列已在数据草稿中删除，请先应用或取消草稿。' }
      const validated = validateDraft({
        categories: draft.categories.map(entry => kind === 'category' && entry.id === id ? { ...entry, label: value } : entry),
        series: draft.series.map(entry => kind === 'series' && entry.id === id ? { ...entry, name: value } : entry),
      }, chartType)
      preparedCanvasCommit.current = validated.candidate ? { signature: tableValueSignature(validated.candidate),
        raw: JSON.stringify(draftRef.current), nodeId: node.id, bindingKey } : null
      return { candidate: validated.candidate, error: validated.candidate ? null : '数据草稿含有未完成或无效的内容，请在属性栏修正后应用。' }
    },
    read: (kind, id) => kind === 'category'
      ? draft.categories.find(entry => entry.id === id)?.label
      : draft.series.find(entry => entry.id === id)?.name,
    commit: (kind, id, value) => {
      if (resumeRequired.current) return '恢复的输入法草稿尚未完成，请先在属性栏继续编辑。'
      if (dirtyRef.current && (targetRef.current !== bindingKey || baselineRef.current !== draftSignature(node))) {
        return '图表数据草稿对应的目标或数据已经改变，请先处理属性栏保留的输入。'
      }
      const exists = kind === 'category'
        ? draft.categories.some(entry => entry.id === id)
        : draft.series.some(entry => entry.id === id)
      if (!exists) return '该分类或系列已在数据草稿中删除，请先应用或取消草稿。'
      const next = {
        categories: draft.categories.map(entry => kind === 'category' && entry.id === id ? { ...entry, label: value } : entry),
        series: draft.series.map(entry => kind === 'series' && entry.id === id ? { ...entry, name: value } : entry),
      }
      const validated = validateDraft(next, chartType)
      setDraft(next)
      dirtyRef.current = true
      setDirty(true)
      if (validated.candidate) return commitCandidate(validated.candidate)
      const reason = '数据草稿含有未完成或无效的内容，请在属性栏修正后应用。'
      setApplyError(reason)
      return reason
    },
  }), [commands, draft, chartType])

  const selectType = (next: ChartType) => {
    if (next === chartType) return
    if (isCircularType(next) && node.series.length > 1) {
      // Multi-series → pie/donut must confirm which series survives before
      // anything is written; cancelling here leaves zero project writes.
      setPendingType({ target: next, seriesId: node.series[0]!.id })
      return
    }
    commands.patchType(next, isCircularType(next) ? node.series[0]?.id : undefined)
  }

  const applyDraft = (explicit = true) => {
    if (resumeRequired.current) { setApplyError('恢复的输入法草稿尚未完成，请继续编辑后再应用。'); return false }
    if (!dirtyRef.current) return !composingRef.current
    if (targetRef.current !== bindingKey) { setApplyError('图表数据草稿对应的编辑目标已经改变，请取消草稿后重试。'); return false }
    if (pendingApply.current) return pendingApply.current.then(reason => !reason && !dirtyRef.current)
    if (dirtyRef.current && !inputFailure.current && baselineRef.current !== draftSignature(node)) { setApplyError('图表数据已在其他编辑入口改变，请取消此草稿后重试。'); return false }
    const candidate = validateDraft(draftRef.current, chartType).candidate
    if (composingRef.current || !candidate) return false
    preview?.(null)
    const reason = commitCandidate(candidate, explicit)
    return reason instanceof Promise ? reason.then(value => !value && !dirtyRef.current) : !reason && !dirtyRef.current
  }
  usePropertyDraftFlush(() => !resumeRequired.current && !composingRef.current && (!dirtyRef.current || applyDraft(false)), {
    hasDirty: () => resumeRequired.current || dirtyRef.current || composingRef.current,
    isComposing: () => composingRef.current,
    inFlight,
    commitFailure: () => inputFailure.current,
    readDraft: () => ({ bindingKey: targetRef.current, label: '图表数据', kind: 'chart', raw: JSON.stringify(draftRef.current),
      baseline: baselineRef.current, composing: resumeRequired.current || composingRef.current }),
    restoreDraft: (record, resume) => {
      targetRef.current = record.bindingKey
      baselineRef.current = record.baseline ?? draftSignature(node)
      dirtyRef.current = true
      resumeRequired.current = record.composing
      setDirty(true)
      if (record.composing) setApplyError('恢复的输入法草稿尚未完成，请继续编辑后再应用。')
      setDraft(JSON.parse(record.raw) as ChartDataDraft)
      const sameSession = resume?.readDraft()?.bindingKey === bindingKey
      const adoptFailure = () => {
        const failure = sameSession ? resume?.commitFailure?.() : undefined
        inputFailure.current = failure?.bindingKey === bindingKey && failure.kind === 'chart' ? failure : undefined
        if (inputFailure.current) setApplyError(inputFailure.current.error.message)
      }
      adoptFailure()
      if (sameSession && resume?.pending) {
        const pending = resume.pending.then(ready => {
          adoptFailure()
          const previous = resume.readDraft()
          if (previous?.baseline !== undefined) baselineRef.current = previous.baseline
          if (ready && JSON.stringify(draftRef.current) === record.raw) { dirtyRef.current = false; setDirty(false) }
          return ready ? null : inputFailure.current?.error.message ?? '图表输入仍保留。'
        }).finally(() => { if (pendingApply.current === pending) pendingApply.current = null })
        pendingApply.current = pending
      }
    },
  })

  const resetCurrentDraft = () => {
    inputFailure.current = undefined
    resumeRequired.current = false
    targetRef.current = bindingKey
    baselineRef.current = draftSignature(node)
    preview?.(null)
    dirtyRef.current = false
    setDirty(false)
    setApplyError(null)
    setDraft(draftFromView(node))
  }
  const resetDraft = () => {
    if (pendingApply.current) return
    const failure = inputFailure.current
    if (!failure) { resetCurrentDraft(); return }
    const raw = JSON.stringify(draftRef.current)
    const pending = failure.error.resolveInput('cancel').then(outcome => {
      if (outcome === 'pending') { setApplyError(failure.error.message); return failure.error.message }
      if (inputFailure.current === failure && JSON.stringify(draftRef.current) === raw) resetCurrentDraft()
      return null
    }, error => { const reason = error instanceof Error ? error.message : String(error); setApplyError(reason); return reason })
      .finally(() => { if (pendingApply.current === pending) pendingApply.current = null })
    pendingApply.current = pending
  }

  const addCategory = () => {
    markDirty()
    setDraft((current) => ({
      categories: [...current.categories, { key: nanoid(8), label: '' }],
      series: current.series.map((series) => ({
        ...series,
        values: [...series.values, ''],
      })),
    }))
  }

  const removeCategory = (key: string) => {
    markDirty()
    setDraft((current) => {
      const index = current.categories.findIndex((category) => category.key === key)
      if (index < 0) return current
      return {
        categories: current.categories.filter((category) => category.key !== key),
        series: current.series.map((series) => ({
          ...series,
          values: series.values.filter((_, valueIndex) => valueIndex !== index),
        })),
      }
    })
    applyDraft()
  }

  const addSeries = () => {
    markDirty()
    setDraft(current => {
      const names = new Set(current.series.map(series => series.name.trim()))
      let number = current.series.length + 1
      while (names.has(`系列 ${number}`)) number++
      const colors = chartSeriesColors([...current.series.map(series => series.color), undefined])
      return {
        categories: current.categories,
        series: [...current.series, {
          key: nanoid(8),
          name: `系列 ${number}`,
          color: colors[current.series.length]!,
          values: current.categories.map(() => ''),
        }],
      }
    })
  }

  const removeSeries = (key: string) => {
    markDirty()
    setDraft((current) => ({
      categories: current.categories,
      series: current.series.filter((series) => series.key !== key),
    }))
    applyDraft()
  }

  const patchCategoryLabel = (key: string, label: string) => {
    markDirty()
    setDraft((current) => ({
      ...current,
      categories: current.categories.map((category) => (
        category.key === key ? { ...category, label } : category
      )),
    }))
  }

  const patchSeries = (key: string, patch: Partial<Pick<DraftSeries, 'name' | 'color'>>) => {
    markDirty()
    setDraft((current) => ({
      ...current,
      series: current.series.map((series) => (
        series.key === key ? { ...series, ...patch } : series
      )),
    }))
    if (patch.color) preview?.({ series: node.series.map(item => {
      const pending = draft.series.find(series => series.id === item.id)
      return { ...item, color: pending?.key === key ? patch.color! : pending?.color ?? item.color }
    }) })
    if (patch.color) applyDraft()
  }

  const patchValue = (seriesKey: string, categoryIndex: number, value: string) => {
    markDirty()
    setDraft((current) => ({
      ...current,
      series: current.series.map((series) => (
        series.key === seriesKey
          ? {
              ...series,
              values: series.values.map((current2, index) => (
                index === categoryIndex ? value : current2
              )),
            }
          : series
      )),
    }))
  }

  const pasteValues = (event: ClipboardEvent<HTMLInputElement>, row: number, column: number) => {
    const text = event.clipboardData.getData('text/plain')
    if (!/[\t\r\n]/.test(text)) return
    const rows = parseTsv(text)
    if (rows.length === 1 && rows[0]!.length === 1) return
    // A single-line input would silently concatenate numbers from adjacent rows.
    event.preventDefault()
    event.stopPropagation()
    const current = draftRef.current
    const missingRows = row + rows.length - current.categories.length
    const missingColumns = rows.reduce((max, cells) => Math.max(max, column + cells.length - current.series.length), 0)
    if (missingRows > 0 || missingColumns > 0) {
      const missing = [missingRows > 0 && `${missingRows} 个分类`, missingColumns > 0 && `${missingColumns} 个系列`].filter(Boolean).join('、')
      setApplyError(circular && missingColumns > 0
        ? `粘贴范围还需 ${missing}。饼图和环形图仅支持一个系列，请只复制一列数值。`
        : `粘贴范围超出数据表，请先添加 ${missing} 再粘贴。`)
      return
    }
    markDirty()
    const series = current.series.map(item => ({ ...item, values: [...item.values] }))
    rows.forEach((cells, y) => cells.forEach((value, x) => { series[column + x]!.values[row + y] = value }))
    setDraft({ ...current, series })
  }

  const legend = <>
    <ToggleRow
      label="显示图例"
      checked={style.showLegend}
      onChange={(showLegend) => commands.patchStyle({ showLegend })}
    />
    <SelectField<NativeChartCommonStyle['legendPosition']>
      label="图例位置"
      value={style.legendPosition}
      disabled={!style.showLegend}
      options={[
        { value: 'top', label: '顶部' },
        { value: 'right', label: '右侧' },
        { value: 'bottom', label: '底部' },
        { value: 'left', label: '左侧' },
      ]}
      onChange={(legendPosition) => commands.patchStyle({ legendPosition })}
    />
  </>
  const axis = cartesian && 'showValueAxis' in style && <>
    <ToggleRow
      label="显示数值轴"
      checked={style.showValueAxis}
      onChange={(showValueAxis) => commands.patchStyle({ showValueAxis })}
    />
    <ToggleRow
      label="显示网格线"
      checked={style.showGridLines}
      onChange={(showGridLines) => commands.patchStyle({ showGridLines })}
    />
    <BufferedInput
      label="数值轴最小值（留空自动）"
      value={style.valueMin ?? ''}
      allowEmpty
      validate={raw => !raw || Number.isFinite(Number(raw)) ? null : '请输入完整的有效数值，或留空使用自动范围。'}
      onCommit={(raw) => {
        const trimmed = raw.trim()
        if (!trimmed) {
          if (style.valueMin !== undefined) return commands.patchStyle({ valueMin: undefined })
          return
        }
        const parsed = Number(trimmed)
        if (Number.isFinite(parsed)) return commands.patchStyle({ valueMin: parsed })
      }}
    />
    <ValueAxisMaximum value={style.valueMax} onChange={valueMax => commands.patchStyle({ valueMax })} />
  </>
  return (
    <section className="property-section" data-testid="chart-properties">
      <h3 className="property-title">图表</h3>
      {selectedPart === 'value-axis' && axis}
      {selectedPart === 'legend' && legend}
      <BufferedInput
        label="图表标题"
        value={node.title}
        allowEmpty
        onCommit={(title) => commands.patchTitle(title)}
      />
      <SelectField<ChartType>
        label="图表类型"
        value={chartType}
        options={[...CHART_TYPE_OPTIONS]}
        onChange={selectType}
      />
      {pendingType && (
        <div className="chart-retained-series-picker" data-testid="chart-retained-series-picker" role="group" aria-label="选择保留的系列">
          <p className="property-hint">
            {pendingType.target === 'pie' ? '饼图' : '环形图'}只显示一个系列。请选择要保留的系列，其余系列将被移除。
          </p>
          {node.series.map((series) => (
            <label key={series.id} className="chart-retained-series-option">
              <input
                type="radio"
                name="chart-retained-series"
                checked={pendingType.seriesId === series.id}
                onChange={() => setPendingType({ ...pendingType, seriesId: series.id })}
              />
              <span>{series.name || series.id}</span>
            </label>
          ))}
          <div className="button-row">
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                commands.patchType(pendingType.target, pendingType.seriesId)
                setPendingType(null)
              }}
            >
              确认切换
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setPendingType(null)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      <div className="property-subsection-header">
        <div>
          <strong>数据表</strong>
          <small>{linked ? '数值在原表修改，分类和系列名称可单独编辑。' : '完成输入后自动应用，可撤回；未完成的数据保留待修正。'}</small>
        </div>
      </div>
      {node.series.map(series => series.unassignedValues?.length ? <p key={series.id} className="property-hint">
        “{series.name}”的 {series.unassignedValues.map(value => value ?? '空缺').join('、')} 没有对应分类，已保留，未绘制。
      </p> : null)}
      <div
        className="chart-data-grid"
        data-testid="chart-data-table"
        role="group"
        aria-label="图表数据表"
        onCompositionStart={() => { resumeRequired.current = false; composingRef.current = true; setDirty(true) }}
        onCompositionEnd={() => {
          composingRef.current = false
          setDirty(dirtyRef.current)
          if (blurPendingRef.current) {
            blurPendingRef.current = false
            queueMicrotask(() => applyDraft())
          }
        }}
        onBlur={event => {
          // Focus moves before the Reset click can discard the draft.
          if (event.relatedTarget === resetButtonRef.current) return
          if (composingRef.current) blurPendingRef.current = true
          else applyDraft()
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || composingRef.current) return
          if (event.key === 'Enter') { event.preventDefault(); applyDraft() }
          if (event.key === 'Escape') { event.preventDefault(); resetDraft() }
        }}
        style={{
          display: 'grid',
          gridTemplateColumns: `minmax(88px, 1.2fr) repeat(${Math.max(draft.series.length, 1)}, minmax(72px, 1fr)) auto`,
          gap: 4,
          alignItems: 'start',
        }}
      >
        <span className="chart-data-grid__header">分类</span>
        {draft.series.map((series) => (
          <div key={series.key} className="chart-data-grid__header chart-data-grid__series">
            <input
              className="form-input"
              aria-label="系列名称"
              value={series.name}
              aria-invalid={validation.cellErrors[`series:${series.key}`] ? true : undefined}
              onChange={(event) => patchSeries(series.key, { name: event.currentTarget.value })}
            />
            <ColorInput
              id={`chart-series-color-${series.key}`}
              label="系列颜色"
              value={series.color}
              onChange={(color) => patchSeries(series.key, { color })}
              onPreviewChange={color => preview?.({
                series: node.series.map(item => ({ ...item, color: item.id === series.id && color !== null ? color
                  : draft.series.find(pending => pending.id === item.id)?.color ?? item.color })),
              })}
            />
            <button
              type="button"
              className="icon-button"
              aria-label={`删除系列 ${series.name || series.key}`}
              disabled={linked || draft.series.length <= 1 || circular}
              title={circular ? '饼图/环形图只支持一个系列' : undefined}
              onClick={() => removeSeries(series.key)}
            >
              ×
            </button>
          </div>
        ))}
        <span className="chart-data-grid__header" aria-hidden="true" />
        {draft.categories.map((category, categoryIndex) => (
          <div key={category.key} className="chart-data-grid__row" style={{ display: 'contents' }}>
            <div className="chart-data-grid__cell">
              <input
                className="form-input"
                aria-label={`分类 ${categoryIndex + 1} 标签`}
                value={category.label}
                aria-invalid={validation.cellErrors[`cat:${category.key}`] ? true : undefined}
                onChange={(event) => patchCategoryLabel(category.key, event.currentTarget.value)}
              />
              {validation.cellErrors[`cat:${category.key}`] && (
                <small className="chart-data-grid__error" role="alert">
                  {validation.cellErrors[`cat:${category.key}`]}
                </small>
              )}
            </div>
            {draft.series.map((series, seriesIndex) => {
              const error = validation.cellErrors[`value:${series.key}:${category.key}`]
              return (
                <div key={series.key} className="chart-data-grid__cell">
                  <input
                    className="form-input"
                    aria-label={`${series.name || '系列'} 在 ${category.label || `分类 ${categoryIndex + 1}`} 的值`}
                    inputMode="decimal"
                    value={series.values[categoryIndex] ?? ''}
                    aria-invalid={error ? true : undefined}
                    readOnly={linked}
                    onPaste={linked ? undefined : event => pasteValues(event, categoryIndex, seriesIndex)}
                    onChange={linked ? undefined : event => patchValue(series.key, categoryIndex, event.currentTarget.value)}
                  />
                  {error && (
                    <small className="chart-data-grid__error" role="alert">{error}</small>
                  )}
                </div>
              )
            })}
            <button
              type="button"
              className="icon-button"
              aria-label={`删除分类 ${category.label || categoryIndex + 1}`}
              disabled={linked || draft.categories.length <= 1}
              onClick={() => removeCategory(category.key)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      {!linked && <div className="button-row">
        <button type="button" className="secondary-button" onClick={addCategory}>添加分类</button>
        <button
          type="button"
          className="secondary-button"
          disabled={circular}
          title={circular ? '饼图/环形图只支持一个系列；切回柱状/折线/面积图后可添加。' : undefined}
          onClick={addSeries}
        >
          添加系列
        </button>
      </div>}
      {validation.formErrors.map((message) => (
        <p key={message} className="property-hint chart-data-grid__error" role="alert">{message}</p>
      ))}
      {applyError && (
        <p className="property-hint chart-data-grid__error" role="alert" data-testid="chart-data-apply-error">
          应用失败：{applyError}
        </p>
      )}
      <div className="button-row">
        <button
          type="button"
          className="primary-button"
          data-testid="chart-data-apply"
          disabled={!dirty || !validation.candidate}
          onClick={() => { void applyDraft() }}
        >
          应用数据
        </button>
        <button
          ref={resetButtonRef}
          type="button"
          className="secondary-button"
          disabled={!dirty}
          onClick={resetDraft}
        >
          重置
        </button>
      </div>

      <div className="property-subsection-header">
        <div><strong>图表样式</strong></div>
      </div>
      {selectedPart !== 'legend' && legend}
      <ToggleRow
        label="显示数据标签"
        checked={style.showDataLabels}
        onChange={(showDataLabels) => commands.patchStyle({ showDataLabels })}
      />
      {cartesian && 'showCategoryAxis' in style && (
        <>
          {node.chartType === 'bar' && <SelectField<'vertical' | 'horizontal'>
            label="条形方向"
            value={node.style.barDirection ?? 'vertical'}
            options={[{ value: 'vertical', label: '竖向柱状图' }, { value: 'horizontal', label: '横向条形图' }]}
            onChange={(barDirection) => commands.patchStyle({ barDirection })}
          />}
          <ToggleRow
            label="显示分类轴"
            checked={style.showCategoryAxis}
            onChange={(showCategoryAxis) => commands.patchStyle({ showCategoryAxis })}
          />
          {selectedPart !== 'value-axis' && axis}
        </>
      )}
      {chartType === 'donut' && 'holeSize' in style && (
        <RangeField
          label="中心孔径"
          value={style.holeSize}
          min={10}
          max={90}
          suffix="%"
          onChange={(holeSize) => commands.patchStyle({ holeSize })}
        />
      )}
      <NativeColorInput
        id="chart-background"
        previewPatch={backgroundColor => ({ style: { backgroundColor } })}
        label="背景颜色"
        value={style.backgroundColor}
        onChange={(backgroundColor) => commands.patchStyle({ backgroundColor })}
      />
      <RangeField
        label="背景透明度"
        value={Math.round((1 - style.backgroundOpacity) * 100)}
        min={0}
        max={100}
        suffix="%"
        onChange={(value) => commands.patchStyle({ backgroundOpacity: 1 - value / 100 })}
      />
      <NativeColorInput
        id="chart-text-color"
        previewPatch={textColor => ({ style: { textColor } })}
        label="文字颜色"
        value={style.textColor}
        onChange={(textColor) => commands.patchStyle({ textColor })}
      />
      <FontFamilyPicker
        value={style.fontFamily}
        onCommit={(fontFamily) => commands.patchStyle({ fontFamily })}
      />
      <BufferedInput
        label="字号"
        type="number"
        min={6}
        max={144}
        value={style.fontSize}
        onCommit={(fontSize) => commands.patchStyle({ fontSize: Number(fontSize) })}
      />
    </section>
  )
}

export function ValueAxisMaximum({ value, onChange, whole, divisions }: {
  value?: number
  onChange(value?: number): void | Promise<void>
  whole?: boolean
  divisions?: number
}) {
  return <BufferedInput
    label={divisions ? '数值轴最大值' : '数值轴最大值（留空自动）'}
    value={value ?? ''}
    allowEmpty={!divisions}
    validate={raw => !divisions && !raw.trim() || (whole ? Number.isSafeInteger(Number(raw)) && Number(raw) > 0 : Number.isFinite(Number(raw)))
      ? null : divisions ? '请输入正整数。' : whole ? '请输入正整数，或留空使用自动范围。' : '请输入完整的有效数值，或留空使用自动范围。'}
    onCommit={raw => {
      const next = raw.trim() ? Number(raw) : undefined
      if (next !== value && (next === undefined || Number.isFinite(next))) return onChange(next)
    }}
  />
}
