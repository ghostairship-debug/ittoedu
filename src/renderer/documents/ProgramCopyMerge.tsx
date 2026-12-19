import { useEffect, useRef, useState } from 'react'
import { mergedDocumentSource } from '../../shared/document/sourceMerge'
import { compareProgramCopies, resolvedCopyEdits, type CopyEdit } from './programCopyFiles'
import { SourceCodeDiff } from '../lessonWorkspace/view/WorkspaceSourceDiff'
import type { ComponentAuthoring } from '../../shared/contracts/component-platform'

/** Compare against the handed-off copy. Embedded asset URLs and later canvas
 * edits in the current source belong to the local side of the merge. */
export function ProgramCopyMerge({ entry, members, protectedPath, current, apply, disabled }: {
  entry: string
  members?: string[]
  protectedPath?: string
  current(): { read(path: string): string; records?: ComponentAuthoring['records'] }
  apply(edits: CopyEdit[]): Promise<void>
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [path, setPath] = useState(entry)
  const html = path === entry, batch = !path
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [preview, setPreview] = useState<ReturnType<typeof compareProgramCopies>>()
  const form = useRef<HTMLFormElement>(null)
  const compared = !!preview
  useEffect(() => {
    if (compared) form.current?.nextElementSibling?.scrollIntoView?.({ block: 'nearest' })
  }, [compared])
  if (!open) return <button type="button" disabled={disabled} onClick={() => setOpen(true)}>合回独立网页改动</button>
  const rows = preview?.comparisons ?? []
  const notices: string[] = []
  const edits = resolvedCopyEdits(rows, notices)
  const unresolved = rows.some(row => row.selected && row.plan.conflicts.some(item => item.resolution === null))
  const update = (index: number, change: Partial<typeof rows[number]>) => {
    if (preview) setPreview({ ...preview, comparisons: rows.map((row, i) => i === index ? { ...row, ...change } : row) })
  }
  async function run(action: () => Promise<void>) {
    setBusy(true)
    setIssue('')
    try { await action() }
    catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  return <fieldset className="program-copy-merge" disabled={disabled || busy}>
    <legend>合回 {path || '多个文件'}</legend>
    <label>合回文件<select aria-label="合回文件" value={path} onChange={event => {
      setPath(event.target.value); setPreview(undefined); setIssue('')
    }}>{[entry, ...members ?? []].map(file => <option key={file} value={file}>{file}</option>)}<option value="">{members ? '多个文件（ZIP）' : '源码包（ZIP）'}</option></select></label>
    <p>{!batch ? '选择同一文件取出时和外部改后的两个版本。仅合并选定文件，不改外部文件。'
      : members ? '比较两个源码包，按相对路径合回选中的文本文件。新增文件请手动勾选。不删除缺失文件，不更换二进制资源。'
      : '选择取出时和外部改后的两个源码包。单页工程只合回入口 ' + entry + '。'}</p>
    <form ref={form} key={path} onSubmit={event => {
      event.preventDefault()
      const inputs = event.currentTarget.elements
      void run(async () => {
        setPreview(undefined)
        const [base, incoming] = await Promise.all(['base', 'incoming'].map(async name => {
          const file = (inputs.namedItem(name) as HTMLInputElement).files?.[0]
          if (!file) throw new Error('请选择取出时和改后的两份文件。')
          return new Uint8Array(await file.arrayBuffer())
        }))
        const { read, records } = current()
        setPreview(compareProgramCopies(entry, members, path, base!, incoming!, read, protectedPath, records))
      })
    }}>
      {(['base', 'incoming'] as const).map(name => <label key={name}>
        {name === 'base' ? '取出时的 ' : '外部改后的 '}{batch ? 'ZIP' : html ? 'HTML' : path}
        <input type="file" name={name} accept={batch ? '.zip' : html ? '.html,.htm' : /\.[a-z0-9]+$/i.exec(path)?.[0]} required onChange={() => { setPreview(undefined); setIssue('') }} />
      </label>)}
      <button type="submit">对比改动</button>
    </form>
    {preview && <div>
      {[...preview.notices, ...notices].map((message, i) => <p key={i} role="alert">{message}</p>)}
      {rows.map((row, index) => <div key={row.path}>
        {batch && <label><input type="checkbox" checked={row.selected} onChange={e => update(index, { selected: e.target.checked })} />
          {row.path}{row.before === undefined && '（新增）'}</label>}
        {row.changedSnapshot && <p role="alert">外部改过工作簿快照脚本。合回会保留工程读数，跳过这段脚本。如需调整数据，请编辑工程内的工作簿。</p>}
        {edits.find(edit => edit.path === row.path)?.rebindings?.map(({ key, from, to }) =>
          <p key={key}>原文「{from}」改为「{to}」，保留画布上的手改。</p>)}
        {row.plan.conflicts.map(item => <fieldset key={item.id}>
          <legend>{item.label ?? '同处改动'} · 请选用一版</legend>
          {item.local.includes('\n') || item.remote.includes('\n')
            ? <SourceCodeDiff path={row.path} before={item.local} after={item.remote} beforeName="保留工程" afterName="采用外部" />
            : <pre>{item.contextBefore}<mark>{item.base || '插入处'}</mark>{item.contextAfter}</pre>}
          {(['local', 'remote'] as const).map(side => <button type="button" key={side}
            aria-pressed={item.resolution === item[side]} onClick={() => {
              const conflicts = row.plan.conflicts.map(hunk => hunk === item ? { ...hunk, resolution: item[side] } : hunk)
              update(index, { plan: { ...row.plan, conflicts } })
            }}>{item.resolution === item[side] && '✓ '}{side === 'local' ? '保留工程' : '采用外部'} · {
              item[side].includes('\n') ? item[side].trim().split('\n').length + ' 行' : item[side] || '删除'}</button>)}
        </fieldset>)}
        {!row.plan.conflicts.some(item => item.resolution === null) && row.before !== mergedDocumentSource(row.plan) &&
          <SourceCodeDiff path={row.path} before={row.before ?? ''} after={mergedDocumentSource(row.plan)} beforeName="当前工程" afterName="合回后" />}
      </div>)}
      {!unresolved && (!edits.length ? <p>{rows.length && !rows.some(row => row.selected) ? '请选择要合回的文件。' : '当前工程无需更改。'}</p> :
        <button type="button" onClick={() => void run(async () => {
          await apply(edits)
          setPreview(undefined)
          setOpen(false)
        })}>{rows.some(row => row.selected && row.changedSnapshot) ? '跳过快照脚本，合回其余改动' : '应用到工程并重载网页'}</button>)}
    </div>}
    {issue && <p role="alert">{issue}</p>}
    <button type="button" onClick={() => { setPreview(undefined); setIssue(''); setOpen(false) }}>取消合回</button>
  </fieldset>
}
