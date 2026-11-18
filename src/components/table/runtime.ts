import { mountDocumentInlineComponents } from '../../shared/document/textInteraction'
import type { ComponentInstance, ComponentRuntimeImplementation, JsonValue } from '../../shared/contracts/component-platform'
import { parseTableData } from './data'
import { layoutTable, renderTableSvg } from './render'
import { outputTableHtml } from './output'

export const tableRuntimeImplementation: ComponentRuntimeImplementation = {
  mount({ instance: initial, scope, root, inline, authoring }) {
    let instance = initial, disposed = false, element: HTMLElement | undefined
    let releaseInline: (() => void) | undefined
    let authorFields: (() => void)[] = []
    const releaseFields = () => { authorFields.forEach(release => release()); authorFields = [] }
    const paint = () => {
      if (disposed || !scope.isActive() || scope.signal.aborted || !root) return
      const data = parseTableData(instance.data)
      const width = instance.frame?.width ?? data.columns.reduce((sum, column) => sum + column.width, 0)
      const height = instance.frame?.height ?? data.rows.reduce((sum, row) => sum + row.height, 0)
      const next = root.ownerDocument.createElement('div')
      next.innerHTML = data.caption || data.columns.some(column=>column.header) || data.rows.some(row=>row.cells.some(cell=>cell.content))
        ? outputTableHtml(data,{width,height}) : renderTableSvg(data, width, height, instance.id)
      root.replaceChildren(next)
      const previous = releaseInline; releaseInline = mountDocumentInlineComponents(next, inline); previous?.()
      scope.events.emit('__runtime.text-ranges', { instanceId: instance.id })
      element = next
      releaseFields()
      for (const cell of layoutTable(data, { width, height }).cells) {
        const rowIndex = data.rows.findIndex(row => row.cells.some(value => value.id === cell.id))
        const cellIndex = rowIndex < 0 ? -1 : data.rows[rowIndex].cells.findIndex(value => value.id === cell.id)
        const value = rowIndex < 0 ? data.columns.find(column => column.id === cell.columnId)?.header
          : data.rows[rowIndex].cells[cellIndex].content ?? data.rows[rowIndex].cells[cellIndex].text
        const path = rowIndex < 0 ? ['columns', String(data.columns.findIndex(column => column.id === cell.columnId)), 'header']
          : ['rows', String(rowIndex), 'cells', String(cellIndex), data.rows[rowIndex].cells[cellIndex].content ? 'content' : 'text']
        if (value === undefined || !authoring) continue
        const s = cell.style
        authorFields.push(authoring.register({ kind: 'text', dataPath: path, authorKey: `native:table-${rowIndex < 0 ? 'header' : 'cell'}:${cell.id}`,
          initialValue: structuredClone(value) as JsonValue,
          localBounds: { width: cell.width, height: cell.height, transform: [1, 0, 0, 1, cell.x, cell.y] },
          textStyle: { 'font-family': s.fontFamily, 'font-size': `${s.fontSize}px`, color: s.textColor,
            'font-weight': s.bold ? '700' : '400', 'font-style': s.italic ? 'italic' : 'normal', 'text-align': s.horizontalAlign, 'line-height': '1.2', 'white-space': 'pre-wrap' } }))
      }
    }
    const dispose = () => { if (disposed) return; disposed = true; releaseInline?.(); releaseFields(); element?.remove(); element = undefined }
    scope.cleanup(dispose)
    paint()
    return {
      update(next: ComponentInstance) { instance = next; paint() },
      updatePlacement(frame) { instance = { ...instance, frame }; paint() },
      dispose,
    }
  },
}
