import type { PlotPaint } from '../../components/web/paintHit'
import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'

const labels = { 'border-left': '左边线', 'border-right': '右边线', 'border-top': '上边线', 'border-bottom': '下边线', background: '背景' }

// The selected mark is a runtime instance. Editing a matching stylesheet
// edits the shared rule, never just one of the generated instances.
export function plotColors(html: string, paints: PlotPaint[]) {
  if (!paints.length) return []
  const { rules } = inspectHtmlSource(html)
  return paints.flatMap(({ selector, property: name, declaration, count }) => {
    const kind = name.replace(/-color$/, '')
    if (!Object.hasOwn(labels, kind) || !declaration || name !== kind + '-color') return []
    const matches = rules.flatMap(rule => {
      if (rule.selector !== selector) return []
      const css = document.createElement('span').style
      css.cssText = rule.declarations
      const value = css.getPropertyValue(name)
      if (value !== declaration || value === 'currentcolor') return []
      const priority = css.getPropertyPriority(name)
      return [{
        selector, count, value, name, label: labels[kind as keyof typeof labels] + '颜色',
        change(color: string) {
          // Keep the original widths, border pattern and background layers.
          const patch = { [name]: color + (priority ? ' !important' : '') }
          const result = applyHtmlSourceEdit(html, { type: 'stylesheet', target: rule.address, patch })
          if (!result.ok) throw Error(result.message)
          return result.source
        },
      }]
    })
    return matches.length === 1 ? matches : []
  })
}
