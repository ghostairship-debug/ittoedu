import { useEffect, useMemo, useState } from 'react'
import { trialTextFields, type TrialReading, type TrialTextEdit } from '../../../core/course/trialFigureText'
import { readGlxTrialOriginLink, type GlxTrialFigure, type GlxTrialFigurePatch } from '../../documentFiles/html/glxTrialFigure'
import { ProgramWorkbookCells, type ProgramWorkbookLookup } from './ProgramWorkbookCells'
import { ColorInput } from '../ColorInput'
import { ChartProperties, ValueAxisMaximum } from './ChartProperties'
import { createChartPropertiesCommands } from './chartPropertiesCommands'
import { NativeColorPreviewContext } from './NativeColorPreview'
import { BufferedInput, PropertyDraftFieldBoundary, ToggleRow, usePropertyDraftBindingKey } from './PropertyControls'

type Source = { id: string; label: string; disabledReason?: string }
type RefreshResult = { changed: boolean; review: { line: number; text: string; branch?: string }[] }

interface TrialSourceContext {
  id: string
  source: string
  input: string
  workspace?: string | null
  sources?: readonly Source[]
  refresh?(sourceId: string): Promise<RefreshResult>
  pageText?: { html: string; readings: TrialReading[]; apply(edits: TrialTextEdit[]): Promise<void> }
  onStale(): void
}

interface EditableTrial extends GlxTrialFigure, TrialSourceContext {
  selectedId?: string
  change(patch: GlxTrialFigurePatch): Promise<void>
}

export type TrialFigureContext = {
  workbook?: ProgramWorkbookLookup
  scale: { maximum?: number; divisions?: number; change(value?: number): Promise<void> }
  onStale(): void
} | EditableTrial | (TrialSourceContext & { dataOnly: true })

