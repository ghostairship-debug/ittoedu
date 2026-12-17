import { useEffect, useState } from 'react'
import { readGlxTrialOriginLink, type GlxTrialFigure, type GlxTrialFigurePatch } from '../../documentFiles/html/glxTrialFigure'
import { ColorInput } from '../ColorInput'
import { ChartProperties } from './ChartProperties'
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
  onStale(): void
}

interface EditableTrial extends GlxTrialFigure, TrialSourceContext {
  selectedId?: string
  change(patch: GlxTrialFigurePatch): Promise<void>
}

export type TrialFigureContext = EditableTrial | (TrialSourceContext & { dataOnly: true })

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
          <p>以下独立说明未自动修改，请核对</p>
          {last.review.map(({ line, text, branch }, index) => <p key={index}>
            {branch ? '试算图「' + branch + '」时的说明' : '网页源码第 ' + line + ' 行'} · {text}
          </p>)}
        </>}
      </div>}
    </>}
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
      : selectedId === 'trial-title' ? '图表标题' : selectedId === 'trial-reading' ? '重点读数' : ''
  return <details className="controller-property-details" open={!!label}>
    <summary>{label || '图表、系列与坐标轴'}</summary>
    {issue && <p className="property-hint" role="alert">{issue}</p>}
    {/* The enclosing preview belongs to the whole Web program, not this chart. */}
    <NativeColorPreviewContext.Provider value={undefined}>
      <ChartProperties node={{ id: trial.id, type: 'chart', ...chart }} bindingKey={key} linked commands={commands} />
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
  if ('dataOnly' in trial) return <section className="property-section" data-testid="glx-trial-properties">
    <h3 className="property-title">Excel 试算数据</h3>
    <TrialSource key={trial.id} trial={trial} />
    <p className="property-hint">按原表重算 {trial.input} 对应的试算数据。图形和交互仍由这份网页绘制。</p>
  </section>
  const apply = (patch: GlxTrialFigurePatch) => { void trial.change(patch).catch(() => { /* Reported by the binding. */ }) }
  return <section className="property-section" data-testid="glx-trial-properties">
    <h3 className="property-title">Excel 试算</h3>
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
