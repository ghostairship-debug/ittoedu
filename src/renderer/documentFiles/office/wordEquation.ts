import { renderDocumentMath } from '../../../shared/document/render'
import type { DocxEquation } from '../../../shared/workbench/officeFiles'

/** Read-only projection. Only the DOCX stores Office math and its relationships. */
export function wordEquation(document: Document, equation: DocxEquation, report?: (notice: string) => void) {
  const span = document.createElement('span')
  span.setAttribute('contenteditable', 'false')
  span.setAttribute('aria-label', equation.accessibleText)
  if (equation.latex) {
    try {
      span.innerHTML = renderDocumentMath(equation.latex)
      return span
    } catch { /* Keep the original formula and identify the unavailable projection. */ }
  }
  span.textContent = '〔此公式请在 Word 原件中查看〕'
  report?.('部分公式无法在流动正文中显示，已保留在 Word 原件中。')
  return span
}
