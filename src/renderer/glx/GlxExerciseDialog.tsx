import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Plus, Trash2, X } from 'lucide-react'
import { exerciseEditor, exerciseHtml, exerciseKinds, newExercise, type Exercise } from '../../shared/html/v2/glxExercise'
import './GlxExerciseDialog.css'

type Editor = NonNullable<ReturnType<typeof exerciseEditor>>

export function GlxExerciseSettings({ source, disabled, onApply }: {
  source: string; disabled: boolean; onApply(source: string): void
}) {
  const editor = useMemo(() => exerciseEditor(source), [source])
  const [current, set] = useState<Editor>()
  if (!editor) return null
  return <>
    <button type="button" disabled={disabled} onClick={() => set(editor)}>编辑互动题</button>
    {current && <GlxExerciseDialog editor={current} onClose={() => set(undefined)} onApply={html => {
      if (current !== editor) throw new Error('题目已变化，请重新打开设置。')
      onApply(html)
    }} />}
  </>
}

export function GlxExerciseDialog({ editor, onClose, onApply }: {
  editor?: Editor; onClose(): void; onApply(html: string, height: number): void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const [value, set] = useState(() => editor?.value ?? newExercise())
  const [error, warn] = useState('')
  const [replace, allow] = useState(false)
  useLayoutEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const { kind, rows, range } = value
  const choice = kind === 'single' || kind === 'multiple'
  const pair = kind === 'match' || kind === 'group'
  function change(i: number, patch: Partial<Exercise['rows'][number]>) {
    set({ ...value, rows: rows.map((row, n) => i === n ? { ...row, ...patch }
      : kind === 'single' && patch.correct ? { ...row, correct: false } : row) })
  }
  function apply() {
    try {
      const question = { ...value, rows: rows.map(row => ({ label: row.label,
        answer: pair ? row.answer : '', correct: choice && row.correct })) }
      const height = kind === 'range' ? 250 : 165 + (pair || kind === 'order' ? 62 : 54) * rows.filter(row => row.label.trim()).length
      onApply(editor ? editor.replace(question) : exerciseHtml(question), height)
      onClose()
    } catch (error) { warn(error instanceof Error ? error.message : String(error)) }
  }
  return createPortal(<dialog className="glx-exercise-dialog" ref={modal} aria-label="互动题"
    onCancel={e => { e.preventDefault(); onClose() }}
    onKeyDown={e => e.stopPropagation()}>
    <header><strong>{editor ? '编辑互动题' : '插入互动题'}</strong>
      <button type="button" aria-label="关闭" onClick={onClose}><X size={16} /></button></header>
    <label>题型<select value={kind} onChange={e => {
      const kind = e.target.value as Exercise['kind']
      warn('')
      set({ ...value, kind, rows: rows.map(row => ({ ...row, correct: false, answer: '' })) })
    }}>
      {Object.entries(exerciseKinds).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    <label>题目<textarea autoFocus rows={2} value={value.prompt} onChange={e => set({ ...value, prompt: e.target.value })} /></label>
    {kind === 'range' ? <div className="glx-exercise-ranges">
      {([['min','最小值'],['max','最大值'],['step','步长'],['lower','正确下限'],['upper','正确上限']] as const).map(([key, name]) =>
        <label key={key}>{name}<input type="number" step="any" value={range[key]}
          onChange={e => set({ ...value, range: { ...range, [key]: e.target.value } })} /></label>)}
    </div> : <section>
      <p>{choice ? '勾选正确答案' : kind === 'order' ? '按正确顺序输入，读者将为打乱的项目指定序号。'
        : kind === 'match' ? '每行填写一对，右侧答案不能重复。' : '每行填写一项和所属的类别。'}</p>
      {rows.map((row, i) => <div key={i} className="glx-exercise-row">
        {choice ? <input type={kind === 'single' ? 'radio' : 'checkbox'} name="answer" checked={row.correct}
          aria-label={'正确选项 ' + (i + 1)} onChange={e => change(i, { correct: e.target.checked })} /> : <span>{i + 1}</span>}
        <input aria-label={'项目 ' + (i + 1)} value={row.label} placeholder={choice ? '选项' : '项目'}
          onChange={e => change(i, { label: e.target.value })} />
        {pair && <input aria-label={'对应答案 ' + (i + 1)} placeholder={kind === 'match' ? '匹配项' : '类别'}
          value={row.answer} onChange={e => change(i, { answer: e.target.value })} />}
        <button type="button" aria-label={'删去第 ' + (i + 1) + ' 项'} disabled={rows.length <= 2}
          onClick={() => set({ ...value, rows: rows.filter((_, n) => i !== n) })}><Trash2 size={15} /></button>
      </div>)}
      <button type="button" onClick={() => set({ ...value, rows: rows.concat({ label: '', answer: '', correct: false }) })}>
        <Plus size={14} />添加一项</button>
    </section>}
    <div className="glx-exercise-row">
      <label>答对时<input value={value.correct} onChange={e => set({ ...value, correct: e.target.value })} /></label>
      <label>答错时<input value={value.incorrect} onChange={e => set({ ...value, incorrect: e.target.value })} /></label>
    </div>
    <small>题目和答案保存在网页里，读者可离线核对和重试。</small>
    {editor?.customized && <label><input type="checkbox" checked={replace} onChange={e => allow(e.target.checked)} />
      题目结构或样式已有手改。允许重建表单，保留表单外的代码。</label>}
    {error && <div role="alert">{error}</div>}
    <footer><button type="button" onClick={onClose}>取消</button>
      <button type="button" className="primary-button" disabled={editor?.customized && !replace} onClick={apply}>
        {editor ? '更新互动题' : '插入互动题'}</button></footer>
  </dialog>, document.body)
}
