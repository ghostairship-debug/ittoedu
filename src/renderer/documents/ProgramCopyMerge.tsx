import { useEffect, useRef, useState } from 'react'
import { mergedDocumentSource, type DocumentSourceMerge } from '../../shared/document/sourceMerge'
import { planProgramMemberMerge } from './programMemberMerge'
import { decodeHtmlSource } from '../../shared/html/sourceEncoding'
import { workbookMergeCopies } from '../../shared/workbench/workbookRuntime'
import { planProgramScriptMerge } from '../../shared/html/programScriptMerge'
import { SourceCodeDiff } from '../lessonWorkspace/view/WorkspaceSourceDiff'

async function readCopy(file: File, html: boolean) {
  const { text, notices } = decodeHtmlSource(new Uint8Array(await file.arrayBuffer()), html)
  if (notices.length) throw new Error(file.name + ' · ' + notices.join(' '))
  return text
}

/** Compare against the handed-off copy. Embedded asset URLs and later canvas
 * edits in the current source belong to the local side of the merge. */
export function ProgramCopyMerge({ entry, members, current, apply, disabled }: {
  entry: string
  members: string[]
  current(path: string): string
  apply(path: string, before: string, next: string): Promise<void>
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [path, setPath] = useState(entry)
  const html = path === entry
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [preview, setPreview] = useState<{ before: string; plan: DocumentSourceMerge; changedSnapshot: boolean }>()
  const form = useRef<HTMLFormElement>(null)
  const compared = !!preview
  useEffect(() => {
    if (compared) form.current?.nextElementSibling?.scrollIntoView?.({ block: 'nearest' })
  }, [compared])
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
    <legend>合回 {path}</legend>
    {members.length > 0 && <label>合回文件<select aria-label="合回文件" value={path} onChange={event => {
      setPath(event.target.value); setPreview(undefined); setIssue('')
    }}>{[entry, ...members].map(file => <option key={file} value={file}>{file}</option>)}</select></label>}
    <p>选择同一文件取出时和外部改后的两个版本。仅合并选定文件，不改外部文件。</p>
    <form ref={form} key={path} onSubmit={event => {
      event.preventDefault()
      const inputs = event.currentTarget.elements
      void run(async () => {
        const before = current(path)
        const [base, incoming] = await Promise.all(['base', 'incoming'].map(name => {
          const file = (inputs.namedItem(name) as HTMLInputElement).files?.[0]
          if (!file) throw new Error('请选择取出时和改后的两份文件。')
          return readCopy(file, html)
        }))
        if (!html) {
          const plan = planProgramMemberMerge(path, base, before, incoming)
          setPreview({ before, changedSnapshot: false, plan })
          return
        }
        const { original, revised, changedSnapshot } = workbookMergeCopies(base, before, incoming)
        setPreview({ before, changedSnapshot, plan: planProgramScriptMerge(original, before, revised, 'html') })
      })
    }}>
      {(['base', 'incoming'] as const).map(name => <label key={name}>
        {name === 'base' ? '取出时的 ' : '外部改后的 '}{html ? 'HTML' : path}
        <input type="file" name={name} accept={html ? '.html,.htm' : /\.[a-z0-9]+$/i.exec(path)?.[0]} required onChange={() => { setPreview(undefined); setIssue('') }} />
      </label>)}
      <button type="submit">对比改动</button>
    </form>
    {preview && next !== undefined && <>
      {preview.changedSnapshot && <p role="alert">外部改过工作簿快照脚本。合回会保留工程读数，跳过这段脚本。如需调整数据，请编辑工程内的工作簿。</p>}
      {preview.plan.conflicts.map(item => <fieldset key={item.id}>
        <legend>{item.label ?? '同处改动'} · 请选用一版</legend>
        {item.local.includes('\n') || item.remote.includes('\n')
          ? <SourceCodeDiff path={path} before={item.local} after={item.remote} beforeName="保留工程" afterName="采用外部" />
          : <pre>{item.contextBefore}<mark>{item.base || '插入处'}</mark>{item.contextAfter}</pre>}
        {(['local', 'remote'] as const).map(side => <button type="button" key={side}
          aria-pressed={item.resolution === item[side]} onClick={() => {
            const conflicts = preview.plan.conflicts.map(hunk => hunk === item ? { ...hunk, resolution: item[side] } : hunk)
            setPreview({ ...preview, plan: { ...preview.plan, conflicts } })
          }}>{item.resolution === item[side] && '✓ '}{side === 'local' ? '保留工程' : '采用外部'} · {
            item[side].includes('\n') ? item[side].trim().split('\n').length + ' 行' : item[side] || '删除'}</button>)}
      </fieldset>)}
      {!unresolved && (preview.before === next ? <p>当前工程无需更改。</p> : <>
        <SourceCodeDiff path={path} before={preview.before} after={next} beforeName="当前工程" afterName="合回后" />
        <button type="button" onClick={() => void run(async () => {
          await apply(path, preview.before, next)
          setPreview(undefined)
          setOpen(false)
        })}>{preview.changedSnapshot ? '跳过快照脚本，合回其余改动' : '应用到工程并重载网页'}</button>
      </>)}
    </>}
    {issue && <p role="alert">{issue}</p>}
    <button type="button" onClick={() => { setPreview(undefined); setIssue(''); setOpen(false) }}>取消合回</button>
  </fieldset>
}