function TrialBindings({ id, page, applied }: {
  id: string; page: NonNullable<TrialSourceContext['pageText']>; applied(): void
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [draft, setDraft] = useState<{ html: string; edits: Record<number, TrialTextEdit> }>()
  const html = draft?.html ?? page.html
  const fields = useMemo(() => open ? trialTextFields(html, id) : [], [html, id, open])
  const stale = !!draft && html !== page.html
  async function apply() {
    if (!draft || busy || stale) return
    setBusy(true)
    try {
      await page.apply(Object.values(draft.edits))
      applied()
      setDraft(undefined)
      setMessage('已应用页内修改。关联处随原表刷新，独立文字保留。')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  return <details className="controller-property-details" data-testid="glx-trial-bindings"
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>关联页内文字与表格</summary>
    <p className="property-hint">选择实报读数，替换该段文字并随原表刷新。选独立文字可直接改写或解除关联。开场和读者试算不影响实报。</p>
    {open && !fields.length && <p className="property-hint">本页在试算图外没有可关联的静态文字。</p>}
    {fields.map(({ from, text, line, context, key, local }) => {
      const input = draft?.edits[from]
      const selected = input?.key ?? (local ? 'local' : key)
      const reading = page.readings.find(item => item.key === selected)
      const edit = (key: string, value: string) => {
        setMessage('')
        const edits = { ...draft?.edits, [from]: { from, key, text: value } }
        if (key === 'local') delete edits[from]
        setDraft(Object.keys(edits).length ? { html, edits } : undefined)
      }
      return <div className="form-field" key={from}>
        <span>第 {line} 行 · {context}</span>
        <input className="form-input" aria-label={'文字 ' + text.trim()} value={reading?.value ?? input?.text ?? text}
          disabled={busy || !!selected} onChange={event => edit('', event.target.value)} />
        <select className="form-input" aria-label={'关联 ' + text.trim()} value={selected}
          disabled={busy} onChange={event => edit(event.target.value, text)}>
          {local && <option value="local">保留手改</option>}
          {selected && selected !== 'local' && !reading && <option value={selected}>原读数已不存在</option>}
          <option value="">{key ? '解除关联，保留当前文字' : '独立文字'}</option>
          {page.readings.map(item => <option key={item.key} value={item.key}>{item.label} · {item.value}</option>)}
        </select>
      </div>
    })}
    {stale && <p className="property-hint" role="alert">页面已变化，请放弃本次选择后核对新稿。</p>}
    <button type="button" className="secondary-button" disabled={busy || !draft || stale}
      onClick={() => void apply()}>应用页内修改</button>
    {draft && <button type="button" className="secondary-button" disabled={busy}
      onClick={() => { setDraft(undefined); setMessage('') }}>放弃本次选择</button>}
    {message && <p className="property-hint" role="status">{message}</p>}
  </details>
}

function TrialSource({ trial }: { trial: TrialSourceContext }) {
  const [origin, setOrigin] = useState<Source>()
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [last, setLast] = useState<RefreshResult>()
  useEffect(() => {
    let current = true
    setOrigin(undefined)
    void readGlxTrialOriginLink(trial.workspace, trial.id).then(link => {
      if (current) setOrigin(link)
    }).catch(() => { /* The saved range remains available outside the original workspace. */ })
    return () => { current = false }
  }, [trial.workspace, trial.id])
  const choices = trial.sources?.filter(item => item.id !== origin?.id) ?? []
  const source = choices.find(item => item.id === selected) ?? origin ?? choices[0]
  async function refresh() {
    if (!trial.refresh || busy || !source) return
    setBusy(true)
    setIssue('')
    setLast(undefined)
    try { setLast(await trial.refresh(source.id)) }
    catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  return <>
    <p className="property-hint" data-testid="glx-trial-source">{origin?.label || trial.source}</p>
    {trial.refresh && <>
      {choices.length > 0 && <label className="form-field">本次刷新来源
        <select className="form-input" value={source?.id} disabled={busy}
          onChange={event => { setSelected(event.target.value); setIssue('') }}>
          {origin && <option value={origin.id}>原选区 · {origin.label}</option>}
          {choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>}
      {source ? <button type="button" className="secondary-button" disabled={busy || !!source.disabledReason}
        onClick={() => void refresh()}>{busy ? '正在重算…' : source === origin ? '从原选区刷新' : '从所选范围刷新'}</button>
        : <p className="property-hint">如需更新，请打开工作簿并选中上述范围。</p>}
      {(issue || source?.disabledReason) && <p className="property-hint" role="alert">{issue || source?.disabledReason}</p>}
      {last && <div className="property-hint" role="status" data-testid="glx-trial-refresh">
        {last.changed ? '上次刷新已更新试算，原工作簿未修改。' : '试算与所选工作簿一致。'}
        {last.review.length > 0 && <>
          <p>以下文字未自动修改，请核对{trial.pageText ? '，可在下方「关联页内文字与表格」处理' : ''}</p>
          {last.review.map(({ line, text, branch }, index) => <p key={index}>
            {branch ? '试算图「' + branch + '」时的说明' : '网页源码第 ' + line + ' 行'} · {text}
          </p>)}
        </>}
      </div>}
    </>}
    {trial.pageText && <TrialBindings id={trial.id} page={trial.pageText} applied={() => setLast(undefined)} />}
  </>
}

function TrialChart({ trial }: { trial: EditableTrial }) {
  const key = usePropertyDraftBindingKey()
  const [issue, setIssue] = useState('')
  if (!trial.chart) return null
  const chart = trial.chart
  const commands = createChartPropertiesCommands(chart, async chart => {
    setIssue('')
    await trial.change({ chart })
    return null
  }, setIssue)
  const selectedId = trial.selectedId
  const category = chart.categories.find(item => selectedId === 'trial-category-' + item.id)
  const series = chart.series.find(item => selectedId === 'trial-series-' + item.id)
  const point = chart.series.flatMap(item => item.points).find(item => selectedId === 'trial-point-' + item.id)
  const label = category ? '分类 · ' + category.label : series ? '系列 · ' + series.name
    : point ? '读数 · ' + chart.categories.find(item => item.id === point.categoryId)?.label
      : selectedId === 'trial-title' ? '图表标题' : selectedId === 'trial-reading' ? '重点读数'
      : selectedId === 'trial-value-axis' ? '数值轴' : ''
  return <details className="controller-property-details" open={!!label}>
    <summary>{label || '图表、系列与坐标轴'}</summary>
    {issue && <p className="property-hint" role="alert">{issue}</p>}
    {/* The enclosing preview belongs to the whole Web program, not this chart. */}
    <NativeColorPreviewContext.Provider value={undefined}>
      <ChartProperties node={{ id: trial.id, type: 'chart', ...chart }} bindingKey={key} linked commands={commands}
        selectedPart={selectedId === 'trial-value-axis' ? 'value-axis' : series ? 'legend' : undefined} />
    </NativeColorPreviewContext.Provider>
  </details>
}

function ranges(values: number[]) {
  const groups: [number, number][] = []
  for (const value of values) {
    const last = groups.at(-1)
    if (last && last[1] === value - 1) last[1] = value
    else groups.push([value, value])
  }
  return groups.map(([lo, hi]) => lo === hi ? lo : lo + '–' + hi).join('、')
}

export function TrialFigureProperties({ trial }: { trial: TrialFigureContext }) {
  if ('scale' in trial) return <section className="property-section">
    <h3 className="property-title">容量图</h3>
    <ValueAxisMaximum whole divisions={trial.scale.divisions} value={trial.scale.maximum} onChange={trial.scale.change} />
    <p className="property-hint">{trial.scale.divisions
      ? '原图保留 ' + trial.scale.divisions + ' 个等距区间。实际范围向上取整，容纳全部数据。原表和报名判定保持不变。'
      : '仅调整图形和刻度。上限低于原表容量时按容量显示，原表和判定保持不变。'}</p>
    {trial.workbook && <ProgramWorkbookCells {...trial.workbook} />}
  </section>
  if ('dataOnly' in trial) return <section className="property-section" data-testid="glx-trial-properties">
    <h3 className="property-title">Excel 试算数据</h3>
    <TrialSource key={trial.id} trial={trial} />
    <p className="property-hint">按原表重算 {trial.input} 对应的试算数据。图形和交互仍由这份网页绘制。</p>
  </section>
  const apply = (patch: GlxTrialFigurePatch) => { void trial.change(patch).catch(() => { /* Reported by the binding. */ }) }
  return <section className="property-section" data-testid="glx-trial-properties">
    <h3 className="property-title">Excel 试算</h3>
    {trial.selectedId === 'trial-threshold' && trial.threshold && <p className="property-hint">
      参考线 · 原表 {trial.threshold.cell}。改格后刷新，判定和虚线一起更新。下方开关只控制虚线。
    </p>}
    {(trial.selectedId === 'trial-gap' || trial.selectedId === 'trial-facts') && trial.readings?.some(item => item.key === 'numerator') && <p className="property-hint">
      差额单位 · {trial.unit || '未标明'}。可在原表{trial.unitCell ? ' ' + trial.unitCell + ' ' : '实报列'}标题末尾写明单位，如“（单位：位）”，再刷新。数值不换算。
    </p>}
    <TrialSource key={trial.id} trial={trial} />
    <label className="form-field">开场 · {trial.label} {trial.input === trial.label ? '' : trial.input}
      <select className="form-input" aria-label={'试算输入 ' + trial.input} value={trial.value}
        onChange={event => apply({ value: Number(event.target.value) })}>
        {Array.from({ length: trial.maximum - trial.minimum + 1 }, (_, i) => trial.minimum + i)
          .map(value => <option value={value} key={value}>{value}</option>)}
      </select>
    </label>
    <button type="button" className="secondary-button" disabled={trial.value === trial.original}
      onClick={() => apply({ value: trial.original })}>恢复原值 {trial.original}</button>
    <p className="property-hint">设置开场不改原表。读者试算仅在本次播放生效。</p>
    <PropertyDraftFieldBoundary fieldKey={['trial', trial.id]}>
      {trial.threshold && <ToggleRow label={trial.threshold.label + ' ' + Number((trial.threshold.value * 100).toPrecision(12)) + '%（' + trial.threshold.cell + '）'}
        checked={!!trial.showThreshold} onChange={showThreshold => apply({ showThreshold })} />}
      {trial.feedback?.length ? <details className="controller-property-details"
        open={trial.selectedId === 'trial-result' || trial.selectedId?.startsWith('trial-feedback-')}>
        <summary>判定与说明</summary>
        {trial.feedback.map(({ result, text, values }) => <PropertyDraftFieldBoundary key={result} fieldKey={['feedback', result]}>
          <BufferedInput label={result + '时的说明'} value={text} allowEmpty
            onCommit={text => trial.change({ feedback: { result, text } })} />
          <p className="property-hint">{values.length ? trial.input + ' 为 ' + ranges(values) + ' 时显示' : '当前范围内不会显示此说明'}</p>
        </PropertyDraftFieldBoundary>)}
      </details> : null}
      {trial.chart && <TrialChart trial={trial} />}
      <ColorInput id="glx-trial-color" label="柱条颜色" value={trial.color} onChange={color => trial.change({ color })} />
      <ColorInput id="glx-trial-accent" label="强调颜色" value={trial.accent} onChange={accent => trial.change({ accent })} />
    </PropertyDraftFieldBoundary>
  </section>
}
