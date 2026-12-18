import { useState } from 'react'
import { mergedDocumentSource, planDocumentSourceMerge, type DocumentSourceMerge } from '../../shared/document/sourceMerge'
import { decodeHtmlSource } from '../../shared/html/sourceEncoding'
import { workbookMergeCopies } from '../../shared/workbench/workbookRuntime'
import { SourceCodeDiff } from '../lessonWorkspace/view/WorkspaceSourceDiff'

async function readCopy(file: File) {
  const { text, notices } = decodeHtmlSource(new Uint8Array(await file.arrayBuffer()))
  if (notices.length) throw new Error(file.name + ' · ' + notices.join(' '))
  return text
}

/** Compare against the handed-off copy. Embedded asset URLs and later canvas
 * edits in the current source belong to the local side of the merge. */
export function ProgramCopyMerge({ entry, current, apply, disabled }: {
  entry: string
  current(): string
  apply(before: string, next: string): Promise<void>
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [preview, setPreview] = useState<{ before: string; plan: DocumentSourceMerge; changedSnapshot: boolean }>()
  if (!open) return <button type="button" disabled={disabled} onClick={() => setOpen(true)}>合回独立网页改动</button>
  const next = preview && mergedDocumentSource(preview.plan)
  const unresolved = preview?.plan.conflicts.some(item => item.resolution === null)
  async function run(action: () => Promise<void>) {
    setBusy(true)
    setIssue('')
    try { await action() }
    catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  return <fieldset className="program-copy-merge" disabled={disabled || busy}>
    <legend>合回 {entry}</legend>
    <p>选择解压后同一入口的两个版本。仅合并 HTML，不改外部文件。其他脚本和资源需另行更新。</p>
    <form onSubmit={event => {
      event.preventDefault()
      const inputs = event.currentTarget.elements
      void run(async () => {
        const before = current()
        const [base, incoming] = await Promise.all(['base', 'incoming'].map(name => {
          const file = (inputs.namedItem(name) as HTMLInputElement).files?.[0]
          if (!file) throw new Error('请选择取出时和改后的两份网页。')
          return readCopy(file)
        }))
        const { original, revised, changedSnapshot } = workbookMergeCopies(base, before, incoming)
        setPreview({ before, changedSnapshot, plan: planDocumentSourceMerge(original, before, revised) })
      })
    }}>
      {(['base', 'incoming'] as const).map(name => <label key={name}>
        {name === 'base' ? '取出时的 HTML' : '外部改后的 HTML'}
        <input type="file" name={name} accept=".html,.htm" required onChange={() => { setPreview(undefined); setIssue('') }} />
      </label>)}
      <button type="submit">对比改动</button>
    </form>
    {preview && next !== undefined && <>
      {preview.changedSnapshot && <p role="alert">外部改过工作簿快照脚本。合回会保留工程读数，跳过这段脚本。如需调整数据，请编辑工程内的工作簿。</p>}
      {preview.plan.conflicts.map(item => <fieldset key={item.id}>
        <legend>同处改动 · 请选用一版</legend>
        <pre>{item.contextBefore}<mark>{item.base || '插入处'}</mark>{item.contextAfter}</pre>
        {(['local', 'remote'] as const).map(side => <button type="button" key={side}
          aria-pressed={item.resolution === item[side]} onClick={() => {
            const conflicts = preview.plan.conflicts.map(hunk => hunk === item ? { ...hunk, resolution: item[side] } : hunk)
            setPreview({ ...preview, plan: { ...preview.plan, conflicts } })
          }}>{item.resolution === item[side] && '✓ '}{side === 'local' ? '保留工程' : '采用外部'} · {item[side] || '删除'}</button>)}
      </fieldset>)}
      {!unresolved && (preview.before === next ? <p>当前工程无需更改。</p> : <>
        <SourceCodeDiff path={entry} before={preview.before} after={next} beforeName="当前工程" afterName="合回后" />
        <button type="button" onClick={() => void run(async () => {
          await apply(preview.before, next)
          setPreview(undefined)
          setOpen(false)
        })}>{preview.changedSnapshot ? '跳过快照脚本，合回其余改动' : '应用到工程并重载网页'}</button>
      </>)}
    </>}
    {issue && <p role="alert">{issue}</p>}
    <button type="button" onClick={() => { setPreview(undefined); setIssue(''); setOpen(false) }}>取消合回</button>
  </fieldset>
}
