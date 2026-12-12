import { componentContainers, componentSurfaces } from '../../shared/contracts/component-platform/project'
import type { CourseProjectV10, ComponentEdit, ComponentSurface } from '../../shared/contracts/component-platform'
import type { FlowImportResult } from '../../shared/workbench/flowImportDesktop'
import { applyComponentOperation, captureComponentOperation } from '../../core/drivers/courseV10Operations'
import { parseTableData } from '../../components/table/data'
import { flowDocumentEdits } from '../../core/components/document/flowDocumentProjection'

/** Adds an independent native page; existing pages, states, shared layers and hand layouts are retained. */
export function planFlowImport(project: CourseProjectV10, imported: FlowImportResult) {
  const design = componentContainers(project).find(surface => surface.kind === 'slide')?.designSize ?? componentContainers(project).find(surface => surface.designSize)?.designSize ?? { width: 1280, height: 720 }
  const surface: ComponentSurface = { id: crypto.randomUUID(), title: imported.surfaceTitle ?? imported.name.replace(/\.(docx?|md|markdown|txt)$/i, ''), kind: 'flow', childIds: [],
    designSize: design, flow: { layout: { widthMode: 'reading', readingWidth: design.width, wideContentWidth: design.width } } }
  const edits: ComponentEdit[] = [...imported.assets.map(entry => ({ type: 'asset.add' as const, asset: entry.asset, bytes: entry.bytes })), { type: 'surface.insert', surface, index: componentSurfaces(project).length }]
  const prepared = applyComponentOperation(project, captureComponentOperation(project, edits))
  const body = flowDocumentEdits(prepared, surface.id, imported.blocks)
  // Apply table geometry to the same pending insertion. Later Flow text edits retain these cell identities.
  if (imported.tableLayouts) for (const edit of body) {
    if (edit.type !== 'instance.insert') continue
    for (const instance of edit.instances) {
      const layout = imported.tableLayouts[instance.id]
      if (!layout) continue
      const data = parseTableData(instance.data)
      for (const column of data.columns) column.width = layout.widths[column.id] ?? column.width
      for (const row of data.rows) {
        row.height = layout.heights[row.id] ?? row.height
        for (const cell of row.cells) {
          const style = layout.cells[row.id]?.[cell.columnId]
          if (style) cell.style = style
        }
      }
      instance.data = JSON.parse(JSON.stringify(parseTableData(data)))
    }
  }
  edits.push(...body)
  return { surfaceId: surface.id, edits }
}
