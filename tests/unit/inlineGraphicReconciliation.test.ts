// @vitest-environment node
import { expect, it } from 'vitest'
import { reconcileSourceAuthoring } from '../../src/main/workbench/contentApply/applyService'
import type { HtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

it.each(['canvas', 'svg'])('keeps the uniquely identified %s placement through a program change', tag => {
  const art = `<${tag} id="picture"></${tag}>`
  const before = `<html><body>${art}<script>let seats=3</script></body></html>`
  const records: HtmlAuthoringRecords = { print: {
    kind: 'image', binding: { kind: 'dom', baseline: '',
      path: [{ tag: 'body', index: 1 }, { tag, index: 0, attributes: { id: 'picture' } }] },
    overrides: { geometry: { translateY: -8 } },
  } }
  const reconcile = (after: string) => reconcileSourceAuthoring(before, after, records, undefined, { conflicts: new Set() })
  expect(reconcile(before.replace('seats=3', 'seats=4'))).toEqual({ records, unresolved: [] })
  const moved = reconcile(before.replace(art, `<div>${art}</div>`))
  expect(moved.unresolved).toEqual([])
  expect(moved.records.print.binding.path.map(step => step.tag)).toEqual(['body', 'div', tag])
  expect(moved.records.print.overrides.geometry?.translateY).toBe(-8)
  expect(reconcile(before.replace(art, art + art)).unresolved).toEqual(['print'])
})
