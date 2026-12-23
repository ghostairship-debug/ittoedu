import { useId, useLayoutEffect, useRef } from 'react'
import { AlignLeft, ArrowRight, Circle, Diamond, FolderOpen, MessageSquareText, Minus, Plus, RectangleHorizontal, Route, Sigma, Table2, Triangle, Type } from 'lucide-react'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import { escapeHtmlText } from '../../shared/html/htmlSourceEscaping'

type Page = ProjectData['deck']['pages'][number]
type Block = ProjectData['canvas']['blocks'][number]
const choices = [
  ['文字', Type], ['正文', AlignLeft], ['表格', Table2], ['公式', Sigma], ['矩形', RectangleHorizontal], ['圆形', Circle],
  ['三角形', Triangle], ['菱形', Diamond], ['线段', Minus], ['箭头', ArrowRight], ['折线', Route], ['标注', MessageSquareText],
] as const
type Shape = typeof choices[number][0]

const textStyle = 'margin:0;font:32px/1.4 system-ui;white-space:pre-wrap;overflow-wrap:anywhere'

export function artwork(kind: Shape, text?: string) {
  const html = (style: string, content: string) => '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>' + kind +
    '</title><style>html,body{height:100%;margin:0}body{font:20px/1.4 system-ui;color:#193c40}' + style + '</style><body>' + content + '</body></html>'
  if (kind === '文字') return html('p{' + textStyle + '}', '<p>' + escapeHtmlText(text ?? '双击输入文字') + '</p>')
  if (kind === '正文') return html('article{line-height:1.75}p{margin:0 0 .65em;min-height:1.5em}',
    '<article><p>先写下你想说明的观点。</p><p>再用一个具体的例子展开说明。</p></article>')
  if (kind === '公式') return html('body{display:grid;place-items:center;font-size:24px}', '<span role="math" aria-label="勾股定理">\\(a^2+b^2=c^2\\)</span>')
  if (kind === '标注') return html('aside{box-sizing:border-box;background:#e4f5f0;border-left:4px solid #178779;padding:10px 14px}', '<aside>在这里添加标注</aside>')
  if (kind === '表格') return html('table{width:100%;height:100%;border-collapse:collapse}td,th{padding:6px;border:1px solid #abc6c0;text-align:left}th{background:#e4f5f0}',
    '<table><tr><th>项目</th><th>数值</th><th>说明</th></tr><tr><td>A</td><td>1</td><td>说明一</td></tr><tr><td>B</td><td>2</td><td>说明二</td></tr></table>')
  const line = 'fill="none" stroke="#218a7c" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"'
  const [size, drawing] = {
    '矩形': ['260 150', '<rect x="3" y="3" width="254" height="144" rx="8" fill="#218a7c"/>'],
    '圆形': ['132 132', '<circle cx="66" cy="66" r="63" fill="#218a7c"/>'],
    '三角形': ['160 150', '<polygon points="80,4 156,146 4,146" fill="#218a7c"/>'],
    '菱形': ['160 150', '<polygon points="80,4 156,75 80,146 4,75" fill="#218a7c"/>'],
    '线段': ['260 64', '<line x1="6" y1="32" x2="254" y2="32" ' + line + '/>'],
    '折线': ['260 150', '<polyline points="6,128 128,128 128,22 254,22" ' + line + '/>'],
    '箭头': ['260 64', '<defs><marker id="arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">' +
      '<path d="M0 0 L6 3 0 6 1 3Z" fill="#218a7c"/></marker></defs><line x1="8" y1="32" x2="246" y2="32" marker-end="url(#arrow)" ' + line + '/>'],
  }[kind]
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + '" preserveAspectRatio="none">' + drawing + '</svg>'
}

type Point = { x: number; y: number }

