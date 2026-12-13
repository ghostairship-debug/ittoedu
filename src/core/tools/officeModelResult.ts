import type { OfficeCalculation, OfficeContentInspection } from '../../shared/workbench/officeFiles'
import type { ToolResult } from '../../shared/workbench/tools'
import { boundedToolResult, MODEL_DELIVERY_BYTES, modelJsonFits, type ModelDeliverySource } from './modelDeliveryBudget'

/** Only the public copy changes. Keep array positions in the first pass so that
 * boundedToolResult can still give exact source paths if even the content is large. */
function compactInspection(inspection: OfficeContentInspection, dense: boolean) {
  switch (inspection.format) {
    case 'docx':
      return { ...inspection,
        paragraphs: inspection.paragraphs.map(({ runs, style: _style, ...p }) => ({
          ...(dense ? { index: p.index, text: p.text, images: p.images, numbering: p.numbering, notice: p.notice,
            editable: p.editable === false ? false : undefined, structureEditable: p.structureEditable === false ? false : undefined } : p),
          ...(runs?.some(run => run.hyperlink) ? { runs: runs.map(({ text, hyperlink }) => ({ text, hyperlink })) } : {}),
        })),
        body: inspection.body?.map(block => {
          if (block.type !== 'table') return block
          // Keep row heights and paragraph addresses in rows, even in the dense view.
          const { paragraphs: _flat, cellProperties: _styles, columnSizing, ...table } = block
          return dense ? table : { ...table, columnSizing }
        }),
      }
    case 'pptx':
      return { ...inspection, slides: inspection.slides.map(slide => ({ ...slide,
        shapes: slide.shapes.map(({ runs: _runs, paragraphs: _paragraphs, textStyle: _style, ...shape }) =>
          dense ? { shapeId: shape.shapeId, kind: shape.kind === 'shape' ? undefined : shape.kind,
            name: shape.kind === 'picture' || shape.name?.startsWith('sketch-') && !/^sketch-\d+(-dot-\d+)?$/.test(shape.name)
              ? shape.name : undefined, text: shape.text || undefined,
            cells: shape.cells, chart: shape.chart } : shape),
      })) }
    case 'xlsx':
      return { ...inspection, ...(dense ? {
        cellFormat: 'byCell 按地址给出原值或 [原值,公式,显示值]。无公式用 null，缺省尾项和空白格省略。',
      } : {}), sheets: inspection.sheets.map(sheet => {
        if (!dense) return { ...sheet, cells: sheet.cells.map(({ style: _style, numberFormatId: _id, ...cell }) => cell) }
        const { name, state, hiddenRows, hiddenColumns, autoFilter, mergedRanges, dataValidations, charts } = sheet
        const byCell = Object.fromEntries(sheet.cells
          .filter(cell => cell.value !== null || cell.formula !== undefined || cell.display !== undefined)
          .map(({ cell, value, formula, display }) => [cell, display !== undefined
            ? [value, formula ?? null, display] : formula !== undefined ? [value, formula] : value]))
        return { name, state, hiddenRows: hiddenRows?.length ? hiddenRows : undefined,
          hiddenColumns: hiddenColumns?.length ? hiddenColumns : undefined, autoFilter, mergedRanges, dataValidations, charts, byCell }
      }) }
  }
}

type Page = { anchors?: { x: number; y: number; sheet?: string; cell?: string }[] }

/** A print page often repeats a long sheet name at every text origin. */
function compactPrintPages(preview: { pages?: Page[] }, sample = false) {
  return { ...preview, pages: preview.pages?.map(page => {
    const anchors = page.anchors
    if (sample && anchors && anchors.length > 2)
      return { ...page, anchorCount: anchors.length, anchors: [anchors[0], anchors.at(-1)] }
    const sheet = anchors?.[0]?.sheet
    if (!sheet || !anchors?.every(anchor => anchor.sheet === sheet && anchor.cell)) return page
    return { ...page, sheet, anchorFields: ['x', 'y', 'cell'], anchors: anchors.map(({ x, y, cell }) => [x, y, cell]) }
  }) }
}

export function officeModelResult(name: string, result: ToolResult, source?: ModelDeliverySource): ToolResult {
  if (modelJsonFits(result, MODEL_DELIVERY_BYTES)) return result
  if (result.kind !== 'read' || !result.data || typeof result.data !== 'object' || !('inspection' in result.data))
    return boundedToolResult(name, result, source)
  const { inspection, calculation, ...metadata } = result.data as {
    inspection?: OfficeContentInspection; calculation?: OfficeCalculation; preview?: { pages?: Page[] }
  }
  if (!inspection || !Array.isArray(inspection.format === 'docx' ? inspection.paragraphs
    : inspection.format === 'xlsx' ? inspection.sheets : inspection.format === 'pptx' ? inspection.slides : undefined))
    return boundedToolResult(name, result, source)

  const modelDelivery = { complete: false, tool: name, source,
    notice: 'Office 紧凑回执，省略部分样式、布局和重复信息。完整结果保留在原工具。' }
  const reduced = { ...result, data: { ...metadata, calculation, inspection: compactInspection(inspection, false) } }
  const compact = { ...reduced, modelDelivery }
  if (modelJsonFits(compact, MODEL_DELIVERY_BYTES)) return compact

  // Cached formula values already travel with their cells. Keep explicit calculation errors.
  const summary = calculation && { engine: calculation.engine, status: calculation.status, total: calculation.values.length,
    errors: calculation.values.filter(item => item.error) }
  const dense = { ...result, modelDelivery,
    data: { ...metadata, calculation: summary, inspection: compactInspection(inspection, true) } }
  if (modelJsonFits(dense, MODEL_DELIVERY_BYTES)) return dense
  if (metadata.preview?.pages) {
    const proof = { ...dense, data: { ...dense.data, preview: compactPrintPages(metadata.preview) } }
    if (modelJsonFits(proof, MODEL_DELIVERY_BYTES)) return proof
    // Keep page identities and the requested trial ahead of optional positioning hints.
    const sample = { ...dense, modelDelivery: { ...modelDelivery,
      notice: modelDelivery.notice + '每页定位提示仅列首尾，anchorCount 为原数。' },
      data: { ...dense.data, preview: compactPrintPages(metadata.preview, true) } }
    if (modelJsonFits(sample, MODEL_DELIVERY_BYTES)) return sample
  }
  return boundedToolResult(name, reduced, source)
}
