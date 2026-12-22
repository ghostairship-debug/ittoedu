import { expect, it } from 'vitest'
import { inspectHtmlSource } from '../../../src/shared/html/htmlSourceStructure'
import { resizeHit } from '../../../src/renderer/glx/glxResizeHit'
import type { EditorHit } from '../../../src/renderer/glx/glxSourceEditing'

function enlarge(html: string, tag = 'button', imageIndex?: number) {
  const step = (name: string, index: number, id = '') => ({ name, index, id, className: '' })
  const path = [step('html', 0), step('body', 1), step(tag, 0, 'target')]
  const hit: EditorHit = {
    type: 'glx.edit.hit', request: 1, path, box: path, imageIndex, inverse: [1, 0, 0, 1], display: 'block', translate: 'none',
    rect: { x: 30, y: 20, width: 140, height: 40 }, resize: { x: 100, y: 40, scaleX: 1, scaleY: 1, scaleZ: 1 },
  }
  return resizeHit(html, inspectHtmlSource(html), hit, 1.5)
}

it('scales a non-interactive illustration without replacing authored CSS or variable bindings', () => {
  const html = '<img id="target" style="--zoom:1;transform:rotate(4deg);scale:var(--zoom) !important" alt="地图">'
  // A runtime insertion at the same visual position must not take this source image.
  expect(() => enlarge(html, 'img')).toThrow(/源码位置/)
  const scaled = enlarge(html, 'img', 0)
  expect(scaled).toContain('--zoom:1;transform:rotate(4deg)')
  expect(scaled).toContain('scale: calc(var(--zoom) * 1.5) !important')
})

it.each([
  ['<canvas id="target"></canvas><script>target.onclick=e=>{ if(e.offsetX<10)target.hidden=true }</script>', 'canvas', /Canvas/],
  ['<button id="target">看图</button><div data-hit-for="target" style="position:absolute;opacity:0"></div>', 'button', /热区/],
  ['<button id="target">看图</button><script>document.onclick=e=>{ if(e.clientX<10)target.hidden=true }</script>', 'button', /坐标/],
  ['<button id="target">看图</button><script>target.style.scale="2"</script>', 'button', /覆写/],
  ['<button id="target">看图</button><style>button[style]{scale:2 !important}</style>', 'button', /覆盖/],
])('leaves the source alone when the enlarged click region cannot be trusted (%s)', (html, tag, reason) => {
  expect(() => enlarge(html, tag)).toThrow(reason)
})
