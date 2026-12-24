import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Check, PanelsTopLeft, X } from 'lucide-react'
import type { TextRun, TextRunStyle } from '../../shared/contracts/native-v1/types'
import { flowRichTextSegments } from '../../shared/flowRichTextSegments'
import { generatedFormatField } from '../../shared/html/generatedTextFormat'
import { applyTextRunEdits, applyTextRunStyle, captureTextRunInputEdit, planTextRunRemap, type TextRunInputCapture } from '../../shared/textRuns'
import { QuickBarButton, QuickBarLabel, QuickBarPopoverButton, QuickBarSeparator } from '../editing/quickbar/SelectionQuickBar'
import { TextFormatControls, type TextFormatState } from '../editing/quickbar/TextFormatControls'
import type { EditorHit, Field } from './glxSourceEditing'
import { GlxInlineBar } from './GlxInlineBar'
import { inlineBoxPath, inlineCss, inlineFormatTarget } from './glxInlineFormat'
import { TextBoxLayoutPanel } from '../editing/quickbar/TextBoxLayoutPanel'
import type { InlinePlacement } from './glxInlineTarget'

export type InlineDraft = {
  selectAll?: boolean
  placement: InlinePlacement; hit: EditorHit; field: Field; baseSource?: string
  program?: { path: string; record?: string; key?: string }
  boxStyle?: Record<string, string>
  value: string; runs: TextRun[]; composing: boolean; blurred?: boolean; formatIssue?: string
}

