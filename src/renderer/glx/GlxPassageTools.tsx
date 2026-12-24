import { DismissibleError } from '../ui/DismissibleError'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, MessageSquarePlus, Sigma, TextCursorInput, AtSign } from 'lucide-react'
import { blankFeedbackTargets, passageBlank, passageFormula, passageNotes, selectedPassage, writePassageBlank, writePassageFormula,
  readerNotes, writeReaderNote, writePassageNote, type Passage, type PassageBlank, type PassageMath } from '../../shared/html/v2/glxPassage'
import { QuickBarButton, QuickBarPopoverButton } from '../editing/quickbar/SelectionQuickBar'
import { LatexFormulaAuthoringEditor } from '../ui/LatexFormulaAuthoringEditor'
import './GlxPassageTools.css'

type Props = Passage & {
  disabled?: boolean
  onSource(source: string): void | Promise<void>
  onReference?(text: string, from: number, to: number): void | Promise<void>
}
type Edit = (build: () => string, applied?: () => void) => void
type Panel = Props & { close(): void }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function usePassageEdit(props: Panel) {
  const [base] = useState<Passage>({ source: props.source, from: props.from, to: props.to })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const stale = base.source !== props.source || base.from !== props.from || base.to !== props.to
  const apply: Edit = async (build, applied) => {
    if (busy || props.disabled) return
    if (stale) {
      setError('原段或选区已变动，输入仍在，请重新核对位置。')
      return
    }
    setBusy(true)
    try {
      await props.onSource(build())
      applied?.()
      props.close()
    } catch (e) { setError(message(e)) }
    finally { setBusy(false) }
  }
  return { base, apply, busy, error: stale && error ? <span role="alert">{error}</span>
    : <DismissibleError message={error} onDismiss={() => setError('')} /> }
}

type FormulaDraft = Passage & { text: string }
function FormulaPanel(props: Panel & { draft?: FormulaDraft; onDraft(draft?: FormulaDraft): void }) {
  const { base, apply, busy, error } = usePassageEdit(props)
  const { draft } = props
  const retained = draft?.source === base.source && draft.from === base.from && draft.to === base.to ? draft.text : undefined
  const id = useId()
  const initial = useMemo(() => passageFormula(base), [base])
  const [style, setStyle] = useState<Omit<PassageMath, 'latex'>>({
    display: initial?.display ?? false, size: initial?.size, color: initial?.color, align: initial?.align,
  })
  const [description, describe] = useState<string>()
  return <fieldset className="glx-passage-panel" aria-label="编辑公式" disabled={busy}>
    <div className="glx-passage-row">
      <select aria-label="公式排列" value={style.display ? 'block' : 'inline'}
        onChange={e => setStyle({ ...style, display: e.target.value === 'block' })}>
        <option value="inline">行内</option><option value="block">独立一行</option>
      </select>
      {style.display && <select aria-label="公式对齐" value={style.align ?? 'center'} onChange={e => setStyle({ ...style, align: e.target.value })}>
        <option value="left">居左</option><option value="center">居中</option><option value="right">居右</option>
      </select>}
      <input aria-label="公式字号" type="number" min="1" placeholder="字号" value={style.size ?? ''}
        onChange={e => setStyle({ ...style, size: e.target.valueAsNumber > 0 ? e.target.valueAsNumber : undefined })} />
      <input aria-label="公式颜色" type="color" value={style.color ?? '#20242c'} onChange={e => setStyle({ ...style, color: e.target.value })} />
    </div>
    <label>朗读说明<input placeholder="随公式自动生成" value={description ?? initial?.description ?? ''} onChange={e => describe(e.target.value)} /></label>
    <LatexFormulaAuthoringEditor id={id} autoFocus latex={initial?.latex ?? selectedPassage(base)}
      displayMode={style.display} accessibleText={initial?.description} draftSource={retained}
      onDraftChange={change => props.onDraft({ ...base, text: change.source })}
      onCancel={() => { props.onDraft(); props.close() }}
      onCommit={(latex, automatic) => apply(() => writePassageFormula(base, {
        ...style, latex, description: description?.trim() || automatic,
      }), () => props.onDraft())} />
    {error}
  </fieldset>
}

export function GlxFormulaDialog(props: Panel) {
  const modal = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState<FormulaDraft>()
  useLayoutEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return createPortal(<dialog ref={modal} aria-label="公式排版与结构" className="glx-formula-dialog" onCancel={props.close}>
    <FormulaPanel {...props} draft={draft} onDraft={setDraft} />
  </dialog>, document.body)
}

