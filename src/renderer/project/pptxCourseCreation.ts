import { fitPptxCanvas, type PptxImportIssue } from '../../shared/workbench/pptxImport'
import { openPptxPackage, PptxImportError, pptxReject, pptxRelationshipId, xmlAll, xmlFirst, type PptxPackage } from './pptxPackage'
import { inspectPptxChart } from './pptxChartImport'
import { expandPptxDiagram } from './pptxDiagramImport'
import { parsePptxEquation } from './pptxEquationImport'
import { pptxMediaInspector } from './pptxMediaImport'

export function pptxCourseCanvas(bytes: Uint8Array) {
  return presentationSize(openPptxPackage(bytes))
}

function presentationSize(pkg: PptxPackage) {
  const presentation = pkg.xml('ppt/presentation.xml')
  const size = xmlFirst(presentation, 'sldSz')
  const width = Number(size?.getAttribute('cx')), height = Number(size?.getAttribute('cy'))
  if (!(width > 0 && height > 0)) pptxReject('页面尺寸', '页面宽高必须大于零')
  return fitPptxCanvas(width, height)
}

/** Collect page-specific caveats while keeping every original part. A single
 * damaged slide must not prevent importing the rest of a readable package. */
export async function inspectPptxCourse(bytes: Uint8Array) {
  const pkg = openPptxPackage(bytes)
  const inspectMedia = pptxMediaInspector(pkg)
  const canvas = presentationSize(pkg)
  const presentation = pkg.xml('ppt/presentation.xml')
  const ids = xmlAll(presentation, 'sldId')
  const relationships = new Map(pkg.relationships('ppt/presentation.xml').map(rel => [rel.id, rel]))
  const issues: PptxImportIssue[] = []
  const available = new Map<string, Document>()
  const parts = ids.map((slide, i) => {
    try {
      const rel = relationships.get(pptxRelationshipId(slide))
      if (!rel || rel.external || !rel.type.endsWith('/slide')) pptxReject('损坏关系', '找不到原幻灯片')
      available.set(rel.target, pkg.xml(rel.target))
      return rel.target
    } catch (error) {
      issues.push({ page: i + 1, type: '幻灯片', message: error instanceof Error ? error.message : '无法读取原幻灯片' })
    }
  })
  if (!available.size) throw new PptxImportError([...issues, { type: '页面', message: '演示文稿没有可读取的幻灯片' }])
  for (const [index, part] of parts.entries()) {
    if (!part) continue
    const page = index + 1
    const slide = available.get(part)!
    const report = (error: unknown) => {
      if (error instanceof PptxImportError) issues.push(...error.issues.map(issue => ({ ...issue, page })))
      else issues.push({ page, type: '预览', message: error instanceof Error ? error.message : '请在原件中核对本页。' })
    }
    try {
      if (['0', 'false'].includes(slide.documentElement.getAttribute('show') ?? ''))
        issues.push({ page, type: '隐藏页', message: '原件中的隐藏页仍可从工程预览打开。' })
      await inspectMedia(slide, part, page, issues)
      for (const row of xmlAll(slide, 'tr')) {
        const cells = xmlAll(row, 'tc')
        if (cells.some((cell, i) => Number(cell.getAttribute('gridSpan')) > 1
          && !['1', 'true'].includes(cells[i + 1]?.getAttribute('hMerge') ?? ''))) {
          issues.push({ page, type: '合并表格', message: '合并单元格的结构不完整，请核对原始表格。' })
          break
        }
      }
      for (const rel of pkg.relationships(part)) {
        if (rel.type.endsWith('/slide') && !available.has(rel.target))
          issues.push({ page, type: '超链接', message: '目标页无法读取，请核对原件。' })
        if (!rel.external && rel.type.endsWith('/notesSlide') && xmlAll(pkg.xml(rel.target), 'sp').some(node =>
          xmlFirst(node, 'ph')?.getAttribute('type') === 'body' && xmlAll(node, 't').some(run => run.textContent?.trim())))
          issues.push({ page, type: '演讲者备注', message: '备注保留在演示文稿原件中。' })
      }
      for (const frame of xmlAll(slide, 'graphicFrame')) {
        try {
          inspectPptxChart(frame, pkg, part)
          if (xmlFirst(frame, 'relIds')) expandPptxDiagram(frame, pkg, part)
          if (xmlFirst(frame, 'oleObj')) {
            const formula = parsePptxEquation(frame, pkg, part, 1, { x: 0, y: 0 })
            if (formula) issues.push({ page, type: '旧版公式', message: formula.name + ' 保留为原始 OLE 公式，预览可能受限。' })
          }
        } catch (error) { report(error) }
      }
    } catch (error) { report(error) }
  }
  return { canvas, issues }
}
