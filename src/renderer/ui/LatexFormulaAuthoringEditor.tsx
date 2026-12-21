import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FORMULA_SLOT, insertFormulaTemplate } from '../../shared/formulaLinear'
import { describeDocumentMath, parseDocumentMath } from '../../shared/document/math'
import { renderDocumentMath } from '../../shared/document/render'
import 'katex/dist/katex.min.css'

export interface LatexFormulaDraftChange {
  source: string
  accessibleText: string
  error: string | null
  committable: boolean
}

export interface LatexFormulaAuthoringEditorProps {
  id: string
  latex: string
  accessibleText?: string
  draftSource?: string
  displayMode?: boolean
  autoFocus?: boolean
  onCommit(latex: string, accessibleText: string): void
  onCancel?(): void
  onDraftChange?(draft: LatexFormulaDraftChange): void
  onCompositionChange?(composing: boolean): void
  onBeginEdit?(): void
  onFinishReady?(finish: () => void): void
}

const templates = [
  ['分式', `\\frac{${FORMULA_SLOT}}{${FORMULA_SLOT}}`],
  ['平方根', `\\sqrt{${FORMULA_SLOT}}`],
  ['n 次根', `\\sqrt[${FORMULA_SLOT}]{${FORMULA_SLOT}}`],
  ['上标', `{${FORMULA_SLOT}}^{${FORMULA_SLOT}}`],
  ['下标', `{${FORMULA_SLOT}}_{${FORMULA_SLOT}}`],
  ['圆括号', `(${FORMULA_SLOT})`],
] as const

interface FormulaAnalysis {
  source: string
  accessibleText: string
  error: string | null
  html: string
}

function parseDraft(source: string, displayMode: boolean): FormulaAnalysis {
  try {
    // The preview may stand in for template slots, but the draft and commit
    // must always refer to the original source, never the preview DOM.
    const preview = { render: renderDocumentMath, html: '' }
    const math = parseDocumentMath(source.replaceAll(FORMULA_SLOT, '\\square'), preview, displayMode)
    return { source, accessibleText: describeDocumentMath(math), error: null, html: preview.html }
  } catch (error) {
    return { source, html: '', accessibleText: '', error: error instanceof Error ? error.message : String(error) }
  }
}