function NotePanel(props: Panel) {
  const { base, apply, busy, error } = usePassageEdit(props)
  const notes = useMemo(() => passageNotes(base.source), [base])
  const [index, setIndex] = useState(() => {
    const linked = notes.findIndex(note => note.to === base.from || note.from === base.from)
    return linked >= 0 || base.from !== base.to ? linked : notes.findIndex(note => note.stale)
  })
  const note = notes[index]
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const text = drafts[index] ?? note?.text ?? ''
  const quote = selectedPassage(base)
  return <fieldset className="glx-passage-panel" aria-label="作者批注" disabled={busy}>
    {!!notes.length && <select aria-label="本页批注" value={index} onChange={e => setIndex(Number(e.target.value))}>
      <option value={-1}>为当前选段新增批注</option>
      {notes.map((n, i) => <option key={n.from} value={i}>{n.stale ? '需重选 · ' : ''}{i + 1}　{n.quote.slice(0, 24)}</option>)}
    </select>}
    <q>{(note?.quote ?? quote).slice(0, 100) || '请先选择正文'}</q>
    {note?.stale && <span role="status">原文有变化，批注已保留。选中新的正文后可重新关联。</span>}
    {!note?.stale && notes.some(n => n.stale) && <span role="status">有批注需要重新关联，请在列表中选择。</span>}
    <textarea aria-label="批注内容" autoFocus placeholder="仅作者可见" rows={3} value={text}
      onChange={e => setDrafts({ ...drafts, [index]: e.target.value })} />
    <div className="glx-passage-row">
      {note && <button type="button" onClick={() => apply(() => writePassageNote(base, null, note))}>删除</button>}
      {note && quote.trim() && (note.stale || note.to !== base.from) && <button type="button"
        onClick={() => apply(() => writePassageNote(base, text, note, true))}>关联当前选段</button>}
      <button type="button" className="primary-button" disabled={!text.trim() || !note && !quote.trim()}
        onClick={() => apply(() => writePassageNote(base, text, note))}>保存批注</button>
    </div>
    {error}
  </fieldset>
}

function ReaderNotePanel(props: Panel) {
  const { base, apply, busy, error } = usePassageEdit(props)
  const notes = useMemo(() => readerNotes(base.source), [base])
  const [index, setIndex] = useState(() => notes.findIndex(n => n.from <= base.from && n.to >= base.to && n.to > base.from))
  const note = notes[index]
  const [drafts, setDrafts] = useState<Record<number, { quote: string; text: string }>>({})
  const { quote, text } = drafts[index] ?? note ?? { quote: selectedPassage(base), text: '' }
  return <fieldset className="glx-passage-panel" aria-label="选词注释" disabled={busy}>
    {!!notes.length && <select aria-label="本页读者注释" value={index} onChange={e => setIndex(Number(e.target.value))}>
      <option value={-1}>为当前选词新增注释</option>
      {notes.map((n, i) => <option key={n.from} value={i}>{i + 1}　{n.quote.slice(0, 24)}</option>)}
    </select>}
    {note ? <label>注释词语<input value={quote} onChange={e => setDrafts({ ...drafts, [index]: { quote: e.target.value, text } })}/></label>
      : <q>{quote.slice(0, 100) || '请先选择词语'}</q>}
    <textarea aria-label="读者注释内容" autoFocus placeholder="读者点击词语时显示" rows={3} value={text}
      onChange={e => setDrafts({ ...drafts, [index]: { quote, text: e.target.value } })} />
    <div className="glx-passage-row">
      {note && <button type="button" onClick={() => apply(() => writeReaderNote(base, null, note))}>移除注释</button>}
      <button type="button" className="primary-button" disabled={!text.trim() || !quote.trim()}
        onClick={() => apply(() => writeReaderNote(base, text, note, quote))}>保存读者注释</button>
    </div>
    {error}
  </fieldset>
}

