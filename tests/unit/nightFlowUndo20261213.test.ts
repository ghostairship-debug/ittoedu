import { TextSelection } from 'prosemirror-state'
import { expect, it, vi } from 'vitest'
import { TABLE_DEFINITION } from '../../src/components/table/adapters'
import { createTableData } from '../../src/components/table/data'
import { projectFlowDocument } from '../../src/core/components/document/flowDocumentProjection'
import { createLayoutEditor } from '../../src/renderer/document/editorSession'
import { prepareFlowDocumentResourceTransaction } from '../../src/renderer/document/flowDocumentResources'
import { plainDocumentText } from '../../src/shared/document/content'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { createTestProjectFromLegacy } from '../helpers/glxWorkFixture'

it('undoes and redoes one Flow grid paste across a rowspan and reopens the saved GLX with adjacent cells intact', async () => {
  const data = createTableData({ rows: 3, columns: 3 })
  data.headerEnabled = false
  const before = [['旧甲', '旧乙', '右一'], ['', '旧丙', '右二'], ['', '下方', '右三']]
  data.rows.forEach((row, i) => row.cells.forEach((cell, j) => { cell.text = before[i][j] }))
  data.merges = [{ rowIds: data.rows.map(row => row.id), columnIds: [data.columns[0].id] }]
  const project = createTestProjectFromLegacy({
    schemaVersion: 10, id: 'flow-paste', revision: 0, title: '粘贴表格',
    definitions: { [TABLE_DEFINITION.id]: TABLE_DEFINITION },
    instances: { grid: { id: 'grid', definitionId: TABLE_DEFINITION.id, data: JSON.parse(JSON.stringify(data)) } },
    surfaces: [{ id: 'flow', kind: 'flow', title: '正文', childIds: ['grid'] }],
    global: { underlay: [], overlay: [] }, assets: {},
  })
  const host = await createV10StoreHost(project)
  const { bridge, first } = host, { documentId } = first
  const diagnostic = vi.fn()
  const editor = createLayoutEditor(document.createElement('div'), {
    document: projectFlowDocument(project, 'flow'), revision: '0', presentation: 'flow', diagnostic,
    undo: () => bridge.undo(documentId), redo: () => bridge.redo(documentId),
    async change(next, operation) {
      const plan = prepareFlowDocumentResourceTransaction(bridge.captureTarget(documentId), 'flow', next.content.blocks,
        [], operation.rangeProjection, operation.changedBlockIds)
      await bridge.editCaptured(bridge.capture(plan.edits, plan.target, plan.readPaths), operation.historyGroup)
      return true
    },
  })
  function checkTable(current: typeof project, pasted: boolean) {
    const [table] = projectFlowDocument(current, 'flow').content.blocks
    if (table.type !== 'table') throw new Error('Expected a Flow table')
    expect(table.columns.map(column => column.id)).toEqual(data.columns.map(column => column.id))
    expect(table.rows.map(row => row.id)).toEqual(data.rows.map(row => row.id))
    expect(table.rows.map(row => table.columns.map(column => plainDocumentText(row.cells[column.id])))).toEqual(
      pasted ? [['甲', '乙', '右一'], ['丙', '', '右二'], ['', '下方', '右三']] : before)
    expect(table.merges).toEqual(pasted
      ? [{ rowIds: [data.rows[0].id, data.rows[1].id], columnIds: [data.columns[1].id] }] : data.merges)
  }
  try {
    editor.setInputActive(true)
    const { view } = editor
    view.setProps({ handleScrollToSelection: () => true })
    let start = -1
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'slot' && start < 0) start = pos + 1
    })
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start)))
    const html = '<table><tr><td>甲</td><td rowspan="2">乙</td></tr><tr><td>丙</td></tr></table>'
    const event = new Event('paste', { cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) => type === 'text/html' ? html : '' } })
    view.pasteHTML(html, event as ClipboardEvent)
    const accepted = await editor.drain()
    expect(diagnostic).not.toHaveBeenCalled()
    expect(accepted).toBe(true)
    expect(first.read()).toMatchObject({ undoDepth: 1, redoDepth: 0 })
    checkTable(host.model().project, true)
    await bridge.undo(documentId)
    expect(first.read()).toMatchObject({ undoDepth: 0, redoDepth: 1 })
    checkTable(host.model().project, false)
    await bridge.redo(documentId)
    expect(first.read()).toMatchObject({ undoDepth: 1, redoDepth: 0 })
    checkTable(host.model().project, true)

    expect(await bridge.save(false, undefined, documentId)).toBe(true)
    expect(await bridge.close(documentId)).toBe(true)
    const reopened = await host.api.open('saved.glx')
    expect(reopened.documentId).not.toBe(documentId)
    if (reopened.model.kind !== 'course-v10') throw new Error('Expected a reopened GLX project')
    checkTable(reopened.model.project, true)
  } finally {
    editor.destroy()
    bridge.dispose()
  }
})
