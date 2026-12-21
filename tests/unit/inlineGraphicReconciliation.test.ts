// @vitest-environment node
import { expect, it } from 'vitest'
import { reconcileHtmlRewrite } from '../../src/shared/html/htmlRewrite'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'
import { UnresolvedHtmlAuthoringEdit } from '../../src/shared/html/htmlAuthoringRecords'
import { legacyHtml } from '../helpers/legacyHtml'
import type { HtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

it.each(['canvas', 'svg'])('keeps the uniquely identified %s placement through a program change', tag => {
  const art = `<${tag} id="picture"></${tag}>`
  const before = `<html><body>${art}<script>let seats=3</script></body></html>`
  const records: HtmlAuthoringRecords = { print: {
    kind: 'image', binding: { kind: 'dom', baseline: '',
      path: [{ tag: 'body', index: 1 }, { tag, index: 0, attributes: { id: 'picture' } }] },
    overrides: { geometry: { translateY: -8 } },
  } }
  const original = legacyHtml(before, records)
  const reconcile = (after: string) => reconcileHtmlRewrite(original, after).source
  const changed = reconcile(before.replace('seats=3', 'seats=4'))
  expect(changed).toContain('let seats=4')
  expect(changed).toMatch(/translate:\s*0px -8px/)
  const moved = reconcile(before.replace(art, `<div>${art}</div>`))
  expect(moved).toContain(`<div><${tag} id="picture"`)
  expect(moved).toMatch(/translate:\s*0px -8px/)
  expect(replayScriptBytes(changed) + replayScriptBytes(moved)).toBe(0)
  expect(() => reconcile(before.replace(art, art + art))).toThrow(UnresolvedHtmlAuthoringEdit)
})
