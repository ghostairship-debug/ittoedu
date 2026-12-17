import { mountDocumentInlineComponents } from '../../shared/document/textInteraction'
import type { ComponentInstance, ComponentRuntimeImplementation, JsonValue } from '../../shared/contracts/component-platform'
import { canFillTableCell, parseTableData, tableTrialCellIds, TABLE_TRIAL_STATE, type TableTrial } from './data'
import { layoutTable, renderTableSvg } from './render'
import { outputTableHtml } from './output'

export const tableRuntimeImplementation: ComponentRuntimeImplementation = {
  mount({ instance: initial, scope, root, inline, authoring }) {
    let instance = initial, disposed = false, element: HTMLElement | undefined
    const reader = (dom: Document) => {
      const bar = dom.createElement('div'), label = dom.createElement('label')
      const name = dom.createElement('span'), select = dom.createElement('select')
      const reset = dom.createElement('button'), status = dom.createElement('span')
      const key = TABLE_TRIAL_STATE + initial.id
      let current: TableTrial, playing = false
      bar.style.cssText = 'display:flex;align-items:center;gap:8px;height:44px;padding:0 6px;box-sizing:border-box;background:#f1f5f9;color:#183348;font:15px/1.2 system-ui,sans-serif;overflow:auto;pointer-events:auto'
      label.style.cssText = 'min-width:0;display:flex;align-items:center;gap:6px;flex:1'
      name.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
      status.style.whiteSpace = 'nowrap'
      status.setAttribute('role', 'status')
      reset.type = 'button'
      select.style.cssText = reset.style.cssText = 'height:34px;padding:0 7px;border:1px solid #9caeb8;border-radius:6px;color:inherit;background:white;font:inherit;white-space:nowrap;flex-shrink:0'
      label.append(name, select)
      bar.append(label, status, reset)
      const enable = () => {
        select.disabled = !playing
        reset.disabled = !playing || current?.value === current?.original
      }
      const off = scope.events.subscribe('__runtime.playing', value => { playing = value === true; enable() })
      select.addEventListener('change', () => {
        if (playing && scope.isActive()) scope.state.set(key, Number(select.value))
      })
      reset.addEventListener('click', () => {
        if (playing && scope.isActive()) scope.state.set(key, current.original)
      })
      return {
        bar,
        update(trial: TableTrial) {
          if (!current || current.minimum !== trial.minimum || current.maximum !== trial.maximum) {
            select.replaceChildren()
            for (let i = trial.minimum; i <= trial.maximum; i++) {
              const option = dom.createElement('option')
              option.value = option.textContent = String(i)
              select.append(option)
            }
          }
          current = trial
          name.title = name.textContent = trial.readerLabel!
          select.value = String(trial.value)
          status.textContent = trial.value === trial.original ? '原值' : '试算'
          reset.textContent = '恢复 ' + trial.original
          enable()
        },
        dispose() { off(); bar.remove() },
      }
    }
    let controls: ReturnType<typeof reader> | undefined
    const readerFields = new Set<HTMLTextAreaElement>()
    let playing = false
    const offPlaying = scope.events.subscribe('__runtime.playing', value => {
      playing = value === true
      for (const field of readerFields) field.hidden = !playing
    })
    let releaseInline: (() => void) | undefined
    let authorFields: (() => void)[] = []
    const releaseFields = () => { authorFields.forEach(release => release()); authorFields = [] }
    const paint = () => {
      if (disposed || !scope.isActive() || scope.signal.aborted || !root) return
      const data = parseTableData(instance.data)
      const width = instance.frame?.width ?? data.columns.reduce((sum, column) => sum + column.width, 0)
      const fullHeight = instance.frame?.height ?? data.rows.reduce((sum, row) => sum + row.height, 0)
      if (data.trial?.readerLabel) {
        controls ??= reader(root.ownerDocument)
        controls.update(data.trial)
      } else { controls?.dispose(); controls = undefined }
      const height = controls && instance.frame ? Math.max(1, fullHeight - 44) : fullHeight
      const next = root.ownerDocument.createElement('div')
      next.innerHTML = data.caption || data.columns.some(column=>column.header) || data.rows.some(row=>row.cells.some(cell=>cell.content))
        ? outputTableHtml(data,{width,height}) : renderTableSvg(data, width, height, instance.id)
      if (controls) {
        next.style.cssText = 'line-height:0;height:' + height + 'px;overflow:auto'
        if (controls.bar.parentElement === root && element?.parentElement === root) element.replaceWith(next)
        else root.replaceChildren(next, controls.bar)
      } else root.replaceChildren(next)
      const previous = releaseInline; releaseInline = mountDocumentInlineComponents(next, inline); previous?.()
      scope.events.emit('__runtime.text-ranges', { instanceId: instance.id })
      element = next
      releaseFields()
      readerFields.clear()
      const controlled = data.trial && tableTrialCellIds(data.trial)
      let richCells: Map<string | undefined, HTMLElement> | undefined
      for (const cell of layoutTable(data, { width, height }).cells) {
        if (controlled?.has(cell.id)) continue
        const rowIndex = data.rows.findIndex(row => row.cells.some(value => value.id === cell.id))
        const cellIndex = rowIndex < 0 ? -1 : data.rows[rowIndex].cells.findIndex(value => value.id === cell.id)
        const body = data.rows[rowIndex]?.cells[cellIndex]
        if (body?.readerFill && canFillTableCell(body, cell.isHeader, controlled)) {
          // Keep the response in this playback across slide switches and trial repaints.
          const key = 'table.fill:' + JSON.stringify([instance.id, cell.id])
          const field = next.ownerDocument.createElement('textarea')
          const previousValue = scope.state.get(key)
          field.hidden = !playing
          field.autocomplete = 'off'
          field.value = typeof previousValue === 'string' ? previousValue : ''
          field.placeholder = '填写 · 刷新清空'
          field.title = '填写内容只在本次打开时保留，刷新后清空。'
          field.setAttribute('aria-label', `第 ${cell.rowIndex + 1} 行第 ${cell.columnIndex + 1} 列填写，刷新后清空`)
          field.addEventListener('input', () => {
            if (playing && scope.isActive()) scope.state.set(key, field.value)
          })
          richCells ??= new Map(Array.from(next.querySelectorAll<HTMLElement>('td[data-table-cell-id]'),
            node => [node.dataset.tableCellId, node] as const))
          const td = richCells.get(cell.id), host = td ?? next
          host.style.position = 'relative'
          field.style.cssText = 'position:absolute;box-sizing:border-box;margin:0;resize:none;padding:3px 6px;border-radius:4px;border:1px dashed #33728c;color:#133949;background:#f2fbff;pointer-events:auto;line-height:1.25'
          field.style.fontFamily = cell.style.fontFamily
          field.style.fontSize = cell.style.fontSize + 'px'
          field.style.textAlign = cell.style.horizontalAlign
          field.style.left = (td ? 2 : cell.x + 2) + 'px'
          field.style.top = (td ? 2 : cell.y + 2) + 'px'
          field.style.width = td ? 'calc(100% - 4px)' : cell.width - 4 + 'px'
          field.style.height = td ? 'calc(100% - 4px)' : cell.height - 4 + 'px'
          host.append(field)
          readerFields.add(field)
        }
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
    const dispose = () => { if (disposed) return; disposed = true; offPlaying(); readerFields.clear(); releaseInline?.(); releaseFields(); controls?.dispose(); element?.remove(); element = undefined }
    scope.cleanup(dispose)
    paint()
    return {
      update(next: ComponentInstance) { instance = next; paint() },
      updatePlacement(frame) { instance = { ...instance, frame }; paint() },
      dispose,
    }
  },
}
