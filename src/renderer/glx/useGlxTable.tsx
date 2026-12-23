import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectData } from '../../core/v2/guolingProject'
import { cellName } from '../../shared/workbench/xlsxCoordinates'
import { inlineCommitTarget } from './glxInlineEdit'
import type { InlinePlacement } from './glxInlineTarget'
import type { EditorHit } from './glxSourceEditing'
import { changeTable, sourceTable, tableGrid, type TableAction } from './glxTable'
import './glxTable.css'

type Options = {
  active: boolean; readOnly?: boolean; pageId?: string; revision?: number; project?: ProjectData
  onCommit(path: string, source: string, revision: number, placement: ReturnType<typeof inlineCommitTarget>): Promise<void>
  onDirtyChange(dirty: boolean): void; onError(message: string): void
}
type Draft = ReturnType<typeof sourceTable> & {
  placement: InlinePlacement; bound: Set<string>; composing?: boolean
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export function useGlxTable(options: Options) {
  const latest = useRef(options), current = useRef<Draft | null>(null), pending = useRef<Promise<boolean> | null>(null)
  latest.current = options
  const [draft, show] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false), [error, warn] = useState('')
  const close = useCallback(() => {
    current.current = null
    show(null)
    latest.current.onDirtyChange(false)
  }, [])
  function open(placement: InlinePlacement, hit: EditorHit) {
    try {
      const bound = new Set(latest.current.project?.bindings.links.filter(link => link.to.path === placement.path)
        .map(link => link.to.field))
      current.current = { ...sourceTable(placement.source, hit.path), placement, bound }
      warn('')
      show(current.current)
      return true
    } catch (error) { latest.current.onError(message(error)); return false }
  }
  const flush = useCallback(() => {
    if (pending.current) return pending.current
    const edit = current.current
    if (!edit) return
    if (edit.composing) { warn('请先完成输入法选字。'); return Promise.resolve(false) }
    const { placement } = edit
    const source = edit.serialize()
    if (source === placement.source) { close(); return Promise.resolve(true) }
    setBusy(true)
    const result = Promise.resolve().then(async () => {
      const { revision, project, onCommit } = latest.current
      const target = inlineCommitTarget(placement, latest.current)
      if (revision === undefined || project?.files[placement.path] !== placement.source)
        throw new Error('原稿已变化，请先复制要保留的输入，再取消并核对新内容。')
      await onCommit(placement.path, source, revision, target)
      close()
      return true
    }).catch(error => { warn(message(error)); return false })
      .finally(() => { pending.current = null; setBusy(false) })
    pending.current = result
    return result
  }, [close])
  const overlay = draft && createPortal(<TableEditor draft={draft} busy={busy} error={error}
    onDirty={() => options.onDirtyChange(true)} warn={warn} cancel={() => { if (!pending.current) close() }}
    apply={() => void flush()} />, document.body)
  return { open, flush, overlay, editing: !!draft }
}

const actions: TableAction[] = ['上方插行', '下方插行', '左侧插列', '右侧插列', '删除行', '删除列', '向右合并', '向下合并', '拆分单元格']

function textParts(node: Element, bound: Set<string>): Element[] {
  if (bound.has(node.id) || /^(script|style|svg|iframe|table|template|input|img|br)$/.test(node.localName)) return []
  if (!node.childElementCount) return Array.from(node.childNodes).every(n => n.nodeType === 3) ? [node] : []
  if (Array.from(node.childNodes).some(child => child.nodeType === 3 && child.textContent?.trim())) return []
  return Array.from(node.children).flatMap(child => textParts(child, bound))
}

