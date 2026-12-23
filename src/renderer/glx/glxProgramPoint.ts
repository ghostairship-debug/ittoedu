import type { ProjectData } from '../../core/v2/guolingProject'
import { referencedSources } from '../../shared/html/pageSources'
import type { EditorHit } from './glxSourceEditing'
import type { InlinePlacement } from './glxInlineTarget'

export function programArea(hit: EditorHit) {
  return ['canvas', 'iframe', 'object', 'embed'].includes(hit.box.at(-1)?.name ?? '')
}

// Keep a physical edge for moving the actual frame at different zooms.
export function programInterior(hit: EditorHit, x: number, y: number, sx: number, sy = sx) {
  const r = hit.rect
  return programArea(hit) && Math.min(x - r.x, r.x + r.width - x) * sx > 8 &&
    Math.min(y - r.y, r.y + r.height - y) * sy > 8
}

export function programReference(p: InlinePlacement, hit: EditorHit, project?: Pick<ProjectData, 'files'>, dx = 0, dy = 0) {
  if (!programArea(hit)) return
  const { x, y, width, height } = hit.rect
  if (!(width > 0 && height > 0)) return
  const start = { x: p.x * p.frame.clientWidth - x, y: p.y * p.frame.clientHeight - y }
  const spot = { x: start.x / width, y: start.y / height }
  const files = project && referencedSources(p.source, p.path, name => {
    const value = project.files[name]
    return typeof value === 'string' ? value : undefined
  }).files.filter(f => f.script).slice(0, 5).map(f => f.path)
  const step = hit.box.at(-1)!
  const label = step.name + (step.id ? '#' + step.id : '')
  const coords = (x: number, y: number) => '(' + Math.round(x) + ', ' + Math.round(y) + ')'
  const intent = dx || dy ? '让 AI 移到这里 · 从 ' + coords(start.x, start.y) + ' 到 ' + coords(start.x + dx, start.y + dy)
    : '指向 ' + coords(start.x, start.y)
  const hint = [intent, p.path, label, '相对区域左上角，单位 CSS 像素',
    Math.round(width) + '×' + Math.round(height), '原稿版本 ' + p.revision, ...(files ?? [])].join(' · ')
  return { hint, spot }
}
