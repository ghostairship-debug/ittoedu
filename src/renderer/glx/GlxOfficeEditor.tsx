import { DismissibleError } from '../ui/DismissibleError'
import { forwardRef, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { workbookSheetHtml, workbookViewHtml } from '../../core/office/linkage/workbook'
import { independentTablePlacement } from './glxTablePlacement'
import { blockOnPage, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { OfficeDocumentSnapshot } from '../../shared/workbench/officeDocument'
import type { OfficeContentInspection, OfficeEditContent, PptxObjectInspection } from '../../shared/workbench/officeFiles'
import { cellName, parsedMergedRanges, position, rangeContains } from '../../shared/workbench/xlsxCoordinates'
import { buildEmbeddedOfficeHtml } from '../composition/officePreview'
import { wordBodyHtml } from '../composition/officePreviewWord'
import { DocxFileEditor } from '../documentFiles/office/DocxFileEditor'
import { PptxFileEditor } from '../documentFiles/office/PptxFileEditor'
import { XlsxFileEditor } from '../documentFiles/office/XlsxFileEditor'
import type { OfficeEditorHandle } from '../documentFiles/office/officeEditorHandle'
import type { OfficeLeafEditorProps } from '../documentFiles/office/officeLeafEditorProps'
import type { GlxBindingSeed } from './GlxBindingsDialog'
import { pagePoint, shapeAt, type OfficePoint as Hit } from './glxOfficeReading'
import { canExpandPresentation, officePlacement, officeSlidePages, selectedSlides, type OfficeAction, type OfficePlacement, type OfficeRange } from './glxOfficePlacement'
import { GlxAiDocument, useGlxAiFocus, type GlxAiFocus } from './useGlxAiFocus'
import { GlxDataFigureDialog } from './GlxDataFigureDialog'
import { figureDefaults, figurePlacement, workbookGrid } from './glxDataFigure'
import { GlxWorkbookUsage, useGlxSharedEdit } from './GlxSharedEdit'
import { OfficeSelectionHost, type OfficeSelection, type OfficeSelectionHostValue } from '../documentFiles/office/OfficeSelectionTools'
import { useGlxOfficeConversation, type GlxOfficeScope } from '../documentFiles/office/glxOfficeConversation'
import { GlxOfficeChanges } from '../documentFiles/office/GlxOfficeChanges'
import { workbenchSelection } from '../workbench/SelectionContextController'
import './glxOfficeEditor.css'

type Focus = Parameters<NonNullable<OfficeLeafEditorProps['onFocusChange']>>[0] & {
  shapeId?: string; shapeKind?: Hit['shapeKind']; shapeIds?: string[]; slide?: number; tableCells?: { row: number; column: number }[]
}
type OfficeData = Pick<OfficeDocumentSnapshot, 'binding' | 'diagnostics'> & {
  revision: number; inspection?: OfficeContentInspection; writable?: boolean; notices?: string[]; bytes?: Uint8Array
}
type Opened = OfficeData & { inspection: OfficeContentInspection; bytes: Uint8Array }
interface Props {
  path: string
  bytes?: Uint8Array
  active?: boolean
  draftDirty?: boolean
  onSave?(): Promise<boolean>
  point?: Hit
  revision: number
  inspect(input: unknown): Promise<OfficeData>
  edit(input: unknown, expectedRevision: number): Promise<OfficeData>
  onClose(): void
  onDirtyChange?(dirty: boolean): void
  onSelectionChange?(focus: Focus): void
  project?: ProjectData
  placement?: OfficePlacement
  pageId?: string
  originPageId?: string
  stateId?: string
  onBindings?(seed: GlxBindingSeed): void
  onPlace?(operations: ProjectEditInput['operations'], ids: string[], expectedRevision: number, targetPageId: string,
    sources?: { path: string; after: string }[]): Promise<void>
  canUndo?: boolean
  canRedo?: boolean
  onUndo?(): Promise<void>
  onRedo?(): Promise<void>
}
type Inspection<F extends OfficeContentInspection['format']> = Extract<OfficeContentInspection, { format: F }>
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const empty = new Uint8Array()

// The canvas cannot expose its isolated DOM. Measure the same static projection
// at its original viewport size. A long table can extend far below this viewport.
function TextTarget({ doc, hit, view, ready }: {
  doc: Inspection<'docx' | 'xlsx'>; hit: Hit; view?: OfficeRange; ready(value: Hit): void
}) {
  const sheets = doc.format === 'xlsx' ? doc.sheets.filter(sheet => !sheet.state) : []
  const sheet = hit.sheet ? sheets.find(item => item.name === hit.sheet) : sheets[hit.page ?? 0] ?? sheets[0]
  const point = pagePoint(hit, sheets.length)
  const projection = useMemo(() => {
    try {
      const html = doc.format === 'xlsx' ? view?.format === 'xlsx'
        ? workbookViewHtml({ inspection: doc }, view)
        : workbookSheetHtml({ inspection: doc }, sheet!)
        : '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
          wordBodyHtml(doc, { assetId: 'word', format: 'docx',
            ...(view?.format === 'docx' && { start: view.firstParagraph + 1, end: view.lastParagraph + 1 }) }) + '</html>'
      return { html }
    } catch (error) { return { error: message(error) } }
  }, [doc, sheet, view])
  function select(node?: HTMLElement) {
    ready({ ...hit, cell: node?.dataset.cell ?? (view?.format === 'xlsx' ? view.range.split(':')[0] : 'A1'),
      paragraph: Number(node?.dataset.paragraphIndex ?? (view?.format === 'docx' ? view.firstParagraph : 0)) })
  }
  if (!projection.html) return <div><DismissibleError message={projection.error} />
    <button type="button" onClick={() => select()}>直接打开原件</button></div>
  return <iframe className="glx-office-probe" title="定位原件选区" aria-hidden tabIndex={-1}
    sandbox="allow-same-origin" width={point.width} height={point.height} srcDoc={projection.html}
    onLoad={event => {
      const frame = event.currentTarget, root = frame.contentDocument
      if (root?.URL === 'about:blank') return
      const x = point.x * frame.clientWidth, y = point.y * frame.clientHeight
      let nearest: HTMLElement | undefined, distance = Infinity
      const selector = doc.format === 'docx' ? '[data-paragraph-index]' : '[data-cell]'
      for (const node of root?.querySelectorAll<HTMLElement>(selector) ?? []) {
        const box = node.getBoundingClientRect()
        const d = Math.hypot(Math.max(box.left - x, x - box.right, 0), Math.max(box.top - y, y - box.bottom, 0))
        if (d < distance) { nearest = node; distance = d }
        if (!distance) break
      }
      select(nearest)
    }} />
}

function editableText(shape: PptxObjectInspection) {
  return shape.editable.includes('text') || shape.editable.includes('tableCell') && !!shape.cells?.length
}

function slideCell(shape?: PptxObjectInspection, cell?: string) {
  const at = cell && position(cell)
  if (at && shape?.cells?.[at.row - 1]?.[at.column - 1] !== undefined)
    return { row: at.row - 1, column: at.column - 1 }
}

type SlideProps = Pick<Props, 'point' | 'onSelectionChange'> & Pick<OfficeLeafEditorProps, 'onEdit' | 'onDirtyChange'> & {
  snapshot: OfficeDocumentSnapshot & { inspection: Inspection<'pptx'> }
}
type SlideDraft = { slide: number; part: string; partVersion: string; shapeId: string; text: string } & (
  { type?: 'text' } | { type: 'tableCell'; row: number; column: number }
)
const SlideText = forwardRef<OfficeEditorHandle, SlideProps>(function SlideText({
  snapshot, onEdit, onDirtyChange, onSelectionChange, point,
}, ref) {
  const deck = snapshot.inspection
  const [page, setPage] = useState(point?.page ?? 0)
  const slide = deck.slides[page] ?? deck.slides[0]
  const shapes = slide?.shapes.filter(editableText) ?? []
  // A select option identifies one inspected row, even when the PPT repeats
  // a shape ID. Only the versioned slide, ID and command kind go to the writer.
  const [target, setTarget] = useState(() => {
    const initial = shapeAt(deck, shapes, point)
    return initial ? shapes.indexOf(initial) : 0
  })
  const shape = shapes[target] ?? shapes[0]
  const ambiguous = shape && slide?.shapes.some(item => item !== shape && item.shapeId === shape.shapeId && item.kind === shape.kind)
  const [position, setPosition] = useState(() => {
    const at = slideCell(shape, point?.cell)
    return at ? at.row + ',' + at.column : '0,0'
  })
  const [row, column] = position.split(',').map(Number)
  const cell = shape?.cells?.[row]?.[column]
  const select = (index = 0) => { setTarget(index); setPosition('0,0') }
  const field = useRef<HTMLTextAreaElement>(null), composing = useRef(false)
  const [drafts, setDrafts] = useState(new Map<string, SlideDraft>())
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [preview, setPreview] = useState(''), [previewError, setPreviewError] = useState('')
  const [notice, setNotice] = useState('')
  const selection = useRef(onSelectionChange); selection.current = onSelectionChange
  useEffect(() => {
    if (!slide) return
    selection.current?.({ slide: slide.index, part: slide.part, shapeId: ambiguous ? undefined : shape?.shapeId,
      shapeKind: shape?.kind === 'table' ? 'table' : 'shape',
      ...(cell !== undefined && { cell: cellName({ row: row + 1, column: column + 1 }) }) })
    field.current?.select()
  }, [slide?.part, shape?.shapeId, target, ambiguous, position])
  useEffect(() => {
    let current = true
    setPreview(''); setPreviewError(''); setNotice('')
    if (!slide || !snapshot.bytes.length) return
    void buildEmbeddedOfficeHtml(snapshot, { format: 'pptx', assetId: snapshot.binding.path, slidePart: slide.part },
      detail => { if (current) setNotice(detail) })
      .then(html => { if (current) setPreview(html) }, reason => { if (current) setPreviewError(message(reason)) })
    return () => { current = false }
  }, [snapshot.bytes, slide?.part])

  async function flush() {
    if (busy || composing.current) return false
    if (!drafts.size) return true
    setBusy(true); setError('')
    try {
      await onEdit(snapshot.binding, { format: 'pptx', edits: [...drafts.values()] })
      setDrafts(new Map()); onDirtyChange?.(false)
      return true
    } catch (reason) { setError(message(reason)); return false }
    finally { setBusy(false) }
  }
  useImperativeHandle(ref, () => ({ flush }))
  if (!slide) return <p role="status">此演示文稿没有幻灯片。</p>
  const key = (item: PptxObjectInspection, at = position) => JSON.stringify([slide.part, item.shapeId, item.kind, item.cells && at])
  return <div className="glx-slide-text">
    <div className="glx-slide-stage">
      <div className="glx-slide-page" style={{ aspectRatio: deck.width / deck.height }}>
        {preview && <iframe title="原件幻灯片" sandbox="" tabIndex={-1} srcDoc={preview} />}
        {shapes.map((item, index) => {
          const frame = item.frame
          if (!frame || item.groupPath.length) return null
          const text = item.cells ? item.name : drafts.get(key(item))?.text ?? item.text
          return <button type="button" key={index} aria-pressed={shape === item}
            aria-label={item.name + ' · ' + text} title={text}
            style={{ left: frame.x / deck.width * 100 + '%', top: frame.y / deck.height * 100 + '%',
              width: frame.width / deck.width * 100 + '%', height: frame.height / deck.height * 100 + '%',
              transform: 'rotate(' + frame.rotation + 'deg)' }}
            onClick={() => { select(index); field.current?.select() }}>
            {!preview && text}
          </button>
        })}
      </div>
    </div>
    <div className="glx-slide-fields">
      <select aria-label="幻灯片" value={slide.index} onChange={event => { setPage(Number(event.target.value)); select() }}>
        {deck.slides.map(item => <option key={item.part} value={item.index}>第 {(item.sourceIndex ?? item.index) + 1} 页</option>)}
      </select>
      {shape ? <>
        <select aria-label="文字对象" value={shapes.indexOf(shape)} onChange={event => select(Number(event.target.value))}>
          {shapes.map((item, index) => <option key={index} value={index}>{item.name || '文本框'} · {item.text.slice(0, 24)}</option>)}
        </select>
        {shape.cells && <select aria-label="表格单元格" value={position} onChange={event => setPosition(event.target.value)}>
          {shape.cells.flatMap((line, r) => line.map((value, c) => {
            const at = r + ',' + c
            return <option key={at} value={at}>第 {r + 1} 行，第 {c + 1} 列 · {(drafts.get(key(shape, at))?.text ?? value).slice(0, 24)}</option>
          }))}
        </select>}
        {ambiguous && <p role="alert">本页有多个同类对象共用编号 {shape.shapeId}，无法唯一定位。这个对象暂时只读。</p>}
        <textarea aria-label={cell === undefined ? '幻灯片文字' : '单元格 第 ' + (row + 1) + ' 行，第 ' + (column + 1) + ' 列'}
          ref={field} readOnly={busy || ambiguous} value={drafts.get(key(shape))?.text ?? cell ?? shape.text}
          onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void flush() }
          }}
          onChange={event => {
            const next = new Map(drafts), text = event.target.value, id = key(shape)
            if (text === (cell ?? shape.text)) next.delete(id)
            else if (cell !== undefined) next.set(id, { type: 'tableCell', slide: slide.index, shapeId: shape.shapeId,
              part: slide.part, partVersion: slide.partVersion, row, column, text })
            else next.set(id, { slide: slide.index, part: slide.part, partVersion: slide.partVersion, shapeId: shape.shapeId, text })
            setDrafts(next); onDirtyChange?.(!!next.size)
          }} />
      </> : <p>此页没有可直接改写的文本框。</p>}
      <DismissibleError message={error} onDismiss={() => setError('')} />
      <DismissibleError message={previewError}>原页预览失败，当前仅显示文字位置。</DismissibleError>
      {notice && <small role="status">按单页展示时，{notice}</small>}
    </div>
  </div>
})

