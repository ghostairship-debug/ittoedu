import type { ComponentInstance } from '../../shared/contracts/component-platform/project'
import { escapeHtmlAttribute } from '../../shared/html/htmlSourceEscaping'
import type { PackedDesignLayer } from '../../shared/workbench/designArchive'

export type JumpLayer = Pick<PackedDesignLayer,
  'id' | 'name' | 'type' | 'x' | 'y' | 'width' | 'height' | 'rotation' | 'radius' | 'hidden' | 'opacity' | 'blend'>
type Board = { width: number; height: number; layers: readonly JumpLayer[] }
const start = '<!--guoling-design-jumps-->', end = '<!--/guoling-design-jumps-->'
const attr = (value: string) => escapeHtmlAttribute(value, '"')
const pct = (n: number, d: number) => n * 100 / d + '%'

// Only this generated portion of the design projection is owned by the link
// editor. It never rewrites an author's HTML or decodes the raster backdrop.
function replaceControls(html: string, change: (current: string) => string) {
  const from = html.indexOf(start), to = from < 0 ? -1 : html.indexOf(end, from)
  const current = to < 0 ? '' : html.slice(from + start.length, to)
  const next = change(current)
  if (current === next) return html
  const at = to >= 0 ? from : html.lastIndexOf('</body>')
  const block = next ? start + next + end : ''
  if (at < 0) return html + block
  return html.slice(0, at) + block + html.slice(to >= 0 ? to + end.length : at)
}

/** Match the board's object-fit:contain, including letterboxing. Buttons use
 * the same layer boxes and paint order as Studio. No private layer IDs, hidden
 * text or image data is needed to activate a published page jump. */
export function projectDesignLayerJumps(html: string, board: Board, links: Record<string, string>) {
  return replaceControls(html, () => {
    const buttons: string[] = []
    for (const layer of board.layers) {
      if (layer.hidden || !layer.opacity) continue
      const linked = Object.hasOwn(links, layer.id)
      // Studio fills both primitives before stroking. Only those opaque fills
      // can hide a lower button by geometry alone. Image and text boxes cannot.
      const solid = (layer.type === 'rectangle' || layer.type === 'ellipse') && layer.opacity === 1
        && (!layer.blend || layer.blend === 'source-over')
      if (!linked && (!solid || !buttons.length)) continue
      const { x, y, width, height, rotation } = layer
      const radius = Math.min(layer.radius, width / 2, height / 2)
      const rounding = layer.type === 'ellipse' ? '50%' : pct(radius, width) + ' / ' + pct(radius, height)
      const geometry = 'left:' + pct(x, board.width) +
        ';top:' + pct(y, board.height) + ';width:' + pct(width, board.width) + ';height:' + pct(height, board.height) +
        ';transform:rotate(' + rotation + 'deg);border-radius:' + rounding
      if (solid && buttons.length) buttons.push('<span aria-hidden="true" style="position:absolute;pointer-events:auto;' + geometry + '"></span>')
      if (linked) buttons.push('<button type="button" data-guoling-nav="scene.go" data-guoling-page-id="' + attr(links[layer.id]) +
        '" aria-label="' + attr(layer.name.trim() || '打开说明') + '" style="' + geometry + '"></button>')
    }
    if (!buttons.length) return ''
    return '<style>[data-design-controls] button{position:absolute;appearance:none;background:transparent;' +
      'padding:0;margin:0;border:0;cursor:pointer;pointer-events:auto}' +
      '[data-design-controls] button:focus-visible{outline:3px solid #1476d4;outline-offset:-3px}</style>' +
      '<div data-design-controls style="position:absolute;inset:0;container-type:size;pointer-events:none">' +
      '<div style="position:absolute;inset:0;margin:auto;overflow:hidden;width:min(100cqw,' +
      100 * board.width / board.height + 'cqh);height:min(100cqh,' + 100 * board.height / board.width + 'cqw)">' +
      buttons.join('') + '</div></div>'
  })
}

/** Copied pages and removed destinations need no board decode or rasterization.
 * Remap only the generated destination attributes, never arbitrary page text. */
export function remapDesignLayerJumps(instance: ComponentInstance,
  resolve: (sceneId: string) => string | undefined): ComponentInstance {
  const view = instance.authoring?.designView
  if (!view?.layerJumps) return instance
  const changes = new Map<string, string | undefined>()
  const targets = new Map<string, string>()
  for (const [id, scene] of Object.entries(view.layerJumps)) {
    const next = resolve(scene)
    if (next !== scene) changes.set(attr(scene), next && attr(next))
    if (next) targets.set(id, next)
  }
  if (!changes.size) return instance
  const { layerJumps: _old, ...other } = view
  const designView = targets.size ? { ...other, layerJumps: Object.fromEntries(targets) } : other
  let data = instance.data
  if (data && typeof data === 'object' && !Array.isArray(data) && typeof data.html === 'string') {
    const html = replaceControls(data.html, current => {
      const next = current.replace(/(<button [^>]*?data-guoling-page-id=")([^"]*)("[^>]*><\/button>)/g,
        (whole, prefix, scene, suffix) => {
          if (!changes.has(scene)) return whole
          const dest = changes.get(scene)
          return dest ? prefix + dest + suffix : ''
        })
      return next.includes('<button ') ? next : ''
    })
    data = { ...data, html }
  }
  return { ...instance, authoring: { ...instance.authoring, designView }, data }
}
