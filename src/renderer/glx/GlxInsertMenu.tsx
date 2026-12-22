import { useId, useRef } from 'react'
import { ArrowRight, Circle, MessageSquareText, Minus, Plus, RectangleHorizontal, Table2, Type } from 'lucide-react'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'

type Page = ProjectData['deck']['pages'][number]
type Block = ProjectData['canvas']['blocks'][number]
const choices = [
  ['文字', Type], ['矩形', RectangleHorizontal], ['圆形', Circle], ['箭头', ArrowRight],
  ['线段', Minus], ['标注', MessageSquareText], ['表格', Table2],
] as const
type Shape = typeof choices[number][0]

function artwork(kind: Shape) {
  const html = (style: string, content: string) => '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>' + kind +
    '</title><style>html,body{height:100%;margin:0}body{font:20px/1.4 system-ui;color:#193c40}' + style + '</style><body>' + content + '</body></html>'
  if (kind === '文字') return html('p{margin:0;font-size:32px}', '<p>双击输入文字</p>')
  if (kind === '标注') return html('aside{box-sizing:border-box;background:#e4f5f0;border-left:4px solid #178779;padding:10px 14px}', '<aside>在这里添加标注</aside>')
  if (kind === '表格') return html('table{width:100%;height:100%;border-collapse:collapse}td,th{padding:6px;border:1px solid #abc6c0;text-align:left}th{background:#e4f5f0}',
    '<table><tr><th>项目</th><th>数值</th><th>说明</th></tr><tr><td>A</td><td>1</td><td>说明一</td></tr><tr><td>B</td><td>2</td><td>说明二</td></tr></table>')
  const drawing = kind === '矩形' ? '<rect width="100" height="100" rx="5"/>'
    : kind === '圆形' ? '<circle cx="50" cy="50" r="50"/>'
      : kind === '箭头' ? '<path d="M0 43 H83 V14 L100 50 83 86 V57 H0z"/>' : '<path d="M0 47 H100 V53 H0z"/>'
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none" fill="#218a7c">' + drawing + '</svg>'
}

export function GlxInsertMenu({ project, page, disabled, onInsert }: {
  project: ProjectData; page: Page; disabled: boolean
  onInsert(path: string, source: string, block: Block): void
}) {
  const menu = useRef<HTMLDivElement>(null)
  const id = useId()
  function insert(kind: Shape) {
    const source = artwork(kind)
    const ext = source.startsWith('<svg') ? 'svg' : 'html'
    const names = new Set([...Object.keys(project.files), ...(project.manifest.media ?? [])].map(name => name.toLowerCase()))
    let index = 1
    while (names.has(`${kind}-${index}.${ext}`)) index++
    const path = `${kind}-${index}.${ext}`
    const blocks = blocksForPage(project, page.id)
    const w = Math.min(page.width, kind === '圆形' ? 132 : kind === '表格' ? 420 : 260)
    const h = Math.min(page.height, kind === '圆形' ? w : kind === '矩形' || kind === '表格' ? 150 : 64)
    const z = Math.max(0, ...blocks.map(block => block.frame.z)) + 1
    let x = (page.width - w) / 2, y = (page.height - h) / 2
    // Try the nearest open slot before cascading on a crowded canvas.
    const neighbors = blocks.filter(b => !b.hidden && !b.global).map(b => b.frame)
    const clear = (left: number, top: number) => !neighbors.some(b =>
      left < b.x + b.w && left + w > b.x && top < b.y + b.h && top + h > b.y)
    if (!clear(x, y)) {
      const slots = neighbors.flatMap(b => [[x, b.y + b.h + 16], [x, b.y - h - 16], [b.x + b.w + 16, y], [b.x - w - 16, y]])
      const free = slots.filter(([a, b]) => a >= 0 && b >= 0 && a + w <= page.width && b + h <= page.height)
        .sort(([a,b], [c,d]) => Math.hypot(a-x, b-y) - Math.hypot(c-x, d-y)).find(([a,b]) => clear(a,b))
      if (free) [x, y] = free
      else while (x + w + 20 <= page.width && y + h + 20 <= page.height &&
        neighbors.some(b => b.x === x && b.y === y)) { x += 20; y += 20 }
    }
    menu.current?.hidePopover()
    onInsert(path, source, { id: crypto.randomUUID(), name: kind + ' ' + index, pageId: page.id,
      path, shared: true, frame: { x, y, w, h, z } })
  }
  return <>
    <button type="button" disabled={disabled} title="插入文字、图形或表格" popoverTarget={id}
      onClick={event => {
        const anchor = event.currentTarget.getBoundingClientRect()
        if (menu.current) Object.assign(menu.current.style, {
          left: Math.max(8, Math.min(anchor.left, window.innerWidth - 202)) + 'px',
          top: anchor.bottom + 5 + 'px',
        })
      }}><Plus />插入</button>
    <div id={id} ref={menu} popover="auto" className="glx-insert-menu">
      {choices.map(([label, Icon]) => <button type="button" key={label} onClick={() => insert(label)}><Icon />{label}</button>)}
    </div>
  </>
}
