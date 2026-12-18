import { useState } from 'react'
import type { WorkbookProgram } from '../../shared/contracts/component-platform/project'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import { compareWorkbookData, type WorkbookCopyCell } from '../../core/course/workbookDataCopy'

function show(value: unknown) {
  return value === null ? '空白' : JSON.stringify(value)
}

export function WorkbookDataCopy({ readings, binding, sheets, name, apply }: {
  readings: string; binding: WorkbookProgram; sheets: Worksheet[]; name: string
  apply(changes: WorkbookCopyCell[]): Promise<void>
}) {
  const [result, setResult] = useState<ReturnType<typeof compareWorkbookData>>()
  const [selected, select] = useState<WorkbookCopyCell[]>([])
  const [busy, setBusy] = useState(false)
  const [message, report] = useState('')
  async function run(action: () => Promise<void>) {
    report(''); setBusy(true)
    try { await action() }
    catch (e) { report(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }
  return <fieldset className="program-copy-merge" disabled={busy}>
    <legend>网页数据</legend>
    <button type="button" onClick={() => void run(async () => {
      const values = JSON.parse(readings)
      if (values.error) throw new Error(values.error)
      const bytes = new TextEncoder().encode(JSON.stringify(values, null, 2))
      if (await window.desktopAPI.exportBinary({ bytes, suggestedName: 'workbook.json', extension: 'json' }))
        report('已保存这个网页的开放读数和试算结果。工作簿原件仍在工程中。')
    })}>另存网页数据（JSON）</button>
    <details>
      <summary>合回数据到「{name}」</summary>
      <p>选择取出时和改后的两份数据。仅更新勾选的原表值，引用它的页面和文稿会一起更新。也可直接保留外部文件独立使用。</p>
      <form onSubmit={event => {
        event.preventDefault()
        const inputs = event.currentTarget.elements
        void run(async () => {
          setResult(undefined)
          const [base, incoming] = await Promise.all(['base', 'incoming'].map(async key => {
            const file = (inputs.namedItem(key) as HTMLInputElement).files?.[0]
            if (!file) throw new Error('请先选择两份 JSON 文件。')
            return file.text()
          }))
          const preview = compareWorkbookData(binding, sheets, base, incoming)
          setResult(preview)
          select(preview.changes.filter(item => !item.conflict))
        })
      }}>
        {['base', 'incoming'].map(key => <label key={key}>{key === 'base' ? '取出时的 JSON' : '外部改后的 JSON'}
          <input type="file" name={key} accept=".json" required onChange={() => { setResult(undefined); report('') }} />
        </label>)}
        <button type="submit">核对数据改动</button>
      </form>
      {result && <>
        {result.changes.map(change => <label className="workbook-copy-cell" key={change.label}>
          <input type="checkbox" checked={selected.includes(change)} onChange={e =>
            select(e.target.checked ? [...selected, change] : selected.filter(item => item !== change))} />
          <span>{change.label}<br />取出时 {show(change.base)}，当前 {show(change.current)}，外部 {show(change.value)}
            {change.conflict && <strong>。工程也已修改，勾选将覆盖。</strong>}
          </span>
        </label>)}
        {result.skipped.map(text => <p key={text}>不写入 · {text}</p>)}
        {result.changes.length ? <button type="button" disabled={!selected.length} onClick={() => void run(() => apply(selected))}>
          更新 {selected.length} 个原表值
        </button> : <p>没有可写回的数值或文字。</p>}
      </>}
    </details>
    {message && <p role="status">{message}</p>}
  </fieldset>
}
