import { Plugin } from 'prosemirror-state'
import type { Node as ProseMirrorNode } from 'prosemirror-model'
import type { EditorView } from 'prosemirror-view'
import { columnResizing, columnResizingPluginKey, TableMap, TableView, updateColumnsOnResize } from 'prosemirror-tables'
import type { DocxTableColumnSizing } from '../../../shared/workbench/docxAdvancedEditing'

const pixelsPerMillimeter = 96 / 25.4
type ResizeActions = { resize(table: number, widths: number[], version: string): Promise<boolean>; version(): string; error(message: string): void }
type Drag = { view: EditorView; document: ProseMirrorNode; table: ProseMirrorNode; dom: HTMLTableElement; colgroup: HTMLTableColElement;
  tableIndex: number; column: number; widths: number[]; next: number; version: string; startX: number; zoom: number; cleanup(): void }

class WordTableView extends TableView {
  constructor(node: ProseMirrorNode, minimum: number) { super(node, minimum); this.describe(node) }
  update(node: ProseMirrorNode) { const updated = super.update(node); if (updated) this.describe(node); return updated }
  private describe(node: ProseMirrorNode) {
    const sizing = node.attrs.columnSizing as DocxTableColumnSizing | null
    this.table.dataset.wordTableIndex = String(node.attrs.tableIndex)
    this.table.dataset.wordTableResizable = sizing?.editable ? 'true' : 'false'
    this.table.setAttribute('aria-label', `表格 ${Number(node.attrs.tableIndex) + 1}`)
    this.table.title = sizing?.message ?? '原件表格尺寸保留'
  }
}

/** Reuse PM's table view, hover handles and preview renderer. Only gesture
 * completion enters the existing OOXML owner; no PM structural step is accepted. */
export function wordTableResizing(actions: ResizeActions) {
  let active: Drag | null = null, current: EditorView | null = null
  const base = columnResizing({ View: WordTableView, cellMinWidth: 5 * pixelsPerMillimeter, defaultCellMinWidth: 50 })
  const restore = (drag: Drag) => {
    if (!drag.view.isDestroyed && drag.view.state.doc === drag.document && drag.dom.isConnected) updateColumnsOnResize(drag.table, drag.colgroup, drag.dom, 50)
  }
  function clearHandle(view: EditorView) {
    if (!view.isDestroyed && (columnResizingPluginKey.getState(view.state)?.activeHandle ?? -1) >= 0) view.dispatch(view.state.tr.setMeta(columnResizingPluginKey, { setHandle: -1 }))
  }
  function cancel(defer = false) {
    const drag = active; active = null
    if (drag) { drag.cleanup(); restore(drag) }
    const view = current
    if (view) { if (defer) queueMicrotask(() => clearHandle(view)); else clearHandle(view) }
  }
  function valid(drag: Drag) { return !drag.view.isDestroyed && drag.view.editable && drag.view.state.doc === drag.document && actions.version() === drag.version }
  const guard = new Plugin({
    props: {
      handleDOMEvents: {
        mousemove(view, event) {
          const table = event.target instanceof Element ? event.target.closest('table') : null
          if (table && table.dataset.wordTableResizable !== 'true') { if (!active) clearHandle(view); return true }
          return false
        },
        mousedown(view, event) {
          const handle = columnResizingPluginKey.getState(view.state)?.activeHandle ?? -1
          if (handle < 0) return false
          if (event.button !== 0 || !view.editable || active) return true
          const cell = view.state.doc.resolve(handle), table = cell.node(-1), sizing = table.attrs.columnSizing as DocxTableColumnSizing | null
          if (!sizing?.editable || sizing.widths.length !== TableMap.get(table).width) { clearHandle(view); return true }
          const root = view.nodeDOM(cell.before(-1)), dom = root instanceof Element ? (root.matches('table') ? root : root.querySelector('table')) as HTMLTableElement | null : null
          const colgroup = dom?.querySelector('colgroup')
          if (!dom || !colgroup) return true
          const column = TableMap.get(table).colCount(handle - cell.start(-1)), win = view.dom.ownerDocument.defaultView
          if (!win) return true
          const widths = [...sizing.widths], rectangle = dom.getBoundingClientRect(), zoom = rectangle.width / Math.max(1, dom.offsetWidth)
          if (!Number.isFinite(zoom) || zoom <= 0) return true
          const drag: Drag = { view, document: view.state.doc, table, dom, colgroup, tableIndex: Number(table.attrs.tableIndex), column, widths,
            next: widths[column], version: actions.version(), startX: event.clientX, zoom, cleanup: () => undefined }
          const move = (next: MouseEvent) => {
            if (active !== drag) return
            if (!valid(drag)) { cancel(); return }
            if (!next.buttons) { cancel(); return }
            const maximum = 558.8 - widths.reduce((total, value, index) => total + (index === column ? 0 : value), 0)
            drag.next = Math.round(Math.max(5, Math.min(maximum, widths[column] + (next.clientX - drag.startX) / zoom / pixelsPerMillimeter)) * 100) / 100
            updateColumnsOnResize(table, colgroup, dom, 50, column, drag.next * pixelsPerMillimeter)
          }
          const finish = () => {
            if (active !== drag) return
            const accepted = valid(drag); active = null; drag.cleanup(); restore(drag); clearHandle(view)
            if (!accepted || drag.next === widths[column]) return
            const next = [...widths]; next[column] = drag.next
            void actions.resize(drag.tableIndex, next, drag.version).catch(error => actions.error(error instanceof Error ? error.message : String(error)))
          }
          const escape = (key: KeyboardEvent) => { if (key.key === 'Escape') { key.preventDefault(); key.stopPropagation(); cancel() } }
          const blur = () => cancel()
          drag.cleanup = () => { win.removeEventListener('mousemove', move); win.removeEventListener('mouseup', finish); win.removeEventListener('keydown', escape, true); win.removeEventListener('blur', blur) }
          active = drag
          view.dispatch(view.state.tr.setMeta(columnResizingPluginKey, { setDragging: { startX: event.clientX, startWidth: widths[column] * pixelsPerMillimeter } }))
          win.addEventListener('mousemove', move); win.addEventListener('mouseup', finish); win.addEventListener('keydown', escape, true); win.addEventListener('blur', blur)
          event.preventDefault(); return true
        },
      },
    },
    view(view) {
      current = view
      return {
        update(next) {
          if (active && !valid(active)) cancel(true)
          const handle = columnResizingPluginKey.getState(next.state)?.activeHandle ?? -1
          if (handle < 0) return
          const cell = next.state.doc.resolve(handle), table = cell.node(-1), column = TableMap.get(table).colCount(handle - cell.start(-1))
          for (const element of next.dom.querySelectorAll('.column-resize-handle')) {
            element.setAttribute('role', 'separator'); element.setAttribute('aria-orientation', 'vertical')
            element.setAttribute('aria-label', `表格 ${Number(table.attrs.tableIndex) + 1} 第 ${column + 1} 列宽拖动柄`)
          }
        },
        destroy() { const drag = active; active = null; drag?.cleanup(); current = null },
      }
    },
  })
  return { plugins: [guard, base], cancel: () => cancel() }
}
