import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import { chartSettings, checkedFigure, type DataFigure } from './glxDataFigure'
import './GlxExerciseDialog.css'

type Trial = NonNullable<ProjectData['bindings']['trials']>[number]
type Input = {
  initial: DataFigure
  values?: Map<string, Worksheet['cells'][number]>
  book?: { path: string; sheet: string; trial?: Trial }
  onApply(value: DataFigure, trial?: Trial): void | Promise<void>
  onClose(): void
}

export function GlxDataFigureDialog({ initial, values, book, onApply, onClose }: Input) {
  const modal = useRef<HTMLDialogElement>(null)
  const [value, set] = useState(initial)
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const { grid, columns } = value
  const inputs = useMemo(() => grid.flat().filter(key => values?.get(key)?.formula === undefined &&
    typeof values?.get(key)?.value === 'number'), [grid, values])
  const saved = book?.trial
  const [input, setInput] = useState(saved?.input ?? inputs[0] ?? '')
  const [minimum, min] = useState(String(saved?.minimum ?? 0)), [maximum, max] = useState(String(saved?.maximum ?? 10))
  const [start, setStart] = useState(String(saved?.initial ?? ''))
  const patch = (change: Partial<DataFigure>) => set({ ...value, ...change })
  useLayoutEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  async function save() {
    wait(true)
    try {
      checkedFigure(value)
      let trial: Trial | undefined
      if (book && value.trial) {
        const outputs = grid.slice(Number(value.header)).flatMap(row =>
          row.filter((key, i) => key !== input && columns[i].enabled && (i || !value.category)))
        if (!input || !outputs.length) throw new Error('请在区域内选择一个数字输入格，并保留至少一个结果格。')
        if (saved && (saved.frozen || !inputs.includes(saved.input) || outputs.some(key => !saved.outputs.includes(key))))
          throw new Error('当前区域与已保存的试算不同，请在原件联动中核对输入和结果格。')
        if (!minimum || !maximum || !Number.isSafeInteger(+minimum) || !Number.isSafeInteger(+maximum) || +maximum <= +minimum ||
            start && (!Number.isSafeInteger(+start) || +start < +minimum || +start > +maximum))
          throw new Error('请填写递增的整数上下限，开场值需在范围内。')
        trial = saved ?? { id: crypto.randomUUID(), path: book.path, sheet: book.sheet, input,
          outputs, minimum: +minimum, maximum: +maximum, ...(start && { initial: +start }) }
      }
      await onApply(value, trial)
      onClose()
    } catch (error) { warn(error instanceof Error ? error.message : String(error)) }
    finally { wait(false) }
  }
  return createPortal(<dialog className="glx-exercise-dialog" ref={modal} aria-label="图表与读数"
    onCancel={e => { e.preventDefault(); if (!busy) onClose() }} onKeyDown={e => e.stopPropagation()}>
    <header><strong>图表与读数</strong><small>{book?.sheet}</small></header>
    <label>标题<input value={value.title} onChange={e => patch({ title: e.target.value })} /></label>
    <label>显示方式<select value={value.type} onChange={e => patch({ type: e.target.value as DataFigure['type'] })}>
      <option value="bar">柱状图</option><option value="line">折线图</option><option value="value">文字读数</option>
    </select></label>
    <div className="glx-exercise-row">
      {([['header','首行标题'], ['category','首列分类'], ['legend','图例'], ['axes','坐标轴']] as const).map(([key, name]) =>
        <label key={key}><input type="checkbox" checked={value[key]} disabled={key === 'header' && grid.length < 2 ||
          key === 'category' && grid[0].length < 2 || key === 'axes' && value.type === 'value'}
          onChange={e => patch({ [key]: e.target.checked })} />{name}</label>)}
    </div>
    {value.type !== 'value' && <label>纵轴上限（至少覆盖实际值）<input type="number" step="any" placeholder="自动"
      value={value.maximum} onChange={e => patch({ maximum: e.target.value })} /></label>}
    {columns.map((column, i) => {
      if (!i && value.category) return null
      const label = value.header && values?.get(grid[0][i])?.value || (value.sheet || book ? grid[0][i] : '第 ' + (i + 1) + ' 列')
      const change = (update: Partial<typeof column>) => patch({ columns: columns.map((c, n) => n === i ? { ...c, ...update } : c) })
      return <div className="glx-exercise-row" key={i}>
        <label><input type="checkbox" checked={column.enabled}
          onChange={e => change({ enabled: e.target.checked })} />{String(label)}</label>
        <label>系列颜色<input type="color" value={column.color} onChange={e => change({ color: e.target.value })} /></label>
      </div>
    })}
    {book && <label><input type="checkbox" checked={value.trial} onChange={e => patch({ trial: e.target.checked })} />
      加入试算滑块与恢复实报</label>}
    {value.trial && <>
      {book && <fieldset disabled={!!saved}>
        {saved && <small>沿用此表的试算，可在原件联动中修改。</small>}
        <label>输入格<select value={input} onChange={e => setInput(e.target.value)}>
          {inputs.map(key => <option key={key} value={key}>{key} · {String(values?.get(key)?.value)}</option>)}
        </select></label>
        <div className="glx-exercise-row">
          <label>最小整数<input type="number" value={minimum} onChange={e => min(e.target.value)} /></label>
          <label>最大整数<input type="number" value={maximum} onChange={e => max(e.target.value)} /></label>
          <label>开场值<input type="number" placeholder="自动" value={start} onChange={e => setStart(e.target.value)} /></label>
        </div>
      </fieldset>}
      <label>首个读数的反馈阈值<input type="number" step="any" placeholder="留空关闭"
        value={value.threshold} onChange={e => patch({ threshold: e.target.value })} /></label>
      {value.threshold && <div className="glx-exercise-row">
        <label>低于阈值<input value={value.below} onChange={e => patch({ below: e.target.value })} /></label>
        <label>达到阈值<input value={value.above} onChange={e => patch({ above: e.target.value })} /></label>
      </div>}
    </>}
    {book && <small>选区 {grid[0][0]} 至 {grid.at(-1)!.at(-1)} 的实报{value.trial && '及整数试算序列'}会随此图表公开。插入后可自由拖动。</small>}
    {error && <div role="alert">{error}</div>}
    <footer><button type="button" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" disabled={busy} className="primary-button" onClick={() => void save()}>{book ? '放到画布' : '应用图表'}</button>
    </footer>
  </dialog>, document.body)
}

export function GlxDataFigureSettings({ source, disabled, onApply }: {
  source: string; disabled: boolean; onApply(source: string): void
}) {
  const editor = useMemo(() => chartSettings(source), [source])
  const [current, set] = useState<typeof editor>()
  if (!editor) return null
  return <>
    <button type="button" disabled={disabled} onClick={() => set(editor)}>编辑图表与读数</button>
    {current && <GlxDataFigureDialog initial={current.value} onClose={() => set(undefined)} onApply={next => {
      if (current !== editor) throw new Error('原件已变化，请重新打开图表设置。')
      onApply(editor.replace(next))
    }} />}
  </>
}
