import { useState } from 'react'
import type { WorkbookProgram } from '../../shared/contracts/component-platform/project'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import { compareWorkbookData, type WorkbookCopyCell } from '../../core/course/workbookDataCopy'
import { officeCopyBase, rememberOfficeCopy, type workbookDataOrigin } from './programCopyHistory'

function show(value: unknown) {
  return value === null ? '空白' : JSON.stringify(value)
}

export function WorkbookDataCopy({ readings, binding, sheets, name, origin, apply }: {
  readings: string; binding: WorkbookProgram; sheets: Worksheet[]; name: string
  origin(): ReturnType<typeof workbookDataOrigin>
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
      const source = origin()
      if (await window.desktopAPI.exportBinary({ bytes, suggestedName: 'workbook.json', extension: 'json' })) {
        setResult(undefined)
        report(await rememberOfficeCopy(source, bytes)
          ? '已保存网页读数和试算结果。本机已保留取出稿，合回时只需选择改件。'
          : '已保存网页数据。取出稿不唯一或无法留存，合回时可逐格选择。')
      }
    })}>另存网页数据（JSON）</button>
    <details>
      <summary>合回数据到「{name}」</summary>
      <p>选择外部改后的数据。本机会查找取出稿，也可指定当时取出的文件。仅更新勾选的原表值，引用它的页面和文稿会一起更新。也可直接保留外部文件独立使用。</p>
      <form onSubmit={event => {
        event.preventDefault()
        const inputs = event.currentTarget.elements
        void run(async () => {
          setResult(undefined)
          const selectedFile = (key: string) => (inputs.namedItem(key) as HTMLInputElement).files?.[0]
          const incoming = selectedFile('incoming'), base = selectedFile('base')
          if (!incoming) throw new Error('请选择外部改后的 JSON。')
          const saved = base ? undefined : await officeCopyBase(origin())
          const previous = base ? await base.text() : saved && new TextDecoder().decode(saved)
          const preview = compareWorkbookData(binding, sheets, previous, await incoming.text())
          setResult(preview)
          select(preview.changes.filter(item => !item.conflict))
        })
      }}>
        {['incoming', 'base'].map(key => <label key={key}>{key === 'base' ? '取出时的 JSON' : '外部改后的 JSON'}
          <input type="file" name={key} accept=".json" required={key === 'incoming'} onChange={() => { setResult(undefined); report('') }} />
        </label>)}
        <button type="submit">核对数据改动</button>
      </form>
      {result && <>
        {result.changes.map(change => <label className="workbook-copy-cell" key={change.label}>
          <input type="checkbox" checked={selected.includes(change)} onChange={e =>
            select(e.target.checked ? [...selected, change] : selected.filter(item => item !== change))} />
          <span>{change.label}<br />{change.base !== undefined && <>取出时 {show(change.base)}，</>}当前 {show(change.current)}，外部 {show(change.value)}
            {change.conflict && <strong>{change.base === undefined ? '。取出稿不明，勾选将覆盖当前值。' : '。工程也已修改，勾选将覆盖。'}</strong>}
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