export function LatexFormulaAuthoringEditor(props: LatexFormulaAuthoringEditorProps) {
  const [localSource, setLocalSource] = useState(props.latex)
  const source = props.draftSource ?? localSource
  const [isComposing, setIsComposing] = useState(false)
  // At most the canonical source and the current draft survive. Rendering,
  // draft notifications and completion share the same analysis and preview.
  const analyses = useRef<(FormulaAnalysis & { displayMode: boolean })[]>([])
  const analyse = (value: string) => {
    const displayMode = props.displayMode ?? false
    const previous = analyses.current.find(item => item.source === value && item.displayMode === displayMode)
    if (previous) return previous
    const next = { ...parseDraft(value, displayMode), displayMode }
    analyses.current = [...analyses.current.filter(item => item.source === props.latex && item.displayMode === displayMode), next]
    return next
  }
  const canonicalDescription = props.accessibleText ? analyse(props.latex).accessibleText : ''
  const previewSource = useRef(source)
  if (!isComposing) previewSource.current = source
  const parsed = analyse(previewSource.current)
  const input = useRef<HTMLTextAreaElement>(null)
  const selection = useRef<[number, number] | null>(null)
  const composing = useRef(false)
  const finish = useRef(false)
  const automatic = !props.accessibleText || props.accessibleText.replace(/\s/g, '') === canonicalDescription.replace(/\s/g, '')
  const hasSlots = source.includes(FORMULA_SLOT)
  const commitRef = useRef<() => void>(() => {})
  useEffect(() => { if (props.draftSource === undefined) setLocalSource(props.latex) }, [props.id, props.latex, props.draftSource])
  useEffect(() => {
    if (props.autoFocus) { input.current?.focus(); input.current?.select() }
  }, [props.id, props.autoFocus])
  useLayoutEffect(() => {
    if (!selection.current) return
    input.current?.focus()
    input.current?.setSelectionRange(...selection.current)
    selection.current = null
  }, [source])
  const publish = (value: string) => {
    if (props.draftSource === undefined) setLocalSource(value)
    if (!props.onDraftChange) return
    if (composing.current) {
      props.onDraftChange({ source: value, accessibleText: automatic ? parsed.accessibleText : props.accessibleText!, error: null, committable: false })
      return
    }
    const next = analyse(value)
    props.onDraftChange({ source: value, accessibleText: automatic ? next.accessibleText : props.accessibleText!, error: next.error, committable: !next.error && !value.includes(FORMULA_SLOT) })
  }
  const commit = () => {
    if (composing.current) { finish.current = true; return }
    const value = input.current?.value ?? source
    const next = analyse(value)
    if (next.error || value.includes(FORMULA_SLOT)) return
    props.onCommit(value, automatic ? next.accessibleText : props.accessibleText!)
  }
  commitRef.current = commit
  useLayoutEffect(() => { props.onFinishReady?.(() => commitRef.current()) })
  return <div className="formula-authoring-editor" data-testid="latex-formula-authoring-editor">
    <div className="formula-template-group" aria-label="公式结构模板">
      <div className="formula-template-grid">{templates.map(([label, value]) => <button key={label} type="button" className="formula-template-button"
        onPointerDown={event => event.preventDefault()} onClick={() => {
          const inserted = insertFormulaTemplate(source, input.current?.selectionStart ?? source.length, input.current?.selectionEnd ?? source.length, value)
          selection.current = [inserted.selectionStart, inserted.selectionEnd]
          publish(inserted.value)
        }}>{label}</button>)}</div>
    </div>
    <div className="form-field"><label htmlFor={`formula-latex-${props.id}`}>LaTeX</label><textarea ref={input} rows={Math.min(source.split('\n').length, 6)} id={`formula-latex-${props.id}`} className="form-input formula-linear-input" aria-label="公式 LaTeX"
      value={source} spellCheck={false} onFocus={props.onBeginEdit} onChange={event => publish(event.currentTarget.value)}
      onCompositionStart={() => { composing.current = true; setIsComposing(true); props.onCompositionChange?.(true) }}
      onCompositionEnd={event => { composing.current = false; setIsComposing(false); publish(event.currentTarget.value); props.onCompositionChange?.(false); if (finish.current) { finish.current = false; queueMicrotask(() => commitRef.current()) } }}
      onKeyDown={event => {
        if (composing.current || event.nativeEvent.isComposing) return
        if (event.key === 'Tab' && hasSlots) {
          const after = input.current?.selectionEnd ?? 0
          const next = source.indexOf(FORMULA_SLOT, after)
          const at = next < 0 ? source.indexOf(FORMULA_SLOT) : next
          if (at >= 0) { event.preventDefault(); input.current?.setSelectionRange(at, at + FORMULA_SLOT.length) }
        }
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); commit() }
        if (event.key === 'Escape') { event.preventDefault(); props.onCancel?.() }
      }} /></div>
    <div className="formula-authoring-preview__surface" data-testid="formula-preview" role="img" aria-label={`公式预览：${parsed.accessibleText}`} dangerouslySetInnerHTML={{ __html: parsed.html }} />
    {parsed.error ? <p role="alert" className="formula-authoring-message formula-authoring-message--error">{parsed.error}</p>
      : hasSlots ? <p role="status" className="formula-authoring-message">请补全公式占位符</p> : null}
    <div className="button-row formula-authoring-actions"><button type="button" onClick={props.onCancel}>取消</button><button type="button" className="primary-button" disabled={Boolean(parsed.error) || hasSlots} onClick={commit}>应用公式</button></div>
  </div>
}
