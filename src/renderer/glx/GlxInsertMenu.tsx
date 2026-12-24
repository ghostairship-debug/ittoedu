import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Braces, Pencil } from 'lucide-react'
import { svgArtwork, type ShapeName } from '../ui/svgShapes'
import { GlxShapeDrawing } from './GlxShapeDrawing'
import { ClipboardList, FileSpreadsheet, FileText, Presentation } from 'lucide-react'
import { GlxExerciseDialog } from './GlxExerciseDialog'
import { GlxFormulaDialog } from './GlxPassageTools'
import { readerEntry } from './glxTable'
import { AlignLeft, ArrowRight, Circle, Diamond, FolderOpen, MessageSquareText, Minus, Plus, RectangleHorizontal, Route, Sigma, Table2, Triangle, Type } from 'lucide-react'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import { escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { contextFrame, contextTarget } from './glxContextTarget'
import type { InlineMember } from './glxInlineSelection'

type Page = ProjectData['deck']['pages'][number]
type Block = ProjectData['canvas']['blocks'][number]
const choices = [
  ['文字', Type], ['正文', AlignLeft], ['表格', Table2], ['读者填表', Table2], ['公式', Sigma], ['矩形', RectangleHorizontal], ['圆形', Circle],
  ['三角形', Triangle], ['菱形', Diamond], ['线段', Minus], ['箭头', ArrowRight], ['折线', Route], ['标注', MessageSquareText],
  ['括号', Braces],
] as const
type Shape = typeof choices[number][0]

const textStyle = 'margin:0;font:32px/1.4 system-ui;white-space:pre-wrap;overflow-wrap:anywhere'

export function artwork(kind: Shape, text?: string) {
  const html = (style: string, content: string) => '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>' + kind +
    '</title><style>html,body{height:100%;margin:0}body{font:20px/1.4 system-ui;color:#193c40}' + style + '</style><body>' + content + '</body></html>'
  if (kind === '文字') return html('p{' + textStyle + '}', '<p>' + escapeHtmlText(text ?? '双击输入文字') + '</p>')
  if (kind === '正文') return html('article{line-height:1.75}p{margin:0 0 .65em;min-height:1.5em}',
    '<article><p>先写下你想说明的观点。</p><p>再用一个具体的例子展开说明。</p></article>')
  if (kind === '公式') return html('body{display:grid;align-items:center;text-align:center;font-size:24px}', '')
  if (kind === '标注') return html('aside{box-sizing:border-box;background:#e4f5f0;border-left:4px solid #178779;padding:10px 14px}', '<aside>在这里添加标注</aside>')
  if (kind === '表格' || kind === '读者填表') {
    const rows = kind === '表格' ? '<tr><td>A</td><td>1</td><td>说明一</td></tr><tr><td>B</td><td>2</td><td>说明二</td></tr>' :
      ['A', 'B'].map((name, i) => '<tr><td>' + name + '</td><td>' + readerEntry('B' + (i + 2)) +
        '</td><td>' + readerEntry('C' + (i + 2)) + '</td></tr>').join('')
    return html('table{width:100%;height:100%;border-collapse:collapse}td,th{padding:6px;border:1px solid #abc6c0;text-align:left}th{background:#e4f5f0}',
      '<table><tr><th>项目</th><th>数值</th><th>说明</th></tr>' + rows + '</table>')
  }
  return svgArtwork(kind).source
}

type Point = { x: number; y: number }

export function prepareArtwork(project: ProjectData, page: Page, item: Shape | { html: string; height: number; width?: number; kind?: '公式' | '设计图' }, point?: Point, text?: string) {
  const kind = typeof item === 'string' ? item : item.kind ?? '互动题'
  const source = typeof item === 'string' ? artwork(item, text) : item.html
  const ext = source.startsWith('<svg') ? 'svg' : 'html'
  const names = new Set([...Object.keys(project.files), ...(project.manifest.media ?? [])].map(name => name.toLowerCase()))
  let index = 1
  while (names.has(`${kind}-${index}.${ext}`)) index++
  const path = `${kind}-${index}.${ext}`
  const blocks = blocksForPage(project, page.id)
  let w = Math.min(page.width, kind === '圆形' ? 132 : kind === '表格' || kind === '读者填表' ? 420 :
    kind === '互动题' || kind === '正文' ? 480
    : kind === '三角形' || kind === '菱形' ? 160 : kind === '括号' ? 56 : 260)
  let h = Math.min(page.height, typeof item !== 'string' ? item.height : kind === '圆形' ? w : ['文字','标注','箭头','线段','公式'].includes(kind) ? 64 : 150)
  if (typeof item !== 'string' && item.width) {
    const ratio = Math.min(1, page.width / item.width, page.height / item.height)
    w = item.width * ratio
    h = item.height * ratio
  }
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
  if (text || typeof item !== 'string') {
    x = Math.max(0, Math.min(x, page.width - w))
    y = Math.max(0, Math.min(y, page.height - h))
  }
  const block: Block = { id: crypto.randomUUID(), name: kind + ' ' + index, pageId: page.id,
    path, shared: true, frame: { x, y, w, h, z } }
  return { path, source, block }
}

export function GlxInsertMenu({ project, page, disabled, onInsert, point, onMaterials, onWholePage, onBlankOffice,
  selected, onEditText, onReveal }: {
  project: ProjectData; page: Page; disabled: boolean
  selected?: string[]
  onEditText?(item: InlineMember): void
  onReveal?(id: string): void
  point?: Point & { clientX: number; clientY: number }
  onMaterials?(point?: Point): void
  onWholePage?(): void
  onBlankOffice?(format: 'docx' | 'xlsx' | 'pptx'): void
  onInsert(path: string, source: string, block: Block): void
}) {
  const menu = useRef<HTMLDivElement>(null)
  const design = useRef<HTMLInputElement>(null)
  const [importError, setImportError] = useState('')
  const [drawing, setDrawing] = useState<{ owner: HTMLElement; kind: ShapeName }>()
  const [drawMenu, showDrawMenu] = useState(false)
  useLayoutEffect(() => { setDrawing(undefined) }, [page.id, disabled])
  const pendingText = useRef<Block | undefined>(undefined)
  const edit = useRef(onEditText)
  edit.current = onEditText
  const selectedId = selected?.length === 1 ? selected[0] : undefined
  useLayoutEffect(() => {
    const block = pendingText.current
    if (!block || disabled || block.id !== selectedId) return
    pendingText.current = undefined
    if (page.id !== block.pageId || !edit.current) return
    const viewport = menu.current?.closest('.glx-workspace')?.querySelector<HTMLElement>(
      '.glx-page-session:not([hidden]) .glx-surface-viewport')
    if (!viewport) return
    const owner = new AbortController()
    // The project edit can finish before its frame has loaded. Wait only for
    // the selected placement. A page/selection change cancels focus transfer.
    const observer = new MutationObserver(check)
    function check() {
      const frame = viewport && contextFrame(viewport, selectedId)
      if (!frame || !block) return
      observer.disconnect()
      void contextTarget(frame, page.id, block.path, block.id, owner.signal).then(item => {
        if (item?.hit.text && !owner.signal.aborted) edit.current?.(item)
      }).catch(() => { /* Keep the committed placement selected if its frame changed. */ })
    }
    observer.observe(viewport, { childList: true, subtree: true, attributeFilter: ['data-edit-revision'] })
    check()
    return () => { owner.abort(); observer.disconnect() }
  }, [selectedId, page.id, disabled])
  const [exercise, setExercise] = useState(false)
  const [formula, setFormula] = useState('')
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
  function insert(kind: Parameters<typeof prepareArtwork>[2]) {
    if (kind === '公式') {
      menu.current?.hidePopover()
      setFormula(artwork(kind))
      return
    }
    const { path, source, block } = prepareArtwork(project, page, kind, anchor.current)
    menu.current?.hidePopover()
    pendingText.current = kind === '文字' && anchor.current ? block : undefined
    onInsert(path, source, block)
  }
  return <>
    <input type="file" hidden ref={design} accept=".json" aria-label="选择设计文件" onChange={async event => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file) return
      try {
        const { designAsImage } = await import('../workbench/studio/designSvg')
        const { source, width, height } = await designAsImage(file)
        insert({ kind: '设计图', html: source, width, height })
      } catch (error) { setImportError(error instanceof Error ? error.message : String(error)) }
    }} />
    {drawing && !disabled && <GlxShapeDrawing page={drawing.owner} kind={drawing.kind} cancel={() => setDrawing(undefined)}
      place={(point, drawn) => {
        setDrawing(undefined)
        const { path, source, block } = prepareArtwork(project, page, drawing.kind, point)
        if (drawn) Object.assign(block.frame, drawn.frame)
        onInsert(path, drawn?.source ?? source, block)
      }} />}
    {exercise && <GlxExerciseDialog onClose={() => setExercise(false)} onApply={(html, height) => insert({ html, height })} />}
    {formula && <GlxFormulaDialog source={formula} from={formula.indexOf('</body>')} to={formula.indexOf('</body>')}
      disabled={disabled} close={() => setFormula('')} onSource={html => insert({ kind: '公式', html, height: 112 })} />}
    <button type="button" disabled={disabled} title="插入文字、图形或表格" popoverTarget={id}
      onClick={event => {
        anchor.current = undefined
        const box = event.currentTarget.getBoundingClientRect()
        position(box.left, box.bottom + 5)
      }}><Plus />插入</button>
    <div id={id} ref={menu} popover="auto" className="glx-insert-menu" style={{ maxHeight: 'calc(100dvh - 16px)', overflowY: 'auto' }}
      onBeforeToggle={event => { if (event.newState === 'open') { showDrawMenu(false); setDrawing(undefined) } }}>
      <button type="button" style={{gridColumn:'1/-1'}} aria-pressed={drawMenu} onClick={() => showDrawMenu(!drawMenu)}>
        <Pencil />{drawMenu ? '返回点选插入' : '在画布上拖绘'}</button>
      {drawMenu ? choices.filter(([label]) => ['矩形','圆形','三角形','菱形','线段','箭头','折线','括号'].includes(label))
        .map(([label, Icon]) => <button type="button" key={label} onClick={() => {
          const owner = menu.current?.closest('.glx-workspace')?.querySelector<HTMLElement>('.glx-page-session:not([hidden]) .glx-surface-page')
          if (!owner) return
          menu.current?.hidePopover()
          setDrawing({ owner, kind:label as ShapeName })
        }}><Icon />{label}</button>) : <>
      {onReveal && blocksForPage(project, page.id).filter(b => b.hidden).map(b =>
        <button type="button" key={b.id} style={{ gridColumn: '1/-1' }} title={'找回隐藏的 ' + (b.name || b.path)}
          onClick={() => { menu.current?.hidePopover(); onReveal(b.id) }}>找回 {b.name || b.path}</button>)}
      {choices.map(([label, Icon]) => <button type="button" key={label} onClick={() => insert(label)}><Icon />{label}</button>)}
      <button type="button" onClick={() => { menu.current?.hidePopover(); setExercise(true) }}><ClipboardList />互动题</button>
      <button type="button" title="将 .design.json 按原图层转为可编辑 SVG" onClick={() => { setImportError(''); design.current?.click() }}>
        <FolderOpen />导入设计</button>
      {importError && <button type="button" style={{ gridColumn: '1/-1' }} title="关闭" onClick={() => setImportError('')}>{importError} ×</button>}
      {onBlankOffice && ([['xlsx', 'Excel', FileSpreadsheet], ['docx', 'Word', FileText], ['pptx', 'PPT', Presentation]] as const)
        .map(([format, label, Icon]) => <button type="button" key={format} style={{ gridColumn: '1/-1' }}
          onClick={() => { menu.current?.hidePopover(); onBlankOffice(format) }}><Icon />新建空白 {label}</button>)}
      {onWholePage && <button type="button" style={{ gridColumn: '1/-1' }} onClick={() => {
        menu.current?.hidePopover()
        onWholePage()
      }}><FolderOpen />整份网页（保留原排版）</button>}
      {onMaterials && <button type="button" style={{ gridColumn: '1/-1' }} onClick={() => {
        menu.current?.hidePopover()
        onMaterials(anchor.current)
      }}><FolderOpen />从素材库取材</button>}
      </>}
    </div>
  </>
}