function BlankPanel(props: Panel) {
  const { base, apply, busy, error } = usePassageEdit(props)
  const blank = useMemo(() => passageBlank(base), [base])
  const [value, setValue] = useState<PassageBlank>(blank?.value ?? {
    answers: [blank ? '' : selectedPassage(base)], correct: '答对了。', incorrect: '再试一次。'
  })
  const [rebuild, setRebuild] = useState(false)
  const [bounded, setBounded] = useState(value.minimum !== undefined || value.maximum !== undefined)
  const targets = useMemo(() => blankFeedbackTargets(base), [base])
  if (blank && !blank.value && !rebuild) return <div className="glx-passage-panel">
    已保留手改判题，可在源码中继续调整。
    {blank.custom && <button type="button" onClick={() => setRebuild(true)}>重新设置判题</button>}
  </div>
  return <fieldset className="glx-passage-panel" aria-label="设置填空" disabled={busy}>
    {rebuild && <span role="status">确认重建将替换此填空的手改判题脚本。取消可保留原代码。</span>}
    <label>判定方式<select value={bounded ? 'range' : 'list'} onChange={e => setBounded(e.target.value === 'range')}>
      <option value="list">多答案或数值容差</option><option value="range">数值范围（含边界）</option>
    </select></label>
    {bounded ? <>
      <label>下限<input type="number" step="any" placeholder="不限" value={value.minimum ?? ''}
        onChange={e => setValue({ ...value, minimum: e.target.value === '' ? undefined : e.target.valueAsNumber })} /></label>
      <label>上限<input type="number" step="any" placeholder="不限" value={value.maximum ?? ''}
        onChange={e => setValue({ ...value, maximum: e.target.value === '' ? undefined : e.target.valueAsNumber })} /></label>
    </> : <><label>答案 · 每行一个<textarea autoFocus rows={2} value={value.answers.join('\n')}
      onChange={e => setValue({ ...value, answers: e.target.value.split('\n') })} /></label>
    <label>数值容差<input type="number" min="0" step="any" placeholder="留空按文字匹配"
      value={value.tolerance ?? ''} onChange={e => setValue({ ...value, tolerance: e.target.value === '' ? undefined : e.target.valueAsNumber })} /></label></>}
    <label>反馈位置<select value={value.feedbackId ?? ''} onChange={e => setValue({ ...value, feedbackId: e.target.value || undefined })}>
      <option value="">仅在填空旁</option>
      {targets.map(target => <option key={target.id} value={target.id}>同时显示到 #{target.id} {target.label}</option>)}
    </select></label>
    <label>答对时<input value={value.correct} onChange={e => setValue({ ...value, correct: e.target.value })} /></label>
    <label>答错时<input value={value.incorrect} onChange={e => setValue({ ...value, incorrect: e.target.value })} /></label>
    <span>读者可重试。答案随离线网页保存。</span>
    <details><summary>联动其他动作</summary>在互动中选择此填空的事件 <code>answer</code>，可按对错 <code>correct</code> 或作答内容 <code>value</code> 设置条件。</details>
    <div className="glx-passage-row"><button type="button" onClick={props.close}>取消</button>
      <button type="button" className="primary-button" disabled={bounded && value.minimum === undefined && value.maximum === undefined}
        onClick={() => apply(() => writePassageBlank(base, bounded
          ? { ...value, answers: [], tolerance: undefined }
          : { ...value, minimum: undefined, maximum: undefined }, rebuild))}>
        {rebuild ? '确认重建判题' : blank ? '更新填空' : '插入填空'}</button></div>
    {error}
  </fieldset>
}

export function GlxPassageTools(props: Props) {
  const { from, to, onReference, disabled } = props
  const [draft, setDraft] = useState<FormulaDraft>()
  const [notice, setNotice] = useState('')
  const reference = async () => {
    try {
      const text = selectedPassage(props)
      if (!text.trim()) throw new Error('请先选择正文。')
      await onReference?.(text, from, to)
      setNotice('已引用')
    } catch (e) { setNotice(message(e)) }
  }
  return <>
    <QuickBarPopoverButton icon={<Sigma size={15} />} text="公式" label="公式" disabled={disabled}>
      {close => <FormulaPanel {...props} close={close} draft={draft} onDraft={setDraft} />}
    </QuickBarPopoverButton>
    <QuickBarPopoverButton icon={<MessageSquarePlus size={15} />} label="批注" disabled={disabled}>
      {close => <NotePanel {...props} close={close} />}
    </QuickBarPopoverButton>
    <QuickBarPopoverButton icon={<BookOpen size={15} />} label="读者注释" disabled={disabled}>
      {close => <ReaderNotePanel {...props} close={close} />}
    </QuickBarPopoverButton>
    <QuickBarPopoverButton icon={<TextCursorInput size={15} />} label="填空" disabled={disabled}>
      {close => <BlankPanel {...props} close={close} />}
    </QuickBarPopoverButton>
    {onReference && <QuickBarButton icon={<AtSign size={15} />} label="引用选段给 AI" disabled={from >= to}
      onClick={() => void reference()} />}
    {notice && <span className="glx-passage-notice" role="status" onClick={() => setNotice('')}>{notice}</span>}
  </>
}