function TableEditor({ draft, busy, error, onDirty, warn, cancel, apply }: {
  draft: Draft; busy: boolean; error: string; onDirty(): void; warn(value: string): void; cancel(): void; apply(): void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const [selected, select] = useState(draft.selected)
  const [version, refresh] = useState(0)
  const { table } = draft
  const { slots, rows } = tableGrid(table)
  const fields = textParts(selected, draft.bound)
  const index = slots.findIndex(slot => slot.cell === selected)
  const style = selected.style
  const bold = style.fontWeight === 'bold' || Number(style.fontWeight) >= 600
  useLayoutEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useLayoutEffect(() => {
    const input = modal.current?.querySelector('textarea')
    input?.focus()
    input?.select()
  }, [selected, version])

  function change(action: TableAction) {
    try {
      const next = changeTable(table, selected, action)
      select(next)
      refresh(v => v + 1)
      warn('')
      onDirty()
    } catch (error) { warn(message(error)) }
  }
  function format(patch: Partial<CSSStyleDeclaration>) {
    Object.assign(style, patch)
    refresh(v => v + 1)
    onDirty()
  }
  function advance(back: boolean) {
    if (back && !index) return
    if (index < slots.length - 1 || back) select(slots[index + (back ? -1 : 1)].cell)
    else {
      const last = slots.findLast(slot => slot.row + slot.height === rows.length) ?? slots[index]
      const next = changeTable(table, last.cell, '下方插行')
      select((next.parentElement as HTMLTableRowElement).cells[0])
      onDirty()
    }
  }

  let cursor = 0
  return <dialog ref={modal} className="glx-table-editor" aria-label="编辑表格"
    onCancel={event => { event.preventDefault(); cancel() }}>
    <header><strong>编辑表格</strong><span>Tab 切换单元格，在最后一格按 Tab 添加一行</span></header>
    <fieldset disabled={busy}>
      <div className="glx-table-tools">
        {actions.map(action => <button type="button" key={action} onClick={() => change(action)}>{action}</button>)}
      </div>
      <div className="glx-table-tools">
        <button type="button" aria-pressed={bold} onClick={() => format({ fontWeight: bold ? '400' : '700' })}>加粗</button>
        {(['left', 'center', 'right'] as const).map((align, i) => <button type="button" key={align}
          aria-pressed={style.textAlign === align} onClick={() => format({ textAlign: align })}>{['左对齐','居中','右对齐'][i]}</button>)}
        <label>文字颜色<input type="color" onChange={event => format({ color: event.target.value })} /></label>
        <label>填充颜色<input type="color" defaultValue="#ffffff" onChange={event => format({ backgroundColor: event.target.value })} /></label>
      </div>
      <div className="glx-table-scroll"><table><tbody>
        {rows.map((tr, row) => <tr key={row}>{Array.from(tr.cells).map(cell => {
          const slot = slots[cursor++]
          const label = '单元格 ' + cellName({ row: row + 1, column: slot.col + 1 })
          const active = cell === selected
          const { backgroundColor, color, fontWeight, fontStyle, textAlign } = cell.style
          return <td key={slot.col} colSpan={slot.width} rowSpan={slot.height} aria-selected={active}
            style={{ backgroundColor, color, fontWeight, fontStyle, textAlign: textAlign as 'center' }}
            onClick={() => { if (!busy) select(cell) }}>
            {active && fields.length ? fields.map((part, i) =>
              <textarea key={version + '-' + i} aria-label={label + (fields.length > 1 ? ' 第' + (i + 1) + '段' : '')}
                defaultValue={part.textContent ?? ''} rows={1}
                onCompositionStart={() => { draft.composing = true }}
                onCompositionEnd={() => { draft.composing = false }}
                onChange={event => {
                  part.textContent = event.target.value
                  if (event.target.value.includes('\n')) cell.style.whiteSpace = 'pre-wrap'
                  onDirty()
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.key !== 'Tab' && (event.key !== 'Enter' || event.shiftKey)) return
                  if (event.shiftKey ? i > 0 : i + 1 < fields.length) return
                  event.preventDefault()
                  event.stopPropagation()
                  advance(event.shiftKey)
                }} />) : cell.textContent}
          </td>
        })}</tr>)}
      </tbody></table></div>
      {!fields.length && <span>此格含联动数据或复杂内容，请回到画面中选择具体文字或数据源修改。</span>}
      {error && <div role="alert">{error}</div>}
      <footer><button type="button" onClick={cancel}>取消</button><button type="button" onClick={apply}>应用表格</button></footer>
    </fieldset>
  </dialog>
}
