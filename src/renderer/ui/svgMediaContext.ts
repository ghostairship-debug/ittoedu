import { z } from 'zod'
import { pictureSnapshot } from '../documentFiles/media/pictureDrawing'
import type { MediaEditContext } from '../editing/media/MediaEditContext'
import { paint, read } from './SvgPaint'

const color = z.string().regex(/^(?:none|#[0-9a-f]{6})$/i)
const amount = z.number().finite()
const changes = z.object({
  fill: color, stroke: color, strokeWidth: amount.nonnegative(), fontSize: amount.positive(),
  opacity: amount.min(0).max(1), text: z.string(), dx: amount, dy: amount, cornerRadius: amount.nonnegative(),
}).partial().strict()

/** Render only the inert preview clone, including local images already resolved
 * by the editor. The raster is evidence, never a replacement for the drawing. */
async function snapshot(root: SVGSVGElement, width: number, height: number) {
  const clone = root.cloneNode(true) as SVGSVGElement
  clone.style.setProperty('width', width + 'px', 'important')
  clone.style.setProperty('height', height + 'px', 'important')
  const image = new Image()
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone))
  await image.decode()
  const png = await pictureSnapshot(image, { width, height, items: [] }, [])
  return { name: '当前图形.png', mimeType: 'image/png', bytes: png.image }
}

type Options = {
  id: string; version: string; label: string; layer?: SVGGraphicsElement; linked: boolean
  preview(): SVGGraphicsElement | undefined
  edit(action: (node: SVGGraphicsElement) => void): void
}

export function svgMediaContext({ id, version, label, layer, linked, preview, edit }: Options): MediaEditContext {
  const text = layer && ['text', 'tspan'].includes(layer.localName) && !layer.childElementCount
  const shape = layer?.localName !== 'image'
  const rounded = layer?.localName === 'rect'
  return {
    id, version, label,
    async capture() {
      const node = preview(), root = node?.ownerSVGElement
      if (!layer || !node || !root) throw new Error('请先在图形预览中选中一个图层。')
      const area = root.getBoundingClientRect(), box = node.getBoundingClientRect()
      const width = Math.round(area.width), height = Math.round(area.height)
      if (!width || !height) throw new Error('请等待图形预览加载。')
      const style = node.ownerDocument.defaultView!.getComputedStyle(node)
      const selected = {
        kind: layer.localName, name: layer.getAttribute('aria-label') || layer.id,
        viewport: [width, height], viewBox: root.getAttribute('viewBox'),
        bounds: [box.left - area.left, box.top - area.top, box.width, box.height].map(Math.round),
        ...(shape && { fill: style.fill, stroke: style.stroke, strokeWidth: style.strokeWidth }),
        ...(text && { text: layer.textContent, fontSize: style.fontSize, linked }),
        ...(rounded && { cornerRadius: read(layer, 'rx') }), opacity: style.opacity,
      }
      const instruction = [
        '只可更改选中的 SVG 图层。bounds 为预览像素中的左、上、宽、高。edit 只填写要修改的字段。',
        '可用 opacity (0 到 1)、dx 和 dy (父图层坐标中的相对位移)。保留事件、链接和现有矢量结构。',
        shape && 'fill 和 stroke 为 #RRGGBB 或 none，strokeWidth 为非负数。',
        rounded && 'cornerRadius 为非负数。',
        text && ('fontSize 为正数。' + (linked ? '文字与表格联动，文字内容只读。' : 'text 为替换后的纯文字。')),
        JSON.stringify(selected),
      ].filter(Boolean).join('\n')
      try {
        return { instruction, images: [await snapshot(root, width, height)] }
      } catch {
        return { instruction: instruction + '\n当前图形不能转换为预览，仅参考选中图层的属性。' }
      }
    },
    async apply(value) {
      const parsed = changes.safeParse(value)
      if (!layer || !parsed.success || !Object.keys(parsed.data).length)
        throw new Error('建议中缺少可用的图层属性，请重新提出修改要求。')
      const { fill, stroke, strokeWidth, opacity, fontSize, cornerRadius, text: content, dx = 0, dy = 0 } = parsed.data
      if (content !== undefined && linked) throw new Error('当前文字与原格联动，请修改原格或先解绑。')
      if (!text && (content !== undefined || fontSize !== undefined) || !rounded && cornerRadius !== undefined ||
          !shape && (fill !== undefined || stroke !== undefined || strokeWidth !== undefined))
        throw new Error('当前图层不支持这项修改，请重新选择合适的图层。')
      edit(node => {
        if (content !== undefined) node.textContent = content
        for (const [key, v] of Object.entries({ fill, stroke, 'stroke-width': strokeWidth, opacity, 'font-size': fontSize, rx: cornerRadius }))
          if (v !== undefined) paint(node, key, String(v))
        if (cornerRadius !== undefined && read(node, 'ry')) paint(node, 'ry', String(cornerRadius))
        if (dx || dy) node.setAttribute('transform', ('translate(' + dx + ' ' + dy + ') ' + (node.getAttribute('transform') ?? '')).trim())
      })
    },
  }
}