function baseFormat(hit: EditorHit): TextRunStyle {
  const run = hit.inline
  const font = run?.font.match(/^(\S+) (\S+) ([\d.]+)px (.+)$/)
  return { fontSize: Number(font?.[3]) || 16, bold: Number(font?.[2]) >= 600, italic: font?.[1] === 'italic',
    fontFamily: font?.[4].split(',')[0].trim().replace(/^["']|["']$/g, ''), color: run?.color, underline: run?.underline }
}

function formatView(draft: InlineDraft, start: number, end: number): TextFormatState {
  const base = baseFormat(draft.hit), samples: TextRunStyle[] = []
  let cursor = start
  for (const run of draft.runs) {
    if (run.end <= start || run.start >= end) continue
    if (run.start > cursor) samples.push(base)
    samples.push({ ...base, ...run.style })
    cursor = run.end
  }
  if (!samples.length || cursor < end) samples.push(base)
  const read = <K extends keyof TextFormatState>(key: K) =>
    samples.every(s => s[key] === samples[0][key]) ? samples[0][key] : 'mixed'
  const color = read('color'), highlight = read('highlightColor')
  return { bold: read('bold'), italic: read('italic'), underline: read('underline'), fontSize: read('fontSize'),
    fontFamily: read('fontFamily'), color: color === 'mixed' ? null : color, highlightColor: highlight === 'mixed' ? null : highlight }
}

function previewStyle(style: TextRunStyle): CSSProperties {
  return { color: style.color, fontSize: style.fontSize, fontFamily: style.fontFamily, backgroundColor: style.highlightColor ?? undefined,
    fontWeight: style.bold === undefined ? undefined : style.bold ? 700 : 400,
    fontStyle: style.italic === undefined ? undefined : style.italic ? 'italic' : 'normal',
    textDecorationLine: style.underline === undefined ? undefined : style.underline ? 'underline' : 'none' }
}

export function GlxInlineInput({ draft, busy, detached, onDirty, onSubmit, onCancel, onError }: {
  draft: InlineDraft; busy: boolean; detached: boolean
  onDirty: (dirty: boolean) => void; onSubmit: () => void; onCancel: () => void; onError(message: string): void
}) {
  const area = useRef<HTMLTextAreaElement>(null), before = useRef<TextRunInputCapture | null>(null)
  const [selected, select] = useState([0, 0]), [preview, show] = useState(false)
  const [composing, compose] = useState(false)
  const { hit, placement, field } = draft, run = hit.inline, rect = run ?? hit.rect
  const format = useMemo(() => {
    if (!draft.program) return inlineFormatTarget(placement.source, hit, field)
    if (draft.program.path !== placement.path || !hit.live) return
    const range = field.override === false && !!generatedFormatField(placement.source, hit.live)
    if (range || hit.live.isolated) return { kind: 'live' as const, svg: /^(text|tspan|textpath)$/i.test(hit.live.tag), range }
  }, [draft])
  const line = run?.lineHeight || rect.height || 20
  const height = Math.max(line, rect.height)
  const style: CSSProperties | undefined = detached ? undefined : {
    left: placement.left + rect.x, top: placement.top + rect.y - (height - rect.height) / 2,
    width: Math.max(rect.width + 3, 24), minHeight: height + 1,
    font: run?.font, color: run?.color, backgroundColor: run?.background === 'transparent' ? undefined : run?.background,
    letterSpacing: run?.letterSpacing, lineHeight: line + 'px',
    writingMode: run?.writingMode as CSSProperties['writingMode'], textEmphasisStyle: run?.emphasis,
    textEmphasisPosition: run?.emphasisPosition,
    ...(run?.writingMode?.startsWith('vertical') && { height: height + 2, width: 'auto', minWidth: rect.width + 2 }),
  }
  const range = () => {
    const el = area.current!
    return [el.selectionStart, el.selectionEnd].map(i => Array.from(el.value.slice(0, i)).length)
  }
  useLayoutEffect(() => {
    const el = area.current!
    el.focus({ preventScroll: true })
    const offset = Math.min(run?.offset ?? el.value.length, el.value.length)
    const word = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(el.value)
      .containing(Math.min(offset, el.value.length - 1))
    if (draft.selectAll) el.select()
    else if (word?.isWordLike) el.setSelectionRange(word.index, word.index + word.segment.length)
    else el.setSelectionRange(offset, offset)
    select(range())
    const capture = (e: Event) => {
      before.current = { previousText: el.value, selectionStartUtf16: el.selectionStart,
        selectionEndUtf16: el.selectionEnd, inputType: (e as InputEvent).inputType || '' }
    }
    el.addEventListener('beforeinput', capture)
    return () => el.removeEventListener('beforeinput', capture)
  }, [draft])

  function update(el: HTMLTextAreaElement) {
    const next = el.value
    if (draft.runs.length && draft.value !== next && !draft.formatIssue) {
      const exact = before.current?.previousText === draft.value && captureTextRunInputEdit(before.current, next)
      const result = exact && exact.ok ? applyTextRunEdits(draft.value, draft.runs, [exact.edit])
        : planTextRunRemap(draft.value, next, draft.runs)
      if (result.ok) draft.runs = result.runs
      else { draft.formatIssue = result.reason; onError(result.reason + ' 可清除本次格式后保留文字。') }
    }
    before.current = null
    draft.value = next
    select(range())
    show(false)
    onDirty(draft.value !== field.value || draft.composing || !!draft.runs.length || !!draft.boxStyle)
  }
  function patch(value: TextRunStyle) {
    if (busy || draft.composing || draft.formatIssue || !format) return
    const [start, end] = range()
    if (format.kind === 'live' && (!format.range || start === end)) {
      if (start !== end && (start || end !== Array.from(draft.value).length)) {
        onError('这处程序文案的格式作用于整项。请全选文字或收起选区。')
        return
      }
      draft.runs = applyTextRunStyle(draft.value, draft.runs, 0, Array.from(draft.value).length, value)
      select([0, Array.from(draft.value).length]); show(true); onDirty(true)
      return
    }
    if (start === end) { onError('请先选中要设置格式的文字。'); area.current?.focus(); return }
    if (format.kind === 'record') {
      if (start || end !== Array.from(draft.value).length) { onError('当前记录的格式作用于整项，请先全选。'); return }
      if (!Object.keys(inlineCss(value)).every(key => format.row.fields.has('style.' + key))) {
        onError('此格式来自共享模板，请在原件中修改。'); return
      }
    }
    draft.runs = applyTextRunStyle(draft.value, draft.runs, start, end, value)
    select([start, end]); show(true); onDirty(true)
  }
  const formatState = formatView(draft, selected[0], selected[1])
  const toggle = (key: 'bold' | 'italic' | 'underline') => patch({ [key]: formatState[key] !== true })
  return <>
    <textarea className="glx-inline-input" data-detached={detached} ref={area}
      aria-label="原位编辑文字" title="Enter 确认，Shift+Enter 换行，Esc 取消"
      defaultValue={draft.value} readOnly={busy} spellCheck={false} rows={1} style={style}
      onInput={event => update(event.currentTarget)}
      onSelect={() => select(range())} onPointerDown={() => show(false)}
      onCompositionStart={() => { draft.composing = true; compose(true); show(false); onDirty(true) }}
      onCompositionEnd={event => {
        draft.composing = false; compose(false)
        update(event.currentTarget)
        if (draft.blurred) { draft.blurred = false; queueMicrotask(onSubmit) }
      }}
      onBlur={event => {
        if (busy || event.relatedTarget instanceof Element && event.relatedTarget.closest('.selection-quick-bar')) return
        if (draft.composing) draft.blurred = true
        else onSubmit()
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || draft.composing || event.nativeEvent.keyCode === 229 || busy) return
        const key = event.key.toLowerCase()
        if (format && (event.ctrlKey || event.metaKey) && ['b', 'i', 'u'].includes(key)) {
          event.preventDefault(); toggle(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline'); return
        }
        show(false)
        if (event.key === 'Escape') { event.preventDefault(); onCancel() }
        else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); onSubmit() }
      }} />
    {preview && !detached && <div aria-hidden className="glx-inline-input glx-inline-preview" style={style}>
      {flowRichTextSegments(draft.value, draft.runs).map((piece, index) =>
        <span style={previewStyle(piece.style)} key={index}>{piece.text}</span>)}
    </div>}
    {!detached && <GlxInlineBar anchor={area} label="原位文字格式" hit={hit} suspended={composing || busy}>
      {draft.formatIssue ? <QuickBarButton label="清除本次格式" text="清除本次格式" onClick={() => {
        draft.runs = []; draft.formatIssue = undefined; update(area.current!)
      }} /> : format ? <TextFormatControls value={formatState} onStyle={patch} onToggle={toggle}
        highlight={format.kind === 'record' || !format.svg}
        scope={format.kind === 'record' || format.kind === 'live' && !format.range ? '本条' : selected[1] > selected[0] ? (selected[1] - selected[0]) + ' 字' : '选词'}
        onStep={n => patch({ fontSize: Math.max(8, Math.min(400, (Number(formatState.fontSize) || 16) + n)) })} />
        : <QuickBarLabel>{draft.program
          ? [draft.program.path, draft.program.record, draft.program.key].join(' · ')
          : '仅改文字 · 样式由程序控制'}</QuickBarLabel>}
      {!!draft.runs.length && !draft.formatIssue && <QuickBarButton label="清除本次格式" text="清除本次格式" onClick={() => {
        draft.runs = []; update(area.current!); area.current?.focus()
      }} />}
      {(format?.kind === 'text' && !format.svg && inlineBoxPath(hit) || format?.kind === 'live' && !format.svg && hit.live?.isolated && hit.live.display !== 'inline') &&
        <QuickBarPopoverButton label="文字框排版" text="排版" icon={<PanelsTopLeft size={14} />}>
          {close => <div className="text-box-layout"><fieldset>
            <TextBoxLayoutPanel single writingMode={run?.writingMode}
              sample={hit.live?.textBox && !draft.runs.length && (format.kind === 'live' || inlineBoxPath(hit)?.length === hit.path.length)
                ? { box: hit.live.textBox, text: draft.value } : undefined}
              onApply={patch => {
                draft.boxStyle = patch
                onDirty(true)
                close()
                onSubmit()
              }} />
          </fieldset></div>}
        </QuickBarPopoverButton>}
      <QuickBarSeparator />
      <QuickBarButton label="完成文字编辑" icon={<Check size={15} />} text="完成" onClick={onSubmit} />
      <QuickBarButton label="取消文字编辑" icon={<X size={15} />} onClick={onCancel} />
    </GlxInlineBar>}
  </>
}
