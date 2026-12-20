import { useEffect, useRef, useState } from 'react'
import { mergedDocumentSource } from '../../shared/document/sourceMerge'
import { compareProgramCopies, programCopyFiles, resolvedCopyEdits, type CopyEdit, type CopyComparison } from './programCopyFiles'
import { programCopyBase, type ProgramCopyOrigin } from './programCopyHistory'
import { SourceCodeDiff } from '../lessonWorkspace/view/WorkspaceSourceDiff'
import type { ComponentAuthoring } from '../../shared/contracts/component-platform'

async function exportedBase(entry: string, path: string, file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!path || !/\.zip$/i.test(file.name)) return bytes
  // A colleague can return just one member of the folder that was exported.
  // Only that path participates, even when other entries have the same name.
  const member = programCopyFiles(entry, '', bytes).get(path)
  if (!member) throw new Error('取出时的 ZIP 中找不到「' + path + '」。请核对取出版本。')
  return member
}

/** Compare against the handed-off copy. Embedded asset URLs and later canvas
 * edits in the current source belong to the local side of the merge. */
export function ProgramCopyMerge({ entry, members, protectedPath, current, apply, disabled }: {
  entry: string
  members?: string[]
  protectedPath?: string
  current(): { read(path: string): string; records?: ComponentAuthoring['records']; origin(): ProgramCopyOrigin
    projected(single: boolean): Promise<Record<string, Uint8Array>> }
  apply(edits: CopyEdit[]): Promise<void>
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [path, setPath] = useState(entry)
  const html = path === entry, batch = !path
  const accept = batch ? '.zip' : html ? '.html,.htm' : /\.[a-z0-9]+$/i.exec(path)?.[0]
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  type Comparison = ReturnType<typeof compareProgramCopies>
  const [preview, setPreview] = useState<Comparison & {
    revision?: number
    editions?: { revision: number }[]
    selected: string
    compare(selected: string): Comparison
    choices: Map<string, CopyComparison>
  }>()
  const form = useRef<HTMLFormElement>(null)
  const compared = !!preview
  useEffect(() => {
    if (compared) form.current?.nextElementSibling?.scrollIntoView?.({ block: 'nearest' })
  }, [compared])
  if (!open) return <button type="button" disabled={disabled} onClick={() => setOpen(true)}>合回独立网页改动</button>
  const rows = preview?.comparisons.map(row => {
    const choice = preview.choices.get(row.path)
    if (!choice) return row
    // Changing the source edition must not reselect a file. A conflict
    // resolution only belongs to the same exported and local sources.
    if (choice.initial === row.initial && choice.before === row.before) return choice
    return choice.selected ? row : { ...row, selected: false }
  }) ?? []
  const notices: string[] = []
  const edits = resolvedCopyEdits(rows, notices)
  const unresolved = rows.some(row => row.selected && row.plan.conflicts.some(item => item.resolution === null))
  const update = (index: number, change: Partial<typeof rows[number]>) => {
    if (!preview) return
    const row = { ...rows[index], ...change }
    setPreview({ ...preview, choices: new Map(preview.choices).set(row.path, row) })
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
    <p>选择外部改后的文件。本机会查找这份工程的取出稿。若改自其他版本，可选择当时取出的文件。
      {!batch && '可直接选择取出时的 ZIP，无需解压。'}
      {batch && (members ? '有取出稿时，自动勾选能从代码导入路径确定的新增依赖，其他新增文件可手动勾选。改名时勾选新文件，并选择移除旧文件。回件缺少的文件默认保留，二进制资源不变。' : '单页工程只合回入口 ' + entry + '。')}</p>
    <form ref={form} key={path} onSubmit={event => {
      event.preventDefault()
      const inputs = event.currentTarget.elements
      void run(async () => {
        setPreview(undefined)
        const selected = (name: string) => (inputs.namedItem(name) as HTMLInputElement).files?.[0]
        const base = selected('base'), incoming = selected('incoming')
        if (!incoming) throw new Error('请选择外部改后的文件。')
        const returned = programCopyFiles(entry, path, new Uint8Array(await incoming.arrayBuffer()))
        const { read, records, origin, projected } = current()
        const original = base ? { files: await exportedBase(entry, path, base), revision: undefined, editions: undefined }
          : await programCopyBase(origin(), returned, protectedPath)
        const { editions, revision } = original ?? {}
        // A portable view of today's entry filters software-generated differences.
        // It is never evidence of what the other author received.
        const display = !original && returned.has(entry) ? (await projected(html))[entry] : undefined
        const compare = (selected: string) => compareProgramCopies(entry, members, path,
          selected && editions ? editions[Number(selected)].files : original?.files, returned, read, protectedPath, records, display)
        setPreview({ ...compare(''), revision, editions, compare, selected: '', choices: new Map() })
      })
    }}>
      {(['incoming', 'base'] as const).map(name => <label key={name}>
        {name === 'base' ? '取出时的 ' : '外部改后的 '}{batch ? 'ZIP' : html ? 'HTML' : path}
        <input type="file" name={name} accept={name === 'base' && accept && !batch ? accept + ',.zip' : accept} required={name === 'incoming'} onChange={() => { setPreview(undefined); setIssue('') }} />
      </label>)}
      <button type="submit">对比改动</button>
    </form>
    {preview && <div>
      {preview.revision !== undefined && <p>已对比本机记录的第 {preview.revision} 版取出稿。</p>}
      {preview.editions && (preview.editions.length ? <label>改动基于
        <select aria-label="取出版本" value={preview.selected} onChange={event => {
          const selected = event.target.value
          try {
            setPreview({ ...preview, ...preview.compare(selected), selected })
            setIssue('')
          } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
        }}>
          <option value="">仅比较各版相同的文件</option>
          {preview.editions.map(({ revision }, i) =>
            <option key={i} value={i}>第 {revision} 版{i === 0 ? '（最近取出）' : ''}</option>)}
        </select>
      </label> : <p>本机只保留了各版相同的文件。若要合回其他文件，请补选取出稿。</p>)}
      {[...preview.notices, ...notices].map((message, i) => <p key={i} role="alert">{message}</p>)}
      {rows.map((row, index) => <div key={row.path}>
        {batch && <label><input type="checkbox" checked={row.selected} onChange={e => update(index, { selected: e.target.checked })} />
          {row.remove && '移除 '}{row.path}{row.before === undefined && '（新增）'}</label>}
        {row.remove && row.before !== row.initial && <p role="alert">工程中的「{row.path}」在取出后有改动。勾选移除会连同这些改动一起移除。</p>}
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
      {!unresolved && (!edits.length ? <p>{rows.length && !rows.some(row => row.selected) ? '请选择要合回的文件。'
        : preview.notices.length || notices.length ? '当前没有可直接合回的改动。' : '当前工程无需更改。'}</p> :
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