export function prepareArtwork(project: ProjectData, page: Page, kind: Shape, point?: Point, text?: string) {
  const source = artwork(kind, text)
  const ext = source.startsWith('<svg') ? 'svg' : 'html'
  const names = new Set([...Object.keys(project.files), ...(project.manifest.media ?? [])].map(name => name.toLowerCase()))
  let index = 1
  while (names.has(`${kind}-${index}.${ext}`)) index++
  const path = `${kind}-${index}.${ext}`
  const blocks = blocksForPage(project, page.id)
  let w = Math.min(page.width, kind === '圆形' ? 132 : kind === '表格' ? 420 : kind === '正文' ? 480
    : kind === '三角形' || kind === '菱形' ? 160 : 260)
  let h = Math.min(page.height, kind === '圆形' ? w : ['文字','标注','箭头','线段','公式'].includes(kind) ? 64 : 150)
  if (text) {
    // Use the same line wrapping as the original. Even a short question
    // may need more than the single line of the blank text placeholder.
    const measure = document.createElement('div')
    measure.style.cssText = textStyle + ';position:fixed;visibility:hidden;width:max-content;max-width:' + page.width + 'px'
    measure.textContent = text
    document.body.appendChild(measure)
    w = Math.min(page.width, Math.max(w, measure.offsetWidth + 2))
    h = Math.min(page.height, Math.max(h, measure.offsetHeight + 2))
    measure.remove()
  }
  const z = Math.max(0, ...blocks.map(block => block.frame.z)) + 1
  let x = (page.width - w) / 2, y = (page.height - h) / 2
  // Try the nearest open slot before cascading on a crowded canvas.
  const neighbors = blocks.filter(b => !b.hidden && !b.global).map(b => b.frame)
  const clear = (left: number, top: number) => !neighbors.some(b =>
    left < b.x + b.w && left + w > b.x && top < b.y + b.h && top + h > b.y)
  if (point) {
    x = point.x - w / 2
    y = point.y - h / 2
  } else if (!clear(x, y)) {
    const slots = neighbors.flatMap(b => [[x, b.y + b.h + 16], [x, b.y - h - 16], [b.x + b.w + 16, y], [b.x - w - 16, y]])
    const free = slots.filter(([a, b]) => a >= 0 && b >= 0 && a + w <= page.width && b + h <= page.height)
      .sort(([a,b], [c,d]) => Math.hypot(a-x, b-y) - Math.hypot(c-x, d-y)).find(([a,b]) => clear(a,b))
    if (free) [x, y] = free
    else while (x + w + 20 <= page.width && y + h + 20 <= page.height &&
      neighbors.some(b => b.x === x && b.y === y)) { x += 20; y += 20 }
  }
  if (text) {
    x = Math.max(0, Math.min(x, page.width - w))
    y = Math.max(0, Math.min(y, page.height - h))
  }
  const block: Block = { id: crypto.randomUUID(), name: kind + ' ' + index, pageId: page.id,
    path, shared: true, frame: { x, y, w, h, z } }
  return { path, source, block }
}

export function GlxInsertMenu({ project, page, disabled, onInsert, point, onMaterials, onWholePage }: {
  project: ProjectData; page: Page; disabled: boolean
  point?: Point & { clientX: number; clientY: number }
  onMaterials?(point?: Point): void
  onWholePage?(): void
  onInsert(path: string, source: string, block: Block): void
}) {
  const menu = useRef<HTMLDivElement>(null)
  const anchor = useRef<Point | undefined>(undefined)
  const lastPoint = useRef(point)
  const id = useId()
  function position(x: number, y: number) {
    if (!menu.current) return
    const el = menu.current
    el.style.left = Math.max(8, Math.min(x, window.innerWidth - (el.offsetWidth || 190) - 8)) + 'px'
    el.style.top = Math.max(8, Math.min(y, window.innerHeight - (el.offsetHeight || 244) - 8)) + 'px'
  }
  useLayoutEffect(() => {
    if (lastPoint.current === point) return
    lastPoint.current = point
    if (point && !disabled && menu.current) {
      anchor.current = { x: point.x, y: point.y }
      menu.current.showPopover()
      position(point.clientX, point.clientY)
    }
  }, [point, disabled])
  function insert(kind: Shape) {
    const { path, source, block } = prepareArtwork(project, page, kind, anchor.current)
    menu.current?.hidePopover()
    onInsert(path, source, block)
  }
  return <>
    <button type="button" disabled={disabled} title="插入文字、图形或表格" popoverTarget={id}
      onClick={event => {
        anchor.current = undefined
        const box = event.currentTarget.getBoundingClientRect()
        position(box.left, box.bottom + 5)
      }}><Plus />插入</button>
    <div id={id} ref={menu} popover="auto" className="glx-insert-menu" style={{ maxHeight: 'calc(100dvh - 16px)', overflowY: 'auto' }}>
      {choices.map(([label, Icon]) => <button type="button" key={label} onClick={() => insert(label)}><Icon />{label}</button>)}
      {onWholePage && <button type="button" style={{ gridColumn: '1/-1' }} onClick={() => {
        menu.current?.hidePopover()
        onWholePage()
      }}><FolderOpen />整份网页（不分页）</button>}
      {onMaterials && <button type="button" style={{ gridColumn: '1/-1' }} onClick={() => {
        menu.current?.hidePopover()
        onMaterials(anchor.current)
      }}><FolderOpen />从素材库取材</button>}
    </div>
  </>
}