function open(data: OfficeData, path: string, bytes: Uint8Array = empty): Opened {
  if (!data.inspection || data.binding.path !== path) throw new Error('无法确认工程中的 Office 原件，请重新读取。')
  if (data.writable === false) throw new Error('当前工程只读，不能编辑 Office 原件。')
  return { ...data, inspection: data.inspection, bytes: data.bytes instanceof Uint8Array ? data.bytes : bytes }
}

function rangeFor(focus: Focus | undefined, deck?: Inspection<'pptx'>): OfficeRange[] {
  if (focus?.sheet) {
    const { sheet, cell, ranges } = focus
    return (ranges ?? (cell ? [cell] : [])).map(range => ({ format: 'xlsx', sheet, range }))
  }
  if (focus?.paragraph !== undefined) return [{ format: 'docx', firstParagraph: focus.paragraph,
    lastParagraph: focus.lastParagraph ?? focus.paragraph }]
  const slide = deck?.slides.find(item => item.part === focus?.part)
  return slide ? [{ format: 'pptx', slidePart: slide.part }] : []
}

function selectionLabel(focus: Focus | undefined, deck?: Inspection<'pptx'>) {
  if (focus?.sheet) return focus.sheet + '!' + (focus.ranges?.join('、') || focus.cell || '')
  if (focus?.image !== undefined) return '图片 ' + (focus.imageName || focus.image + 1)
  if (focus?.paragraph !== undefined) return '第 ' + (focus.paragraph + 1) +
    (focus.lastParagraph !== undefined ? '–' + (focus.lastParagraph + 1) : '') + ' 段'
  if (focus?.slide !== undefined) {
    const slide = deck?.slides.find(item => item.part === focus.part)
    const ids = focus.shapeIds ?? (focus.shapeId ? [focus.shapeId] : [])
    const cells = focus.tableCells?.map(cell => cellName({ row: cell.row + 1, column: cell.column + 1 })).join('、') || focus.cell
    const stable = ids.length && ids.every(id => slide?.shapes.filter(shape => shape.shapeId === id).length === 1)
    return '第 ' + ((slide?.sourceIndex ?? focus.slide) + 1) + ' 页' +
      (stable ? ' · 对象 ' + ids.join('、') + (cells ? ' · ' + cells : '') : '')
  }
  return ''
}

