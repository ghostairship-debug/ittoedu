import { useEffect, useState } from 'react'
import type { PptxTableFormat, queryPptxTableSelection } from './pptxCanvasCommands'

type TableSelection = NonNullable<ReturnType<typeof queryPptxTableSelection>>
const centimeters = (pixels: number | null) => pixels === null ? '' : String(Math.round(pixels * 2.54 / 96 * 1000) / 1000)
const uniform = (values: number[]) => values.every(value => Math.abs(value - values[0]) < .001) ? values[0] : null
function colorInput(value: string | null) {
  if (/^#[a-f0-9]{6}$/i.test(value ?? '')) return value!
  const rgb = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(value ?? '')
  return rgb ? '#' + rgb.slice(1).map(part => Number(part).toString(16).padStart(2, '0')).join('') : null
}

function Dimension({ label, value, apply }: { label: string; value: number | null; apply(value: number): void }) {
  const [text, setText] = useState(() => centimeters(value))
  useEffect(() => { setText(previous => previous.trim() && Math.abs(Number(previous) * 96 / 2.54 - (value ?? NaN)) < .02 ? previous : centimeters(value)) }, [value])
  return <label className="pptx-editor__dimension">{label}<input type="number" min="0.01" step="0.1" aria-label={'所选表格' + label + '（厘米）'}
    value={text} placeholder={value === null ? '混合' : ''} onChange={event => {
      const next = event.target.value; setText(next)
      const number = Number(next)
      if (next.trim() && Number.isFinite(number) && number > 0) apply(number * 96 / 2.54)
    }} onBlur={() => setText(centimeters(value))} />厘米</label>
}

export function PptxTableTools({ selection, onFormat }: { selection: TableSelection; onFormat(format: PptxTableFormat): void }) {
  const { rows, columns } = selection, fill = colorInput(selection.fill)
  const fillCells = (color: string) => onFormat({ kind: 'cells', props: { fill: { type: 'solid', color } } })
  return <div className="pptx-editor__tools" role="group" aria-label="表格单元格与尺寸">
    <span>{selection.wholeTable ? '整张表格' : '所选单元格'}</span>
    <label className="pptx-editor__color">{fill ? '填充' : '选色'}<input type="color" aria-label="单元格填充颜色"
      value={fill ?? '#ffffff'} onChange={event => fillCells(event.target.value)} /></label>
    <button type="button" onClick={() => onFormat({ kind: 'cells', props: { fill: { type: 'none' } } })}>无填充</button>
    {/* Re-selecting the picker's white placeholder fires no change for mixed or transparent cells. */}
    {!fill && <button type="button" onClick={() => fillCells('#ffffff')}>白色填充</button>}
    <select aria-label="单元格垂直对齐" value={selection.vAlign ?? ''} onChange={event => onFormat({ kind: 'cells', props: { vAlign: event.target.value as 'top' | 'middle' | 'bottom' } })}>
      <option value="" disabled>混合对齐</option><option value="top">顶端对齐</option><option value="middle">垂直居中</option><option value="bottom">底端对齐</option>
    </select>
    <Dimension key={'rows:' + rows.map(row => row.id).join(',')} label="行高" value={uniform(rows.map(row => row.height))} apply={value => onFormat({ kind: 'rowHeight', value })} />
    <Dimension key={'columns:' + columns.map(column => column.id).join(',')} label="列宽" value={uniform(columns.map(column => column.width))} apply={value => onFormat({ kind: 'columnWidth', value })} />
    <button type="button" disabled={rows.length < 2} onClick={() => onFormat({ kind: 'equalRows' })}>等高行</button>
    <button type="button" disabled={columns.length < 2} onClick={() => onFormat({ kind: 'equalColumns' })}>等宽列</button>
  </div>
}
