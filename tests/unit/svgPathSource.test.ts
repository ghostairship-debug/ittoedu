// @vitest-environment node
import { expect, it } from 'vitest'
import { svgPathSource } from '../../src/shared/html/svgPathSource'
import type { HtmlAuthorHit } from '../../src/shared/html/preview/contracts'

const d = 'M0 0q10 20 30 0', moved = 'M0 0q10 40 30 0'
const def = '<defs><path id="line" d="' + d + '"/></defs>'
const use = '<use href="#line"/>'
function hit(tag: 'path' | 'use', attributes: Record<string, string> = tag === 'use' ? { href: '#line' } : { d }): HtmlAuthorHit {
  return { authorKey: 'draw-A', kind: 'image', bindingStatus: 'bound', binding: { kind: 'dom', baseline: '', path: [
    { tag: 'svg', index: 0 }, { tag, index: tag === 'use' ? 1 : 0, attributes },
  ] }, geometry: {
    frame: { width: 30, height: 20, transform: [1, 0, 0, 1, 0, 0] },
    parentToInstance: [1, 0, 0, 1, 0, 0], boxInsets: { width: 0, height: 0 }, author: {},
    svgPath: { x: 0, y: 0, d, ...(tag === 'use' && { href: '#line' }) },
  } }
}

it('edits the path once for a shared change and forks only the selected use locally', () => {
  const html = '<svg>' + def + '<use href="#line" x="5"/><use href="#line" x="40"/><textPath href="#line"/></svg>'
  const source = svgPathSource(html, hit('use', { href: '#line', x: '40' }))!
  expect(source).toMatchObject({ shared: true, local: true, uses: 3 })
  expect(source.change(moved, false).html).toBe(html.replace(d, moved))
  const local = source.change(moved, true)
  expect(local.html).toContain('<use href="#line" x="5"/><use href="' + local.value + '" x="40"/><textPath href="#line"/>')
  expect(local.html).toContain('<path id="line" d="' + d + '"/><path id="' + local.value.slice(1) + '" d="' + moved + '"/>')
})

it('does not promise a local change on a use that is itself referenced', () => {
  const html = '<svg>' + def + '<use id="copy" href="#line"/><use href="#copy"/></svg>'
  const shared = svgPathSource(html, hit('use', { id: 'copy' }))!
  expect(shared).toMatchObject({ shared: true, local: false })
  expect(() => shared.change(moved, true)).toThrow()
})

it('cannot use an occurrence number when script removed one duplicate or replaced the definition', () => {
  const draw = '<path d="' + d + '"/>'
  expect(svgPathSource('<svg>' + draw + draw + '</svg>', hit('path'))).toBeUndefined()
  expect(svgPathSource('<svg>' + def + use + use + '</svg>', hit('use'))).toBeUndefined()
  expect(svgPathSource('<svg>' + def.replace(d, moved) + use + '</svg>', hit('use'))).toBeUndefined()
})

it('retains the moved drawing and the untouched sibling when both reach the same d', () => {
  const html = '<svg><path d="' + d + '"/><path d="' + moved + '"/></svg>'
  const edit = svgPathSource(html, hit('path'))!.change(moved, false)
  expect(edit.html).toBe('<svg><path d="' + moved + '" data-cw-author-key="draw-A"/><path d="' + moved + '"/></svg>')
  const other = hit('path', { d: moved })
  other.authorKey = 'draw-B'
  other.geometry!.svgPath!.d = moved
  expect(svgPathSource(edit.html, other)!.change(d, false).html).toContain('data-cw-author-key="draw-A"/><path d="' + d + '"/>')
})
