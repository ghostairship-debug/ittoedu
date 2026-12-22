import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, Check, Code2, Link2, MousePointer2, Play, RotateCcw } from 'lucide-react'
import { stageReading } from './GlxBindingsHtml'
import type { GlxBindingSeed } from './GlxBindingsDialog'
import { replacePageCopy } from '../../shared/html/pageCopy'
import { renderDocumentMath } from '../../shared/document/render'
import { inspectHtmlSource, styleRules, type HtmlSourceStyleRule } from '../../shared/html/htmlSourceStructure'
import { inspectProgramRoutes, applyProgramRouteEdit } from '../../shared/html/programRoutes'
import { bytesToDataUrl } from '../export/base64'
import { cssField, cssTargets, editorHit, elementAt, fieldAt, formulaFields, listFieldsAt, moveHit, replaceHitImage, styleField, type EditorHit, type Field } from './glxSourceEditing'
import './GlxSourceEditor.css'
import { GlxResizeHandle } from './GlxResizeHandle'
import { GlxRecordActions } from './GlxRecordActions'
import type { Thumbnail } from './glxRepresentative'

type Point = { x: number; y: number; width?: number; height?: number }
type SourceRange = { from: number; to: number }
interface Props {
  path: string
  source: string
  sourceRange?: SourceRange
  revision: number
  previewUrl?: string
  liveHost?: HTMLDivElement
  onPlaying?(playing: boolean): void
  size?: {width: number; height: number}
  point?: Point
  onOrganize?(target?: { text: string; location: string }): Promise<void>
  onBindings?(seed: GlxBindingSeed): void
  thumbnail?: Thumbnail
  onThumbnail?(value: Thumbnail | null): Promise<void>
  onClose(): void
  onDirtyChange(dirty: boolean): void
  onCommit(source: string, expectedRevision: number): Promise<void>
}
export interface GlxSourceEditorHandle { flush(): Promise<boolean> }
type Selection = { field: Field; label: string; value: string; rule?: HtmlSourceStyleRule }
const message = (error: unknown) => error instanceof Error ? error.message : '修改未提交，输入已保留。'

// Source locations use the original UTF-16 offsets. Textareas expose LF even
// when the original file uses CRLF. Only convert the selection, not the file.
function revealRange(area: HTMLTextAreaElement, source: string, { from, to }: SourceRange) {
  const before = source.slice(0, from).replace(/\r\n?/g, '\n')
  area.setSelectionRange(before.length, before.length + source.slice(from, to).replace(/\r\n/g, '\n').length)
  if (!area.clientHeight) return
  const line = before.split('\n'), style = getComputedStyle(area)
  const top = (line.length - 1) * parseFloat(style.lineHeight)
  // Measure the actual text including tabs, CJK and fallback fonts. Character
  // counts alone can easily place a hit outside a narrow, unwrapped pane.
  const probe = document.createElement('span')
  probe.className = 'glx-source-measure'
  probe.textContent = line.at(-1)!
  area.parentElement!.append(probe)
  const left = probe.getBoundingClientRect().width
  probe.remove()
  area.scrollTop = Math.max(0, top - area.clientHeight / 3)
  area.scrollLeft = Math.max(0, left - area.clientWidth / 4)
}

function focusInPanel(area: HTMLTextAreaElement) {
  area.focus({ preventScroll: true })
  const panel = area.closest('.glx-source-panel')
  if (!panel) return
  const box = area.getBoundingClientRect(), edge = panel.getBoundingClientRect()
  if (box.top < edge.top || box.height > edge.height) panel.scrollTop += box.top - edge.top - 6
  else if (box.bottom > edge.bottom) panel.scrollTop += box.bottom - edge.bottom + 6
}

