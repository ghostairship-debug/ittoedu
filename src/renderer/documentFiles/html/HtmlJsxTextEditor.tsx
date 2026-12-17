import { useEffect, useMemo, useState } from 'react'
import { readHtmlAuthoringRecords } from '../../../shared/html/htmlAuthoringRecords'
import type { HtmlJsxText, HtmlPreviewLease, HtmlPreviewRequest } from '../../../shared/workbench/htmlPreview'
import { commitHtmlSource } from './commitHtmlSource'

type Call = Extract<HtmlPreviewRequest, { type: 'html-preview.jsx-text' }>['call']

export function replaceJsxText({ source, from, to, expression }: HtmlJsxText, value: string) {
  // Preserve natural JSX where possible. A string expression also preserves
  // leading/trailing whitespace, line breaks and braces as literal text.
  const text = expression ? JSON.stringify(value)
    : !value || value.trim() !== value || /[{}<>&\r\n\t]/.test(value) ? '{' + JSON.stringify(value) + '}' : value
  return source.slice(0, from) + text + source.slice(to)
}

export function HtmlJsxTextEditor({ lease, call, tag, original, openDocument, entry }: {
  lease: HtmlPreviewLease; call: Call; tag: string; original: string; entry: string
  openDocument(path: string): Promise<void>
}) {
  const [location, setLocation] = useState<HtmlJsxText | null>()
  const [value, setValue] = useState(original)
  const [issue, setIssue] = useState('')
  const [applying, setApplying] = useState(false)
  const hasLocalEdits = useMemo(() => Object.values(readHtmlAuthoringRecords(entry)).some(record =>
    record.kind === 'text' && record.binding.baseline === original), [entry, original])
  useEffect(() => {
    let active = true
    const { leaseId, loadId } = lease
    void window.desktopAPI.workspaceFiles!({ type: 'html-preview.jsx-text', leaseId, loadId, call, tag, value: original })
      .then(result => { if (active) setLocation(result) })
      .catch(error => { if (active) setIssue(error instanceof Error ? error.message : String(error)) })
    return () => { active = false }
  }, [lease, call.url, call.line, call.column, call.child, call.count, tag, original])

  const apply = async () => {
    if (!location || applying) return
    setApplying(true); setIssue('')
    try {
      const snapshot = await window.desktopAPI.documents!.open(location.path)
      if (snapshot.binding.kind !== 'file' || snapshot.binding.path !== location.path
        || snapshot.model.kind !== 'text' || snapshot.model.source !== location.source)
        throw new Error('源码与画面已不同。请保留输入，刷新当前稿后再改。')
      await commitHtmlSource(snapshot, replaceJsxText(location, value))
      await openDocument(location.path)
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setApplying(false) }
  }
  return <div className="html-preview-extra-style html-preview-jsx-text">
    {location ? <>
      <strong>{location.name} · 第 {location.line} 行</strong>
      <code dir="ltr">{location.source.slice(Math.max(0, location.from - 32), location.from)}
        <mark>{location.source.slice(location.from, location.to)}</mark>{location.source.slice(location.to, location.to + 28)}</code>
      <span>所有使用这段源码的实例都会更新。只改当前这一处可双击文字。</span>
      {hasLocalEdits && <strong>网页里有相同原文的局部修改。更新共享文字后，相关改字、位置或样式可能失效。</strong>}
      <textarea aria-label="源码中的文字" rows={2} value={value} disabled={applying} onChange={e => setValue(e.target.value)} />
      <button type="button" disabled={applying || original === value} onClick={() => void apply()}>改到源码并打开</button>
      <span>在源码标签撤销或保存。返回网页后点“{lease.development?.currentDraft ? '刷新当前稿' : '预览当前稿'}”查看，页面互动将重置。</span>
    </> : location === null ? <span>没有定位到可直接修改的 JSX 文字。可双击局部改字，或打开项目文件修改程序。</span>
      : !issue && <span>正在定位 JSX 文字…</span>}
    {issue && <span role="alert">{issue}</span>}
  </div>
}
