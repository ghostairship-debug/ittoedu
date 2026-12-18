import { useEffect, useMemo, useState } from 'react'
import { readHtmlAuthoringRecords } from '../../../shared/html/htmlAuthoringRecords'
import type { HtmlJsxText, HtmlPreviewLease, HtmlPreviewRequest } from '../../../shared/workbench/htmlPreview'
import { captureSelection, workbenchSelection } from '../../workbench/SelectionContextController'
import { commitHtmlSource } from './commitHtmlSource'

type Call = Extract<HtmlPreviewRequest, { type: 'html-preview.jsx-text' }>['call']

// A newly opened source tab mounts its editor after the open request returns.
// Reveal the exact range once, unless the author has already moved on.
function revealSource(documentId: string, epoch: string, source: string, from: number, to: number) {
  const stop = new AbortController()
  const reveal = () => {
    const view = workbenchSelection.targetView(documentId)
    if (!view) return
    unsubscribe()
    void workbenchSelection.prepare(documentId).then(current => {
      if (stop.signal.aborted || current.epoch !== epoch || current.model.kind !== 'text'
        || current.model.source !== source || view !== workbenchSelection.targetView(documentId)) return
      view.select({ kind: 'markdown-range', from, to })
    }).catch(() => { /* The tab was closed before its selection mounted. */ }).finally(() => stop.abort())
  }
  const unsubscribe = workbenchSelection.subscribe(reveal)
  stop.signal.addEventListener('abort', unsubscribe)
  for (const event of ['pointerdown', 'keydown']) window.addEventListener(event, () => stop.abort(), { signal: stop.signal, capture: true })
  reveal()
}

export function replaceJsxText({ source, from, to, expression, vueTemplate, name, jsxAttribute }: HtmlJsxText, value: string) {
  if (vueTemplate || name.endsWith('.vue')) {
    // Do not treat pasted template delimiters as Vue code, or let </script> end an SFC block.
    const literal = JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('&', '\\u0026').replaceAll('}', '\\u007d')
    const text = expression ? literal
      : !value || value.trim() !== value || /[\r\n\t]|  /.test(value) ? '{{ ' + literal + ' }}'
        : value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('{', '&#123;')
    return source.slice(0, from) + text + source.slice(to)
  }
  // Preserve natural JSX where possible. A string expression also preserves
  // leading/trailing whitespace, line breaks and braces as literal text.
  const text = jsxAttribute ? '{' + JSON.stringify(value) + '}' : expression ? JSON.stringify(value)
    : !value || value.trim() !== value || /[{}<>&\r\n\t]/.test(value) ? '{' + JSON.stringify(value) + '}' : value
  return source.slice(0, from) + text + source.slice(to)
}

export function HtmlJsxTextEditor({ lease, call, tag, original, openDocument, entry, localEditable }: {
  lease: HtmlPreviewLease; call: Call; tag: string; original: string; entry: string; localEditable: boolean
  openDocument(path: string, appliedText?: string): Promise<void>
}) {
  const [location, setLocation] = useState<HtmlJsxText | null>()
  const [value, setValue] = useState(original)
  const [issue, setIssue] = useState('')
  const [applying, setApplying] = useState(false)
  const local = useMemo(() => Object.values(readHtmlAuthoringRecords(entry)).filter(record =>
    record.kind === 'text' && record.binding.baseline === original), [entry, original])
  useEffect(() => {
    let active = true
    const { leaseId, loadId } = lease
    void window.desktopAPI.workspaceFiles!({ type: 'html-preview.jsx-text', leaseId, loadId, call, tag, value: original })
      .then(result => { if (active) setLocation(result) })
      .catch(error => { if (active) setIssue(error instanceof Error ? error.message : String(error)) })
    return () => { active = false }
  }, [lease, call.url, call.line, call.column, call.child, call.count, call.reactKey, call.vueKey,
    call.owner?.url, call.owner?.line, call.owner?.column, tag, original])

  const open = async (action: 'apply' | 'reference') => {
    if (!location || applying) return
    setApplying(true); setIssue('')
    try {
      const snapshot = await window.desktopAPI.documents!.open(location.path)
      if (snapshot.binding.kind !== 'file' || snapshot.binding.path !== location.path
        || snapshot.model.kind !== 'text' || snapshot.model.source !== location.source)
        throw new Error('源码与画面已不同。请保留输入，刷新当前稿后再改。')
      const { from, to } = location
      const source = action === 'apply' ? replaceJsxText(location, value) : location.source
      if (action === 'apply') await commitHtmlSource(snapshot, source)
      else {
        const capture = captureSelection(snapshot, [{ kind: 'markdown-range', from, to }], location.name + ' · 第 ' + location.line + ' 行', source)
        await workbenchSelection.addToDraft({ ...capture, restrictToSelection: true })
      }
      await openDocument(location.path, action === 'apply' ? value : undefined)
      revealSource(snapshot.documentId, snapshot.epoch, source, from, to + source.length - location.source.length)
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setApplying(false) }
  }
  return <div className="html-preview-extra-style html-preview-jsx-text">
    {location ? <>
      <strong>{location.name} · 第 {location.line} 行</strong>
      <code dir="ltr">{location.source.slice(Math.max(0, location.from - 32), location.from)}
        <mark>{location.source.slice(location.from, location.to)}</mark>{location.source.slice(location.to, location.to + 28)}</code>
      <span>{location.declaration ?? '所有使用这段源码的实例都会更新。'}{localEditable && '只改当前这一处可双击文字。'}</span>
      {local.some(record => !record.binding.jsxLiteral)
        ? <strong>网页里有相同原文的局部修改。更新后，相关改字、位置或样式可能失效。</strong>
        : local.length > 0 && <span>有唯一标识的列表项会保留单独改过的文字和位置。</span>}
      <textarea aria-label="源码中的文字" rows={2} value={value} disabled={applying} onChange={e => setValue(e.target.value)} />
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" disabled={applying || original === value} onClick={() => void open('apply')}>改到源码并打开</button>
        <button type="button" disabled={applying || original !== value} onClick={() => void open('reference')}
          title="打开源文件并把选中的源码加入助手草稿，填写要求后再发送">选中源码加入对话</button>
      </div>
      <span>在源码标签撤销或保存。返回网页后点“{lease.development?.currentDraft ? '刷新当前稿' : '预览当前稿'}”查看，页面互动将重置。</span>
    </> : location === null ? <span>没有定位到可直接修改的源文字。{localEditable && '可双击局部改字，或'}打开项目文件修改程序。</span>
      : !issue && <span>正在定位源文字…</span>}
    {issue && <span role="alert">{issue}</span>}
  </div>
}