export const GlxSourceEditor = forwardRef<GlxSourceEditorHandle, Props>(function GlxSourceEditor(
  { source, sourceRange, revision, path, previewUrl, liveHost, onPlaying, size, point, onClose, onDirtyChange, onCommit, onOrganize, onBindings,
    thumbnail, onThumbnail }, ref) {
  const html = /\.html?$/i.test(path), css = /\.css$/i.test(path)
  const hasPreview = html && !!(previewUrl || liveHost)
  const frame = useRef<HTMLIFrameElement>(null), stage = useRef<HTMLDivElement>(null)
  const sharedSlot = useRef<HTMLDivElement>(null)
  const code = useRef<HTMLTextAreaElement>(null), input = useRef<HTMLTextAreaElement>(null)
  const gutter = useRef<HTMLPreElement>(null)
  const [expanded, expand] = useState(true)
  const codeOpen = expanded || !hasPreview
  const [jump, setJump] = useState<{ range?: SourceRange; focus: 'code' | 'input' | 'none' }>()
  const [scale, setScale] = useState(1)
  const [base, setBase] = useState({ source, revision, path })
  const [draft, setDraft] = useState(source), [selection, setSelection] = useState<Selection>()
  const [hit, setHit] = useState<EditorHit & { row?: ReturnType<typeof listFieldsAt> }>(), [playing, setPlaying] = useState(false)
  const [issue, setIssue] = useState(''), [busy, setBusy] = useState(false)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [pageIndex, setPageIndex] = useState(0)
  const previewIndex = useRef<number | null>(null)
  const composing = useRef(false)
  const request = useRef(0), pending = useRef<Promise<boolean> | null>(null)
  const submitted = useRef<string | undefined>(undefined)
  const initialPick = useRef(!sourceRange && point && point.x >= 0 && point.y >= 0 ? point : undefined)
  const drag = useRef<{ x: number; y: number; request: number; pointer: number } | null>(null)
  const width = size?.width || point?.width || 1280, height = size?.height || point?.height || 720
  const tree = useMemo(() => html ? inspectHtmlSource(base.source) : undefined, [html, base.source])
  const program = useMemo(() => html ? inspectProgramRoutes(base.source)
    : /\.[cm]?js$/i.test(path) ? inspectProgramRoutes(base.source, 'module') : undefined, [html, path, base.source])
  const page = program ? Math.min(pageIndex, program.pages.length - 1) : 0
  const formulas = useMemo(() => html ? formulaFields(base.source) : [], [html, base.source])
  const rules = useMemo(() => tree?.rules ?? (css ? styleRules(base.source) : []), [tree, css, base.source])
  const targets = useMemo(() => selection?.rule ? cssTargets(selection.rule) : [], [selection?.rule])
  const edit = useMemo(() => {
    if (!selection || selection.value === selection.field.value) return { source: draft }
    try { return { source: selection.field.replace(selection.value) } }
    catch (error) { return { source: draft, error: message(error) } }
  }, [draft, selection])
  const dirty = edit.source !== base.source || !!edit.error
  const stale = base.path !== path || base.revision !== revision && source !== base.source
  const preview = useMemo(() => {
    if (selection?.field.display === undefined || edit.error) return
    try { return renderDocumentMath(selection.value, selection.field.display) } catch { return }
  }, [selection, edit.error])
  const reset = () => {
    request.current++
    drag.current = null
    setOffset({ x: 0, y: 0 })
    setHit(undefined)
    setSelection(undefined)
    setDraft(source)
    setBase({ source, revision, path })
    setIssue('')
  }
  useLayoutEffect(() => {
    if (source === base.source && path === base.path) {
      if (revision !== base.revision) setBase({ source, revision, path })
    } else if (source === submitted.current || !dirty) reset()
  }, [source, revision, path])
  useLayoutEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  // Main can ask to preserve the draft again before React has published
  // the accepted source. Reuse that receipt until the editor catches up.
  useLayoutEffect(() => {
    if (!busy && submitted.current === undefined) pending.current = null
  })

  const commit = (next: string): Promise<boolean> => {
    if (composing.current) {
      setIssue('请先完成输入法选字，再应用修改。')
      return Promise.resolve(false)
    }
    if (pending.current) return pending.current
    if (stale || edit.error) return Promise.resolve(false)
    if (next === base.source) return Promise.resolve(true)
    setBusy(true)
    setIssue('')
    submitted.current = next
    const result = Promise.resolve().then(() => onCommit(next, base.revision)).then(() => {
      setDraft(next)
      setBase(current => current.source === next ? current : { source: next, revision: base.revision, path })
      setSelection(undefined)
      setHit(undefined)
      setOffset({ x: 0, y: 0 })
      // The tab can finish a close/save check before React runs layout effects.
      onDirtyChange(false)
      return true
    }, error => { pending.current = null; setIssue(message(error)); return false })
      .finally(() => { submitted.current = undefined; setBusy(false) })
    pending.current = result
    return result
  }
  const flush = () => commit(edit.source)
  useImperativeHandle(ref, () => ({ flush }))
  const showPage = (index: number) => {
    if (program?.previewFunction) frame.current?.contentWindow?.postMessage({ type: 'glx.edit.page', index }, '*')
  }
  const reorder = async (to: number) => {
    if (!program || program.orderIssue || to === page || busy || dirty) return
    const ids = program.pages.map(row => row.id)
    ids.splice(to, 0, ids.splice(page, 1)[0]!)
    const next = applyProgramRouteEdit(base.source, { kind: 'order', ids }, html ? 'html' : 'module')
    if (!next) { setIssue('内页来源已改变，请核对当前稿的页序。'); return }
    setDraft(next)
    setSelection(undefined)
    const prior = previewIndex.current
    previewIndex.current = to
    if (await commit(next)) setPageIndex(to)
    else previewIndex.current = prior
  }
  const select = (field: Field, label: string, focus = true, rule?: HtmlSourceStyleRule) => {
    setSelection({ field, label, value: field.value, rule })
    setIssue('')
    setJump({ range: { from: field.from, to: field.to }, focus: focus ? 'input' : 'none' })
  }
  // Each explicit search activation supplies a fresh range. Editing, saving
  // and other renders must never pull focus back to an earlier search hit.
  useLayoutEffect(() => {
    if (!sourceRange) return
    const { from, to } = sourceRange
    if (dirty || stale || from < 0 || to < from || to > source.length) {
      setIssue('当前稿已改变，请重新查找。')
      return
    }
    request.current++
    initialPick.current = undefined
    setSelection(undefined)
    setHit(undefined)
    setIssue('')
    expand(true)
    setJump({ range: sourceRange, focus: 'code' })
  }, [sourceRange])
  useLayoutEffect(() => {
    if (!jump || !code.current) return
    if (jump.focus === 'code') focusInPanel(code.current)
    if (jump.range) revealRange(code.current, edit.source, jump.range)
    if (jump.focus === 'input' && input.current) {
      focusInPanel(input.current)
      input.current.select()
    }
  }, [jump])
  // An unplaced file gets its preview asynchronously. If it arrives after a
  // search, keep the selection in view as the full-width source pane shrinks.
  useLayoutEffect(() => {
    const area = code.current
    if (hasPreview && area && document.activeElement === area && area.selectionStart !== area.selectionEnd)
      revealRange(area, area.value, { from: area.selectionStart, to: area.selectionEnd })
  }, [hasPreview])
  const locateSelection = () => {
    expand(true)
    const field = selection?.field
    setJump({ focus: 'code', range: field && { from: field.from, to: field.to + edit.source.length - base.source.length } })
  }
  // Render only the visible line numbers, even for large author programs.
  const lineCount = useMemo(() => {
    let count = 1
    for (let i = 0; i < edit.source.length; ++i)
      if (edit.source[i] === '\n' || edit.source[i] === '\r' && edit.source[i + 1] !== '\n') count++
    return count
  }, [edit.source])
  const syncGutter = () => {
    const area = code.current, numbers = gutter.current
    if (!area || !numbers || !area.clientHeight) return
    const height = parseFloat(getComputedStyle(area).lineHeight)
    const first = Math.floor(area.scrollTop / height)
    const visible = Math.min(lineCount - first, Math.ceil(area.clientHeight / height) + 1)
    numbers.textContent = Array.from({ length: visible }, (_, i) => String(first + i + 1)).join('\n')
    numbers.style.transform = 'translateY(' + (first * height - area.scrollTop) + 'px)'
  }
  useLayoutEffect(() => {
    if (!codeOpen || !code.current) return
    syncGutter()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(syncGutter)
    observer.observe(code.current)
    return () => observer.disconnect()
  }, [codeOpen, lineCount])

  useLayoutEffect(() => {
    const box = stage.current
    if (!box) return
    const fit = () => {
      const scale = Math.min(box.clientWidth / width, box.clientHeight / height)
      if (scale > 0) setScale(scale)
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const resize = new ResizeObserver(fit)
    resize.observe(box)
    return () => resize.disconnect()
  }, [width, height, previewUrl, html, liveHost])

  // Chromium's state-preserving move keeps the exact same browsing context and
  // the original React owner. Returning to the canvas must not re-run the app.
  useLayoutEffect(() => {
    const slot = sharedSlot.current
    const parent = liveHost?.parentElement
    const child = liveHost?.querySelector('iframe')
    if (!slot || !parent || !child || !liveHost) return
    const oldTitle = child.title
    slot.moveBefore(liveHost, null)
    // Explicit restart and structural source edits can replace just the iframe.
    const bind = () => {
      frame.current = liveHost.querySelector('iframe')
      if (frame.current) frame.current.title = '原件画面'
    }
    bind()
    const observer = new MutationObserver(bind)
    observer.observe(liveHost, { childList: true, subtree: true })
    const first = initialPick.current
    initialPick.current = undefined
    if (first) pick(first.x, first.y)
    return () => {
      observer.disconnect()
      if (parent.isConnected && liveHost.parentElement === slot) parent.moveBefore(liveHost, null)
      if (frame.current) frame.current.title = oldTitle
      frame.current = null
    }
  }, [liveHost])

  const pick = (x: number, y: number) => {
    if (frame.current?.matches('[data-stale=true],[data-syncing=true]') || liveHost?.dataset.awaiting) {
      setIssue('当前画面尚未同步，请更新后再点选。')
      return ++request.current
    }
    const id = ++request.current
    frame.current?.contentWindow?.postMessage({ type: 'glx.edit.activate', request: id, x, y }, '*')
    return id
  }
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (!tree || !frame.current || event.source !== frame.current.contentWindow || event.data?.type !== 'glx.edit.hit'
        || event.data.request !== request.current || dirty || busy || playing) return
      const parsed = editorHit.safeParse(event.data)
      if (!parsed.success) return
      const next = parsed.data
      if (next.path.at(-1)?.name === 'img' && next.imageIndex === undefined) {
        setHit(undefined)
        setSelection(undefined)
        setIssue('这张图片没有唯一的原图位置，请在右侧源码中修改生成图片的代码。')
        return
      }
      const row = listFieldsAt(base.source, next)
      setHit({ ...next, row })
      if (next.pageIndex !== undefined && next.pageIndex >= 0) {
        previewIndex.current = next.pageIndex
        setPageIndex(next.pageIndex)
      }
      try {
        const field = row ? row.text : fieldAt(base.source, tree, next, formulas)
        const style = !row && styleField(base.source, tree, next)
        if (field) select(field, field.display === undefined ? '选中文字' : '公式 LaTeX')
        else if (row?.styles.size) {
          setSelection(undefined)
          setIssue(next.text ? '这处文字无法单独定位。仍可修改列表项样式。' : '')
        }
        else if (style) {
          select(style, '行内 CSS', false)
          if (next.text || next.latex) {
            const content = next.latex ? '公式' : '文字'
            setIssue(`无法唯一定位这处${content}的源码。仍可编辑样式，请在右侧源码中修改${content}。`)
          }
        } else { setSelection(undefined); setIssue('无法唯一定位这处内容，请在右侧源码中修改。') }
      } catch (error) { setIssue(message(error)) }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [tree, base.source, dirty, formulas, busy, playing])
  const row = hit?.row
  const style = !row && tree && hit && styleField(base.source, tree, hit)
  const swapRow = (swap: () => string) => {
    const next = swap()
    setDraft(next)
    setSelection(undefined)
    void commit(next)
  }
  const replaceImage = async () => {
    if (!hit || !tree) return
    setBusy(true)
    setIssue('')
    try {
      const asset = await window.desktopAPI.selectImage()
      if (!asset || request.current !== hit.request || !stage.current || stage.current.closest('[hidden]')) return
      const next = replaceHitImage(base.source, tree, hit, bytesToDataUrl(Uint8Array.from(asset.bytes), asset.mimeType))
      setDraft(next)
      setSelection(undefined)
      await commit(next)
    } catch (error) { setIssue(message(error)) }
    finally { setBusy(false) }
  }
  const label = hit?.box.at(-1)
  function bindPickedText() {
    if (!tree || !hit || !selection || !onBindings) return
    const node = elementAt(tree, hit.path)
    if (!node?.address || node.children.length !== 1 || node.children[0].kind !== 'text'
        || node.children[0].address?.from !== selection.field.from || node.children[0].address?.to !== selection.field.to) {
      setIssue('请选择原件中一段独立文字。程序生成的读数请在其数据来源处联动。')
      return
    }
    try { onBindings(stageReading(path, source, node.address, node.attributes.id)) }
    catch (error) { setIssue(message(error)) }
  }
  const blocked = dirty || busy || stale
  const error = edit.error || (stale && '源文件已在其他地方改变。请复制需要保留的内容，再还原至最新稿。') || issue
  return <section className="glx-source-editor" aria-label="网页与源码"
    onCompositionStart={() => { composing.current = true }}
    onCompositionEnd={() => { composing.current = false }}>
    <div className="glx-source-tools">
      <button disabled={busy} title="返回画布" aria-label="返回画布" onClick={async () => { if (await flush()) onClose() }}><ArrowLeft /><span>返回画布</span></button>
      <strong title={path}>{path}</strong>
      {selection && <button className="glx-source-selected" disabled={busy} title={selection.label + ' · ' + selection.value.slice(0, 100)}
        onClick={() => { if (input.current) focusInPanel(input.current) }}>
        <span>{selection.value.trim().slice(0, 28) || selection.label}</span>
      </button>}
      {html && onBindings && selection?.label === '选中文字' && <button disabled={blocked} type="button"
        title={dirty ? '先应用当前修改' : '查看来源、建立或更换此处的单元格联动'} onClick={bindPickedText}>
        <Link2 /><span>数据联动</span></button>}
      {html && onOrganize && <button disabled={blocked} className="glx-source-organize"
        title={dirty ? '先应用当前修改' : '把整理要求和当前原件引用加入助手草稿，确认后再发送'}
        onClick={async () => {
          try {
            // The observed text and DOM position help identify the user's
            // choice. Neither is a source address or a write instruction.
            const text = hit?.text?.trim()
            const nodes = hit?.path ?? []
            const anchor = nodes.findLastIndex(node => !!node.id)
            const location = nodes.slice(Math.max(0, anchor)).map(node => node.id
              ? `${node.name}#${node.id}` : `${node.name}:nth-child(${node.index + 1})`).join(' > ')
            await onOrganize(text && location ? { text: text.slice(0, 160), location: location.slice(0, 240) } : undefined)
          }
          catch (error) { setIssue(message(error)) }
        }} aria-label="AI 整理源码">AI<span>整理源码</span></button>}
      {hasPreview && <button aria-expanded={codeOpen} aria-label={codeOpen ? '收起源码' : '展开源码'} title={codeOpen ? '收起源码' : '展开源码'}
        onClick={() => codeOpen ? expand(false) : locateSelection()}><Code2 /><span>{codeOpen ? '收起源码' : '展开源码'}</span></button>}
      {hasPreview && <button disabled={blocked} aria-pressed={playing}
        aria-label={playing ? '点选编辑' : '运行交互'} title={playing ? '点选编辑' : '运行交互'} onClick={() => {
        onPlaying?.(!playing); setPlaying(!playing); setHit(undefined); setSelection(undefined); setIssue(''); request.current++
      }}>{playing ? <><MousePointer2 /><span>点选编辑</span></> : <><Play /><span>运行交互</span></>}</button>}
      <button disabled={busy || !dirty} title="还原输入" aria-label="还原输入" onClick={reset}><RotateCcw /><span>还原输入</span></button>
      <button className="glx-source-apply" disabled={busy || !dirty || stale || !!edit.error}
        title={busy ? '正在写入' : '应用修改'} aria-label={busy ? '正在写入' : '应用修改'}
        onClick={() => void flush()}><Check /><span>{busy ? '正在写入' : '应用修改'}</span></button>
    </div>
    {error && <div role="alert" className="glx-source-issue">{error}</div>}
    <div className="glx-source-body" data-source-open={codeOpen}>
      {hasPreview && <div className="glx-source-scene">
        <div ref={stage} className="glx-source-stage">
          <div style={{ width: width * scale, height: height * scale, position: 'relative' }}>
            {liveHost ? <div ref={sharedSlot} className="glx-embedded-frame" style={{ width, height, transform: 'scale(' + scale + ')' }} />
              : <iframe ref={frame} title="原件画面" sandbox="allow-scripts" src={previewUrl}
              style={{ width, height, transform: 'scale(' + scale + ')' }}
              onLoad={() => {
                const point = initialPick.current
                initialPick.current = undefined
                if (point && !dirty && !playing) pick(point.x, point.y)
                else if (previewIndex.current !== null) showPage(previewIndex.current)
              }} />}
            {!playing && <div className="glx-source-pick" data-testid="glx-source-pick"
              onPointerDown={event => {
                if (event.button !== 0 || blocked) return
                const { left, top, width, height } = event.currentTarget.getBoundingClientRect()
                setSelection(undefined); setHit(undefined); setIssue('')
                const id = pick((event.clientX - left) / width, (event.clientY - top) / height)
                drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, request: id }
                event.currentTarget.setPointerCapture(event.pointerId)
              }}
              onPointerMove={event => {
                const start = drag.current
                if (start?.pointer === event.pointerId) setOffset({ x: event.clientX - start.x, y: event.clientY - start.y })
              }}
              onPointerCancel={() => { drag.current = null; setOffset({ x: 0, y: 0 }) }}
              onPointerUp={event => {
                const start = drag.current
                drag.current = null; setOffset({ x: 0, y: 0 })
                if (start?.pointer !== event.pointerId || !tree || blocked) return
                const x = event.clientX - start.x, y = event.clientY - start.y
                if (Math.hypot(x, y) < 3) return
                if (!hit || hit.request !== start.request) { setIssue('尚未定位目标，请点选后重试。'); return }
                try {
                  const next = moveHit(base.source, tree, hit, x / scale, y / scale)
                  setDraft(next); setSelection(undefined); void commit(next)
                } catch (error) { setIssue(message(error)) }
              }}>
              {hit && <div className="glx-source-outline" style={{ left: hit.rect.x * scale + offset.x, top: hit.rect.y * scale + offset.y,
                width: hit.rect.width * scale, height: hit.rect.height * scale }} />}
              {hit && tree && !blocked && !offset.x && !offset.y && <GlxResizeHandle hit={hit} scale={scale} tree={tree}
                source={base.source} onCommit={next => { setDraft(next); setSelection(undefined); void commit(next) }} onError={setIssue} />}
            </div>}
          </div>
        </div>
        {codeOpen && <small>{playing ? '可操作页面中的按钮和交互。' : dirty ? '应用修改后刷新画面。' : '点选文字或公式进行修改，拖动对象可移动，拖动角点等比缩放。'}</small>}
      </div>}
      <div className="glx-source-panel">
        {!codeOpen && !selection && <small>{playing ? '当前正在运行，点击「点选编辑」可继续修改。' : dirty ? '有待应用的修改，可展开源码继续编辑。' : '点选画面中的文字、图片或公式，在这里修改。'}</small>}
        {program && program.pages.length > 1 && <div className="glx-source-order">
          <div>{program.previewFunction ? '程序内页' : '选择调序对象'} · 共 {program.pages.length} 页</div>
          <div className="glx-source-fields">
            <select aria-label="选择程序内页" disabled={blocked} value={page} onChange={event => {
              request.current++
              setHit(undefined)
              setSelection(undefined)
              const index = Number(event.target.value)
              previewIndex.current = index
              setPageIndex(index)
              showPage(index)
            }}>
              {program.pages.map((row, i) => <option key={row.id} value={i}>{i + 1} · {row.title}</option>)}
            </select>
            <button title="上移内页" aria-label="上移内页" disabled={blocked || !!program.orderIssue || page === 0}
              onClick={() => void reorder(page - 1)}><ArrowUp /></button>
            <button title="下移内页" aria-label="下移内页" disabled={blocked || !!program.orderIssue || page === program.pages.length - 1}
              onClick={() => void reorder(page + 1)}><ArrowDown /></button>
            <select aria-label="移至内页位置" value="" disabled={blocked || !!program.orderIssue}
              onChange={event => void reorder(Number(event.target.value))}>
              <option value="" disabled>移至…</option>
              {program.pages.map((row, i) => <option key={row.id} value={i} disabled={page === i}>第 {i + 1} 页</option>)}
            </select>
          </div>
          {program.orderIssue && <small>{program.orderIssue}</small>}
        </div>}
        <GlxRecordActions source={base.source} program={program} page={page} html={html} hit={hit}
          blocked={blocked || playing} thumbnail={thumbnail} onThumbnail={onThumbnail} commit={commit}
          issue={setIssue} onStep={index => { previewIndex.current = index; setPageIndex(index) }}
          locate={range => { expand(true); setJump({ range, focus: 'code' }) }} />
        <div className="glx-source-fields">
          {row && row.styles.size > 0 && <select aria-label="列表项样式" value="" disabled={blocked} onChange={event => {
            const name = event.target.value
            select(row.styles.get(name)!, '列表项 · ' + name)
          }}>
            <option value="" disabled>列表项样式</option>
            {[...row.styles.keys()].map(name => <option key={name} value={name}>{name}</option>)}
          </select>}
          {(row?.up || row?.down) && <>
            <button title="上移列表项" aria-label="上移列表项" disabled={blocked || !row.up} onClick={() => swapRow(row.up!)}><ArrowUp /></button>
            <button title="下移列表项" aria-label="下移列表项" disabled={blocked || !row.down} onClick={() => swapRow(row.down!)}><ArrowDown /></button>
          </>}
          {hit?.path.at(-1)?.name === 'img' && <button disabled={blocked}
            title="用同一张图片替换该位置的全部尺寸版本，保留布局和替代文字" onClick={() => void replaceImage()}>替换图片</button>}
          {style && <button disabled={blocked} onClick={() => select(style, '行内 CSS')}>{label?.name} 样式</button>}
          {rules.length > 0 && <select aria-label="CSS 规则" value="" disabled={blocked} onChange={event => {
            const rule = rules[Number(event.target.value)]!
            select({ ...rule.address, value: rule.declarations, replace(value) {
              return base.source.slice(0, rule.address.from) + value + base.source.slice(rule.address.to)
            } }, 'CSS · ' + rule.selector, true, rule)
          }}>
            <option value="" disabled>CSS 规则</option>
            {rules.map((rule, i) => <option key={i} value={i}>{[...rule.context, rule.selector].join(' ')}</option>)}
          </select>}
          {selection?.rule && targets.length > 0 && <select aria-label="CSS 属性" value="" disabled={blocked} onChange={event => {
            const target = targets[Number(event.target.value)]!
            try { select(cssField(base.source, selection.rule!, target), [target.property, target.part].filter(Boolean).join(' '), true, selection.rule) }
            catch (error) { setIssue(message(error)) }
          }}>
            <option value="" disabled>属性</option>
            {targets.map((t, i) => <option key={i} value={i}>{[t.property, t.part].filter(Boolean).join(' ')}</option>)}
          </select>}
          {formulas.length > 0 && <select aria-label="选择公式" value="" disabled={blocked}
            onChange={event => select(formulas[Number(event.target.value)]!, '公式 LaTeX')}>
            <option value="" disabled>公式</option>
            {formulas.map((f, i) => <option key={f.from} value={i}>{f.display ? '块级' : '行内'} · {f.value}</option>)}
          </select>}
        </div>
        {selection && <label className="glx-source-field">{selection.label}
          <textarea ref={input} value={selection.value} spellCheck={false} disabled={busy} rows={3}
            onChange={event => { setIssue(''); setSelection({ ...selection, value: event.target.value }) }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && !event.shiftKey &&
                (selection.label === '选中文字' || event.ctrlKey || event.metaKey)) {
                event.preventDefault(); void flush()
              }
            }} />
        </label>}
        {html && !row && selection?.label === '选中文字' && dirty && !edit.error &&
          <button disabled={busy || stale} onClick={() => {
            const result = replacePageCopy({ html: base.source }, {}, selection.field.value, selection.value)
            const next = result.sources[0]?.value
            if (!next || next === edit.source) { setIssue('未找到其他可一同替换的文字。'); return }
            // The selected field must be among the replacements. Script
            // templates may look identical while belonging to a different key.
            const remaining = replacePageCopy({ html: edit.source }, {}, selection.field.value, selection.value)
            if (remaining.sources[0]?.value !== next) { setIssue('此处请单独修改。'); return }
            setDraft(next)
            setSelection(undefined)
            setHit(undefined)
            setIssue('')
            expand(true)
          }}>在整个网页原件中替换相同文案并预览源码</button>}
        {preview && <div className="glx-source-formula" dangerouslySetInnerHTML={{ __html: preview }} />}
        <div className="glx-source-code" hidden={!codeOpen}>
          <div className="glx-source-heading"><Code2 />源码{dirty && ' · 待应用'}
            {selection && <button type="button" onClick={locateSelection}>定位选中项</button>}
          </div>
          <div className="glx-source-text">
            <pre aria-hidden="true" ref={gutter} style={{ width: String(lineCount).length + 'ch' }} />
            <textarea aria-label="原件源码" ref={code} spellCheck={false} wrap="off" value={edit.source}
              onScroll={syncGutter} readOnly={busy || !!edit.error} onChange={event => {
                setDraft(event.target.value); setSelection(undefined); setHit(undefined); setIssue('')
              }} />
          </div>
        </div>
      </div>
    </div>
  </section>
})
