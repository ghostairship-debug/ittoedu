import { useState } from 'react'
import type { DocxComment } from '../../../shared/workbench/officeFiles'
import type { WordEdit } from './wordEditorModel'

export function WordComments({ comments, anchor, disabled, navigate, close, submit }: {
  comments: DocxComment[]
  anchor?: { index: number; from?: number; to?: number }
  disabled: boolean
  navigate(index: number): void
  close(): void
  submit(edits: WordEdit[]): Promise<boolean>
}) {
  const [editing, setEditing] = useState<DocxComment>()
  const [text, setText] = useState('')
  const stale = editing && !comments.some(item => item.id === editing.id && item.text === editing.text)
  const clear = () => { setText(''); setEditing(undefined) }
  const save = async () => {
    if (disabled || !text.trim() || stale) return
    const edit: WordEdit | undefined = editing ? { type: 'updateComment', id: editing.id, text }
      : anchor && { type: 'addComment', ...anchor, author: '我', text }
    if (edit && await submit([edit])) clear()
  }
  return <aside className="office-word-outline office-word-comments" aria-label="Word 批注" onKeyDown={event => event.stopPropagation()}>
    <div className="office-word-outline-title">
      <strong>批注 · {comments.length}</strong>
      <button type="button" aria-label="关闭批注" onClick={close}>关闭</button>
    </div>
    <label>{editing ? '编辑批注' : anchor ? `第 ${anchor.index + 1} 段` + (anchor.from !== undefined ? ' · 所选文字' : '') : '请选择一段正文'}
      <textarea aria-label="批注内容" rows={3} placeholder="写下批注…" value={text} disabled={disabled}
        onChange={event => setText(event.currentTarget.value)} />
    </label>
    {stale && <small>原批注已更新，请重新选择。</small>}
    <div>
      <button type="button" disabled={disabled || stale || !text.trim() || !editing && !anchor} onClick={() => void save()}>
        {editing ? '保存批注' : '添加批注'}
      </button>
      {(editing || text) && <button type="button" disabled={disabled} onClick={clear}>取消</button>}
    </div>
    <div className="office-word-outline-items">
      {comments.map(item => <section key={item.id}>
        <strong>{item.author || '批注'}</strong>
        {item.index !== undefined && <button type="button" onClick={() => navigate(item.index!)}>第 {item.index + 1} 段</button>}
        <p>{item.text}</p>
        <button type="button" disabled={disabled || !!text} onClick={() => { setText(item.text); setEditing(item) }}>编辑</button>
        <button type="button" disabled={disabled || editing?.id === item.id}
          onClick={() => void submit([{ type: 'deleteComment', id: item.id }])}>删除</button>
      </section>)}
    </div>
  </aside>
}