/** Input belongs to the native editor until acknowledged by the project session.
 * A concurrent revision may refresh a clean view, never a pending input. */
export const GlxOfficeEditor = forwardRef<OfficeEditorHandle, Props>(function GlxOfficeEditor(props, ref) {
  return <OfficeSource key={props.path} {...props} ref={ref} />
})

const OfficeSource = forwardRef<OfficeEditorHandle, Props>(function OfficeSource(props, ref) {
  const { revision, path, point, onClose } = props
  const latest = useRef(props); latest.current = props
  const editor = useRef<OfficeEditorHandle>(null)
  const [file, setFile] = useState<Opened>()
  const [initial, setInitial] = useState<OfficeContentInspection>()
  const [comparing, setComparing] = useState(false)
  const [dirty, setDirty] = useState(false), [writing, setWriting] = useState(false)
  const [error, setError] = useState(''), [discard, setDiscard] = useState(false)
  const [picked, setHit] = useState<Hit>()
  const [quick, setQuick] = useState(false)
  const [selected, setSelected] = useState<Focus>()
  const [aiScope, setAiScope] = useState<GlxOfficeScope>('selection')
  const [editScope, setEditScope] = useState<OfficeSelection['editScope']>()
  const [wordPage, setWordPage] = useState<OfficeSelection>()
  const selectionRef = useRef<OfficeSelection | null>(null)
  const [placing, setPlacing] = useState(false), [placeError, setPlaceError] = useState('')
  const [pages, setPages] = useState('')
  const [showSlides, setShowSlides] = useState(false)
  const [chart, setChart] = useState<(ReturnType<typeof workbookGrid> & { sheet: string; revision: number })>()
  const acknowledged = useRef<Opened | undefined>(undefined)
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => { panel.current?.focus({ preventScroll: true }) }, [])
  const [retry, setRetry] = useState(0)
  const current = file?.binding.path === path ? file : undefined
  const changed = current && revision > current.revision
  const name = path.split('/').at(-1) ?? path
  const deck = current?.inspection.format === 'pptx' ? current.inspection : undefined
  const view = props.placement?.officeView
  const shownSlide = view?.format === 'pptx' ? deck?.slides.find(item => item.part === view.slidePart) : undefined
  const hit = picked ?? (point && { ...point, singlePage: !!view, page: shownSlide?.index ?? point.page,
    sheet: point.sheet ?? (view?.format === 'xlsx' ? view.sheet : undefined) })
  const slide = deck?.slides[hit?.page ?? shownSlide?.index ?? 0] ?? deck?.slides[0]
  const target = deck && slide && shapeAt(deck, slide.shapes, hit)
  const quickText = !!deck && (!current?.bytes.length || quick)
  const ranges = rangeFor(selected, deck)
  const address = selectionLabel(selected, deck)
  const privateFile = props.project?.canvas.blocks.some(block => block.path === path && !block.shared)
  const expand = deck && !pages.trim() && props.project && canExpandPresentation(props.project,
    props.originPageId ?? props.pageId ?? '', props.placement)
  const busy = writing || placing || !!changed
  const documentId = useContext(GlxAiDocument)
  const usage = props.project?.canvas.blocks.filter(block => block.path === path).length ?? 1
  const shared = useGlxSharedEdit(path, usage, props.placement?.id)
  const location = { sourcePath: path, pageId: props.pageId, blockId: props.placement?.id }
  const selectedCells = selected?.ranges?.join('、') || selected?.cell
  const relatedPages = useMemo(() => {
    if (!props.project || aiScope !== 'lesson') return []
    const linked = new Set([path])
    for (const { from, to } of props.project.bindings.links) {
      if (from.path === path) linked.add(to.path)
      if (to.path === path) linked.add(from.path)
    }
    const blocks = props.project.canvas.blocks.filter(block => linked.has(block.path))
    return props.project.deck.pages.flatMap((page, index) => linked.has(page.path) || blocks.some(block => blockOnPage(block, page.id))
      ? [`第 ${index + 1} 页（${page.title}）`] : [])
  }, [aiScope, path, props.project])
  const selectedSlide = deck?.slides.find(item => item.part === selected?.part) ?? slide
  const officePage: OfficeSelection | undefined = selected?.sheet
    ? { scope: 'sheet', focus: { sheet: selected.sheet, part: selected.part }, label: '当前工作表 · ' + selected.sheet }
    : selectedSlide ? { scope: 'page', focus: { page: selectedSlide.index, part: selectedSlide.part },
      label: `第 ${(selectedSlide.sourceIndex ?? selectedSlide.index) + 1} 页 · ${selectedSlide.part}` } : wordPage
  const contextLabel = aiScope === 'file' ? '整个文档'
    : aiScope === 'lesson' ? ['原件与课件联动', ...relatedPages].join(' · ')
    : aiScope === 'page' ? officePage?.label ?? '当前页准备中'
    : [aiScope === 'only' ? '仅修改选区' : '', address, selected?.part].filter(Boolean).join(' · ')
  const aiFocus: GlxAiFocus | undefined = props.active === false || !current ? undefined :
    !changed && aiScope === 'selection' && selected?.sheet && selectedCells
      ? { ...location, kind: 'cell', sheet: selected.sheet, range: selectedCells }
      : { ...location, kind: 'office', range: changed ? undefined : contextLabel,
        ...(aiScope === 'only' && { officeOnly: { path: 'project:' + path, selection: editScope } }) }
  useGlxAiFocus(aiFocus)
  const officeHost: OfficeSelectionHostValue | null = documentId && current ? {
    path, inputPending: dirty, closing: props.active === false, prepare: flush,
    project: { binding: current.binding, usage, blockId: props.placement?.id, choose: shared.choose,
      selectionRef, onEditScope: aiScope === 'only' ? setEditScope : undefined,
      onWordPage: aiScope === 'page' ? setWordPage : undefined,
      prepare: async () => {
        const snapshot = await workbenchSelection.prepare(documentId)
        const source = latestSource(current)
        if (snapshot.revision !== source.revision || source.binding.path !== path)
          throw new Error('工程或原件已更新，请重新选中当前内容。')
        return { documentId, epoch: snapshot.epoch, revision: snapshot.revision, binding: source.binding }
      },
    },
  } : null
  useGlxOfficeConversation(documentId, officeHost, props.project, aiFocus, aiScope, officePage,
    quickText && selected?.shapeIds?.length && selectedSlide ? {
      scope: 'object', focus: { page: selectedSlide.index, part: selectedSlide.part, shapeIds: selected.shapeIds },
      label: address,
    } : undefined)
  useEffect(() => {
    if (dirty || writing || current && !changed) return
    let active = true
    setError('')
    const { inspect, bytes } = latest.current
    void inspect({ path }).then(data => {
      if (active) {
        const loaded = open(data, path, bytes)
        setInitial(before => before ?? loaded.inspection)
        setFile(loaded)
      }
    }).catch(reason => { if (active) setError(message(reason)) })
    return () => { active = false }
  }, [path, revision, current, changed, dirty, writing, retry])

  function draft(value: boolean) {
    setDirty(value); latest.current.onDirtyChange?.(value)
    if (!value) setDiscard(false)
  }
  const snapshot = (source: Opened): OfficeDocumentSnapshot => ({
    binding: source.binding, inspection: source.inspection, diagnostics: source.diagnostics,
    // The bytes and inspection belong to one acknowledged project revision.
    // Keep both while the editor owns unsaved changes, even on a host refresh.
    bytes: source.bytes, draftDirty: latest.current.draftDirty,
    history: { entries: [], undoDepth: latest.current.canUndo ? 1 : 0, redoDepth: latest.current.canRedo ? 1 : 0 },
  })
  // A single flush may submit consecutive undo steps through the same render's callback.
  function latestSource(shown: Opened) {
    const receipt = acknowledged.current
    return receipt && receipt.revision > shown.revision ? receipt : shown
  }
  async function write(binding: Opened['binding'], content: OfficeEditContent | { format: 'pptx'; replacement: Uint8Array }) {
    const source = current && latestSource(current)
    if (!source || source.binding.path !== path || binding.path !== path ||
        binding.fileVersion !== source.binding.fileVersion || latest.current.revision > source.revision)
      throw new Error('工程已更新，当前输入已保留。请核对新版本后再修改。')
    setWriting(true)
    try {
      const scope = await shared.choose()
      if (!scope) throw new Error('已取消修改范围选择，当前输入仍保留。')
      const data = await latest.current.edit({ path, expectedVersion: binding.fileVersion, content,
        ...(scope === 'one' && { separateBlockId: props.placement?.id }) }, source.revision)
      if (data.revision !== source.revision) shared.confirm(scope)
      const next = open(data, data.binding.path, 'replacement' in content ? content.replacement :
        latest.current.revision === data.revision ? latest.current.bytes : source.bytes)
      acknowledged.current = next
      setFile(next)
      return snapshot(next)
    } finally { setWriting(false) }
  }
  async function flush() {
    return editor.current ? editor.current.flush() : !dirty && !writing
  }
  useImperativeHandle(ref, () => ({ flush }))

  function focus(value: Focus) {
    setSelected(previous => JSON.stringify(previous) === JSON.stringify(value) ? previous : value)
    latest.current.onSelectionChange?.(value)
  }
  async function place(mode: OfficeAction | 'table' | 'slides' | 'figure', views = ranges) {
    if (busy || !current) return
    setPlacing(true); setPlaceError('')
    try {
      if (!await flush()) return
      const { project, pageId, originPageId, stateId, placement, onPlace } = latest.current
      if (!project || !pageId || !onPlace) return
      const source = latestSource(current)
      const { inspection } = source
      if (mode === 'figure') {
        const view = views[0]
        if (views.length !== 1 || view.format !== 'xlsx' || inspection.format !== 'xlsx')
          throw new Error('请选择一个连续的图表区域。')
        const sheet = inspection.sheets.find(sheet => sheet.name === view.sheet && !sheet.state)
        if (!sheet) throw new Error('未找到选中的工作表。')
        setChart({ ...workbookGrid(sheet, view.range), sheet: view.sheet, revision: source.revision })
        return
      }
      if (mode === 'slides') {
        if (inspection.format !== 'pptx') throw new Error('请先选择演示文稿。')
        const result = officeSlidePages(project, source.binding.path, originPageId ?? pageId, inspection, views,
          expand ? placement : undefined)
        await onPlace(result.operations, result.ids, source.revision, result.pageId, result.sources)
        return
      }
      if (mode === 'table') {
        if (views.length !== 1 || views[0].format !== 'xlsx' || inspection.format !== 'xlsx')
          throw new Error('请在工作表中选择一个连续区域。')
        const result = independentTablePlacement(project, originPageId ?? pageId, stateId, inspection, views[0])
        await onPlace(result.operations, result.ids, source.revision, result.pageId, result.sources)
        return
      }
      if (mode !== 'whole') for (const item of views) {
        if (item.format === 'xlsx' && inspection.format === 'xlsx') workbookViewHtml({ inspection }, item)
        if (item.format === 'docx' && inspection.format === 'docx' && item.lastParagraph >= inspection.paragraphs.length)
          throw new Error('请在更新后的原件中重新选择段落。')
        if (item.format === 'pptx' && inspection.format === 'pptx' && !inspection.slides.some(s => s.part === item.slidePart))
          throw new Error('请在更新后的原件中重新选择幻灯片。')
      }
      const result = officePlacement(project, source.binding.path, originPageId ?? pageId, stateId, placement, views, mode)
      await onPlace(result.operations, result.ids, source.revision, result.pageId)
    } catch (reason) { setPlaceError(message(reason)) }
    finally { setPlacing(false) }
  }
  function fromSheet(mode: 'place' | 'links' | 'trials' | 'publicCells', sheet: string, areas: readonly string[]) {
    if (mode === 'place') void place('add', areas.map(range => ({ format: 'xlsx', sheet, range })))
    else if (areas.length === 1) props.onBindings?.({ sourcePath: path, sheet, range: areas[0], mode })
  }
  async function switchMode() {
    if (!await flush()) return
    const at = selected
    if (at) {
      // The SDK can select a read-only table without reporting its cell.
      // Retain the previous address only when returning to that same table.
      const sameTable = at.shapeKind === 'table' && at.slide === hit?.page && at.shapeId === hit?.shapeId
      setHit({ x: 0, y: 0, page: at.slide, shapeId: at.shapeId, shapeKind: at.shapeKind,
        cell: at.cell ?? (sameTable ? hit?.cell : undefined) })
    }
    setQuick(!quickText)
  }
  async function history(redo: boolean) {
    if (!await flush()) return
    try { await (redo ? props.onRedo : props.onUndo)?.() }
    catch (reason) { setError(message(reason)) }
  }
  function renderFile(source: Opened) {
    const doc = source.inspection, model = snapshot(source)
    const common = {
      ref: editor, name, active: props.active, onSave: props.onSave, onDirtyChange: draft,
      onUndo: async () => { await latest.current.onUndo?.() }, onRedo: async () => { await latest.current.onRedo?.() },
    }
    if (doc.format === 'xlsx') {
      const sheets = doc.sheets.filter(sheet => !sheet.state)
      const sheetName = hit?.sheet ?? (view?.format === 'xlsx' ? view.sheet : doc.sheets[hit?.page ?? -1]?.name)
      const targetSheet = sheets.find(s => s.name === sheetName)
      if (!targetSheet && !selected?.sheet && (sheetName || hit?.page !== undefined)) {
        return <p role="alert">原工作表{sheetName && '「' + sheetName + '」'}已隐藏或移除，未切换到其他表的同名格。
          {sheets[0] && <button type="button" onClick={() => setHit({ x: 0, y: 0, sheet: sheets[0].name, cell: 'A1' })}>打开其他工作表</button>}
        </p>
      }
      const sheet = targetSheet ?? sheets[0]
      if (hit && !hit.cell && sheet) return <TextTarget doc={doc} hit={{ ...hit, sheet: sheet.name }} view={view} ready={setHit} />
      const at = position((hit?.cell ?? (view?.format === 'xlsx' ? view.range : 'A1')).split(':')[0]) ?? { row: 1, column: 1 }
      const merged = parsedMergedRanges(sheet?.mergedRanges).find(range => rangeContains(range, at))
      return <XlsxFileEditor {...common} snapshot={model} onEdit={write} onFocusChange={focus} embedded={sheet && {
        sheet: sheet.name, cell: cellName(merged?.first ?? at), bindingKey: 'glx-office:' + path,
        onRangeAction: props.onPlace && props.onBindings ? fromSheet : undefined,
      }} />
    }
    if (doc.format === 'docx') {
      if (hit && hit.paragraph === undefined) return <TextTarget doc={doc} hit={hit} view={view} ready={setHit} />
      return <DocxFileEditor {...common} snapshot={model} onEdit={write} onFocusChange={focus}
        initialParagraph={hit?.paragraph ?? (view?.format === 'docx' ? view.firstParagraph : doc.paragraphs[0]?.index)} />
    }
    const presentation = { ...model, inspection: doc }
    if (quickText) return <SlideText ref={editor} snapshot={presentation} point={hit ?? (shownSlide && { x: 0, y: 0, page: shownSlide.index })} onEdit={write}
      onDirtyChange={draft} onSelectionChange={focus} />
    const cell = slideCell(target, hit?.cell)
    return <PptxFileEditor {...common} snapshot={presentation}
      initialText={!!point && !picked && target?.kind === 'shape' && !!target.text && editableText(target)}
      initialSelection={slide && { page: slide.index, part: slide.part, shapeIds: target ? [target.shapeId] : [],
        shapeKind: target?.kind === 'shape' || target?.kind === 'table' ? target.kind : undefined,
        ...(cell && { tableCells: [cell] }) }}
      onFocusChange={({ page, part, shapeIds, tableCells }, shapeKind) => {
        const at = tableCells?.[0]
        focus({ slide: page, part, shapeIds, tableCells, shapeKind, shapeId: shapeIds.length === 1 ? shapeIds[0] : undefined,
          cell: at && cellName({ row: at.row + 1, column: at.column + 1 }) })
      }}
      onCommit={async (binding, replacement) => {
        const saved = await write(binding, { format: 'pptx', replacement })
        if (saved.inspection.format !== 'pptx') throw new Error('原件已更换，请核对当前工程。')
        return { ...saved, inspection: saved.inspection }
      }}
      onEdit={async (edits, chartText) => { await write(source.binding, { format: 'pptx', edits, chartText }) }}
      onReload={async () => {
        try { setFile(open(await props.inspect({ path }), path, props.bytes)) }
        catch (reason) { setError(message(reason)) }
      }} />
  }

  const area = ranges.length === 1 && ranges[0].format === 'xlsx' ? ranges[0] : undefined
  return <section ref={panel} tabIndex={-1} className="glx-office-editor embedded-workbook" aria-label={name + ' 工程原件'} aria-busy={writing || placing}
    onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || !(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      if (key === 's' && props.onSave) {
        event.preventDefault(); event.stopPropagation(); void props.onSave()
      } else if (quickText && !dirty && (key === 'z' || key === 'y')) {
        event.preventDefault(); event.stopPropagation(); void history(key === 'y' || event.shiftKey)
      }
    }}>
    <div className="glx-office-actions">
      <strong title={path}>{name}</strong>
      {officeHost && <label className="glx-office-ai-scope" title={contextLabel}>
        AI 范围
        <select aria-label="AI 引用范围" value={aiScope} onChange={event => setAiScope(event.currentTarget.value as GlxOfficeScope)}>
          <option value="selection">跟随选区</option>
          <option value="only">仅修改选区</option>
          <option value="page">{current?.inspection.format === 'xlsx' ? '当前工作表' : '当前页'}</option>
          <option value="file">整个文档</option>
          <option value="lesson">原件与课件联动</option>
        </select>
      </label>}
      <span role="status">{writing ? '正在更新工程…' : dirty ? '有未应用的输入' : '修改写入当前工程，保存工程后落盘'}</span>
      {current && initial && <button type="button" aria-expanded={comparing} onClick={() => setComparing(!comparing)}>
        {comparing ? '收起对照' : '查看修改'}
      </button>}
      {deck && !!current?.bytes.length && <button type="button" disabled={writing} onClick={() => void switchMode()}>
        {quickText ? '完整编辑' : '快速改字'}
      </button>}
      {quickText && props.onUndo && <button type="button" disabled={writing || !dirty && !props.canUndo} onClick={() => void history(false)}>撤销</button>}
      {quickText && props.onRedo && <button type="button" disabled={writing || dirty || !props.canRedo} onClick={() => void history(true)}>重做</button>}
      {quickText && props.onSave && <button type="button" disabled={writing} onClick={() => void props.onSave?.()}>保存工程</button>}
      {dirty && <button type="button" disabled={writing} onClick={() => setDiscard(!discard)}>放弃输入</button>}
      {discard && <button type="button" disabled={writing} onClick={() => { draft(false); onClose() }}>确认放弃并关闭</button>}
      <button type="button" disabled={!dirty || writing} onClick={() => void flush()}>应用到工程</button>
      <button type="button" disabled={writing || placing} title="返回原画面" onClick={async () => { if (await flush()) onClose() }}>完成</button>
    </div>
    {comparing && initial && current && <section className="glx-office-changes" aria-label="原件修改对照">
      {dirty && <p>对照中不含尚未应用的输入。</p>}
      <GlxOfficeChanges path={path} initial={initial} current={current.inspection} />
    </section>}
    {props.project && /\.xlsx$/i.test(path) && <GlxWorkbookUsage project={props.project} path={path}
      sheets={current?.inspection.format === 'xlsx' ? current.inspection.sheets : undefined}
      sheet={selected?.sheet} cell={selected?.cell} />}
    {current && props.project && props.onPlace && <div className="glx-office-range" role="group" aria-label="原件选区">
      <strong title={address}>{address || '请在原件中选择内容'}</strong>
      {props.placement && !props.placement.locked && <>
        <button type="button" disabled={busy || ranges.length !== 1} title="保留当前位置、大小和互动，仅修改这里显示的内容"
          onClick={() => void place('replace')}>仅显示所选</button>
        {view && <button type="button" disabled={busy} onClick={() => void place('whole')}>显示完整原件</button>}
      </>}
      <button type="button" disabled={busy || !ranges.length} title={privateFile ? '每处独立修改' : '更改原件会同步更新所有引用'}
        onClick={() => void place('add')}>{privateFile ? '另放副本' : '另放引用'}{ranges.length > 1 ? ' × ' + ranges.length : ''}</button>
      {current.inspection.format === 'xlsx' && <button type="button" disabled={busy || !area}
        title="把选区的可见值复制到页面，之后独立编辑，不跟随原表更新"
        onClick={() => void place('table')}>插入独立表格</button>}
      {current.inspection.format === 'xlsx' && <button type="button" disabled={busy || !area}
        onClick={() => void place('figure')}>生成图表、读数或试算</button>}
      {deck && props.onBindings && props.project.bindings.links.some(link => link.to.path === path) &&
        <button type="button" disabled={busy} onClick={() => props.onBindings?.({
          pageId: props.pageId, blockId: props.placement?.id, targetPath: path,
          officePoint: selected?.shapeId && selected.part ? {
            x: 0, y: 0, part: selected.part, shapeId: selected.shapeId, shapeKind: selected.shapeKind,
            cell: selected.tableCells && selected.tableCells.length > 1 ? undefined : selected.cell,
          } : undefined,
        })}>查看原格与联动</button>}
      {current.inspection.format === 'xlsx' && props.onBindings && <>
        <button type="button" disabled={busy || !area} onClick={() => area && fromSheet('links', area.sheet, [area.range])}>联动与使用处</button>
        <button type="button" disabled={busy || !area || area.range.includes(':')} title="选择一个输入格试算"
          onClick={() => area && fromSheet('trials', area.sheet, [area.range])}>试算</button>
        <button type="button" disabled={busy || !area} onClick={() => area && fromSheet('publicCells', area.sheet, [area.range])}>开放读数</button>
      </>}
      {deck && deck.slides.length > 0 && <form onSubmit={event => {
        event.preventDefault()
        try { void place('add', selectedSlides(pages, deck.slides)) } catch (reason) { setPlaceError(message(reason)) }
      }}>
        <input aria-label="要放置的幻灯片页码" value={pages} onChange={event => setPages(event.target.value)} placeholder="留空全部，1、3-5" />
        <button type="submit" disabled={busy || !pages.trim()}>批量放到画布</button>
        <button type="button" disabled={busy || privateFile}
          title={privateFile ? '独立副本不能跨页共享，请从共享原件插入' : '保留 PPT 原件，每张幻灯片占一个工程页面'}
          onClick={() => {
            try {
              void place('slides', pages.trim() ? selectedSlides(pages, deck.slides)
                : deck.slides.map(slide => ({ format: 'pptx', slidePart: slide.part })))
            } catch (reason) { setPlaceError(message(reason)) }
          }}>{expand ? '展开到页栏' : '逐张插入为新页'}</button>
      </form>}
    </div>}
    {deck && props.project && props.onPlace && <details className="glx-slide-conversion"
      onToggle={event => setShowSlides(event.currentTarget.open)}>
      <summary>分页说明与各页编辑范围</summary>
      {privateFile ? <p>此处是独立副本。可从共享演示文稿分页插入。</p> :
      <p>{expand ? '首张留在本页，其余依次加入页栏。' : '所选幻灯片插在当前页之后，留空选取全部。'}
        每页共用同一份 PPT，可叠放网页、文字和媒体。双击进入原件，选「完整编辑」可调整对象。
        母版、组合、备注留在原件内。分页后按工程页序播放，跨幻灯片跳转和换页效果仅在原件中保留。
        {props.project.deck.navigation === 'authored' && (props.project.deck.pages.length === 1
          ? '新增页面会启用读者前后翻页。' : '保留自定义跳转，新增页面可从读者目录进入。')}</p>}
      {!!deck.missingSlides?.length && <p>原件缺少第 {deck.missingSlides.join('、')} 张，分页时仅加入可读取的幻灯片。</p>}
      {showSlides && deck.slides.map(slide => {
        const readOnly = slide.shapes.filter(shape => !shape.editable.length)
        const count = (kind: PptxObjectInspection['editable'][number]) => slide.shapes.filter(shape => shape.editable.includes(kind)).length
        return <div key={slide.part}>第 {(slide.sourceIndex ?? slide.index) + 1} 张 · 可改文字 {count('text')} 处，
          可调位置 {count('transform')} 个，可改单元格的表 {count('tableCell')} 个，可换图 {count('replaceImage')} 处
          {readOnly.length > 0 && '。只读对象有 ' + readOnly.map(shape => shape.name || shape.shapeId).join('、')}
          {!!slide.animations?.length && '。含 ' + slide.animations.length + ' 项动画，请在试运行中核对播放效果。'}</div>
      })}
    </details>}
    <DismissibleError message={placeError} onDismiss={() => setPlaceError('')} />
    {chart && props.project && <GlxDataFigureDialog initial={figureDefaults(chart.grid, chart.header)}
      values={chart.values} book={{ path, sheet: chart.sheet,
        trial: props.project.bindings.trials?.find(t => t.path === path && t.sheet === chart.sheet) }}
      onClose={() => setChart(undefined)} onApply={async (value, trial) => {
        const { project, pageId, originPageId, stateId, onPlace, revision } = latest.current
        const target = originPageId ?? pageId
        if (!project || !target || !onPlace || revision !== chart.revision) throw new Error('工作簿已变化，请重新选择制图区域。')
        const result = figurePlacement(project, target, stateId, path, chart.sheet, value, trial)
        await onPlace(result.operations, result.ids, chart.revision, target, result.sources)
      }} />}
    {changed && dirty && !writing && <DismissibleError message="工程已有更新，当前输入仍在编辑器中。请先复制需要保留的内容，再放弃输入并重新打开。" />}
    <DismissibleError message={error}><button type="button" onClick={() => setRetry(value => value + 1)}>重新读取</button></DismissibleError>
    {current?.notices?.map((notice, i) => <p role="status" key={i}>{notice}</p>)}
    {shared.prompt}
    <div className="glx-office-body" key={path}>
      <OfficeSelectionHost.Provider value={officeHost}>
        {current ? renderFile(current) : !error && <p role="status">正在读取工程原件…</p>}
      </OfficeSelectionHost.Provider>
    </div>
  </section>
})
