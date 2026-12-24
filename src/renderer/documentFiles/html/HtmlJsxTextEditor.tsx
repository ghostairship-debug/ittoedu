import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useMemo, useState } from 'react'
import { readHtmlAuthoringRecords } from '../../../shared/html/htmlAuthoringRecords'
import { mapJsxTextEdit } from '../../../shared/html/v2/directEditFacade'
import type { HtmlJsxText, HtmlPreviewLease, HtmlPreviewRequest } from '../../../shared/workbench/htmlPreview'
import { captureSelection, workbenchSelection } from '../../workbench/SelectionContextController'
import { commitHtmlSource } from './commitHtmlSource'
import type { HtmlTargetReport } from './htmlPreviewController'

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

/** Keep the invocation and its default in a single author-file transaction. */
export function updateJsxCall(location: HtmlJsxText, value?: string) {
  const call = location.callEdit!
  let source = location.source, from = call.from
  const text = value === undefined ? '' : ' ' + call.property + '={' + JSON.stringify(value) + '}'
  if (!text && source[from - 1] === ' ') from--
  source = source.slice(0, from) + text + source.slice(call.to)
  for (const edit of [...call.prepare].sort((a, b) => b.from - a.from)) {
    const shift = edit.from < call.from ? 0 : text.length
    source = source.slice(0, edit.from + shift) + edit.text + source.slice(edit.to + shift)
    if (edit.from < call.from) from += edit.text.length - (edit.to - edit.from)
  }
  return { source, from, to: from + text.length }
}

/** A double click can edit only an individual invocation. Shared declarations
 * still need the separate source editor's explicit scope choice. */
export async function editInlineViteText(lease: HtmlPreviewLease, report: HtmlTargetReport, value: string) {
  const call = report.jsxCall, tag = report.domPath.at(-1)?.name
  if (!call || !tag) return
  const location = await window.desktopAPI.workspaceFiles!({ type: 'html-preview.jsx-text',
    leaseId: lease.leaseId, loadId: lease.loadId, call, tag, value: report.rawText })
  if (!location?.callEdit && !location?.directCall) return
  const owner = await window.desktopAPI.documents!.open(location.path)
  if (owner.binding.kind !== 'file' || owner.binding.path !== location.path || owner.model.kind !== 'text'
      || mapJsxTextEdit(owner.model.source, location).status !== 'mapped') return
  const source = location.callEdit ? updateJsxCall(location, value).source : replaceJsxText(location, value)
  const revision = await commitHtmlSource(owner, source)
  return { path: location.path, name: location.name, documentId: owner.documentId, epoch: owner.epoch, revision }
}

export function HtmlJsxTextEditor({ lease, call, tag, original, openDocument, entry }: {
  lease: HtmlPreviewLease; call: Call; tag: string; original: string; entry: string; localEditable: boolean
  openDocument(path: string, appliedText?: string): Promise<void>
}) {
  const [location, setLocation] = useState<HtmlJsxText | null>()
  const [value, setValue] = useState(original)
  const [issue, setIssue] = useState('')
  const [applying, setApplying] = useState(false)
  const itemKey = call.reactKey ?? call.vueKey
  const mapping = location === undefined ? undefined : mapJsxTextEdit(location?.source ?? '', location, itemKey)
  const local = useMemo(() => Object.values(readHtmlAuthoringRecords(entry)).filter(record =>
    record.kind === 'text' && record.binding.baseline === original), [entry, original])
  useEffect(() => {
    let active = true
    const { leaseId, loadId } = lease
    void window.desktopAPI.workspaceFiles!({ type: 'html-preview.jsx-text', leaseId, loadId, call, tag, value: original })
      .then(result => { if (active) setLocation(result) })
      .catch(error => { if (active) setIssue(error instanceof Error ? error.message : String(error)) })
    return () => { active = false }
  }, [lease, call.url, call.line, call.column, call.child, call.count, call.reactKey, call.vueKey, call.directReturn,
    call.owner?.url, call.owner?.line, call.owner?.column, tag, original])

  const open = async (action: 'apply' | 'reference' | 'local' | 'inherit') => {
    if (!location || applying || mapping?.status !== 'mapped') return
    setApplying(true); setIssue('')
    try {
      const snapshot = await window.desktopAPI.documents!.open(location.path)
      if (snapshot.binding.kind !== 'file' || snapshot.binding.path !== location.path || snapshot.model.kind !== 'text')
        throw new Error('源码与画面已不同。请保留输入，刷新当前稿后再改。')
      const current = mapJsxTextEdit(snapshot.model.source, location, itemKey)
      if (current.status === 'rejected') throw new Error(current.reason)
      const localEdit = action === 'local' || action === 'inherit'
        ? updateJsxCall(location, action === 'local' ? value : undefined) : undefined
      const source = localEdit?.source ?? (action === 'apply' ? replaceJsxText(location, value) : location.source)
      const { from, to } = localEdit ?? location
      if (action !== 'reference') await commitHtmlSource(snapshot, source)
      else {
        const capture = captureSelection(snapshot, [{ kind: 'markdown-range', from, to }], location.name + ' · 第 ' + location.line + ' 行', source)
        await workbenchSelection.addToDraft({ ...capture, restrictToSelection: true })
      }
      await openDocument(location.path, action === 'reference' ? undefined : action === 'inherit' ? location.callEdit?.fallback : value)
      revealSource(snapshot.documentId, snapshot.epoch, source, from, localEdit ? to : to + source.length - location.source.length)
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setApplying(false) }
  }
  return <div className="html-preview-extra-style html-preview-jsx-text">
    {location && mapping?.status === 'mapped' ? <>
      <strong>{mapping.level} · {location.name} · 第 {location.line} 行</strong>
      <code dir="ltr">{location.source.slice(Math.max(0, location.from - 32), location.from)}
        <mark>{location.source.slice(location.from, location.to)}</mark>{location.source.slice(location.to, location.to + 28)}</code>
      <span>{location.declaration ?? (location.callEdit
        ? '改默认文案会更新所有沿用默认值的调用。' : '所有使用这段源码的实例都会更新。')}</span>
      {local.length > 0 && <strong>旧网页里有相同原文的局部修改。请核对原有文字、位置和样式。</strong>}
      <textarea aria-label="源码中的文字" rows={2} value={value} disabled={applying} onChange={e => setValue(e.target.value)} />
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" disabled={applying || original === value} onClick={() => void open('apply')}>
          {location.callEdit && location.callEdit.fallback === undefined ? '改默认文案' : '改到源码并打开'}</button>
        {location.callEdit && (location.callEdit.fallback === undefined
          ? <button type="button" disabled={applying || original === value} onClick={() => void open('local')}>
              只改第{location.callEdit.line}行调用</button>
          : <button type="button" disabled={applying || original !== value} onClick={() => void open('inherit')}
              title={location.callEdit.fallback}>恢复默认文案</button>)}
        <button type="button" disabled={applying || original !== value} onClick={() => void open('reference')}
          title="打开源文件并把选中的源码加入助手草稿，填写要求后再发送">选中源码加入对话</button>
      </div>
      <span>在源码标签撤销或保存。返回网页后点“{lease.development?.currentDraft ? '刷新当前稿' : '预览当前稿'}”查看，页面互动将重置。</span>
    </> : mapping?.status === 'rejected' ? <span>L3 · {mapping.reason}请打开项目源码修改，或请助手整理后重新定位。</span>
      : !issue && <span>正在定位源文字…</span>}
    <DismissibleError message={issue} />
  </div>
}
