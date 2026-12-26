import { DismissibleError } from '../ui/DismissibleError'
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, Check, Code2, Link2, MousePointer2, Play, Redo2, RotateCcw, Search, Undo2, X } from 'lucide-react'
import { entryPage, type ProjectData } from '../../core/v2/guolingProject'
import type { GlxAction } from '../../shared/workbench/glxDesktop'
import { documentSourceReplacement } from '../../shared/document/sourceMerge'
import { mergeGlxSource } from '../../shared/html/v2/mergeGlxSource'
import { glxPreviewSandbox, temporaryGlxStorage, temporaryStorageNotice } from '../../shared/html/v2/glxPreviewSandbox'
import { useGlxAiFocus } from './useGlxAiFocus'
import { GlxSourceTabs } from './GlxSourceTabs'
import { originalLabels } from './glxOriginalLabels'
import { useSharedPage } from './glxPageSessions'
import { bindingAtPoint, chartTableField, stageReading } from './GlxBindingsHtml'
import { GlxInlineSvgEditor, inlineGraphic } from './GlxSvgEditor'
import type { GlxBindingSeed } from './GlxBindingsDialog'
import { replacePageCopy } from '../../shared/html/pageCopy'
import { renderDocumentMath } from '../../shared/document/render'
import { inspectHtmlSource, styleRules, type HtmlSourceStyleRule } from '../../shared/html/htmlSourceStructure'
import { inspectProgramRoutes, applyProgramRouteEdit } from '../../shared/html/programRoutes'
import { bytesToDataUrl } from '../export/base64'
import { cssField, cssTargets, editorHit, elementAt, externalTextField, fieldAt, formulaFields, listFieldsAt, liveImageField, moveHit, programSourceAt, replaceHitImage, styleField, type EditorHit, type Field } from './glxSourceEditing'
import { programInterior } from './glxProgramPoint'
import './GlxSourceEditor.css'
import { GlxResizeHandle } from './GlxResizeHandle'
import { GlxLocatorLayer, useGlxLocatorSelection } from './GlxLocatorLayer'
import { previewGlxGeometry } from './glxGeometryPreview'
import { GlxRecordActions } from './GlxRecordActions'
import { GlxProgramFields, type GlxProgramInput } from './GlxProgramFields'
import { GlxExerciseSettings } from './GlxExerciseDialog'
import { GlxDataFigureSettings } from './GlxDataFigureDialog'
import { GlxFormulaDialog } from './GlxPassageTools'
import type { Thumbnail } from './glxRepresentative'

type Point = { x: number; y: number; width?: number; height?: number }
type SourceRange = { from: number; to: number }
type Submission = Extract<GlxAction, { type: 'sources' | 'project' }>
interface Props {
  path: string
  ownerPageId?: string
  source: string
  sourceRange?: SourceRange
  revision: number
  previewUrl?: string
  buildError?: string
  liveHost?: HTMLDivElement
  onPlaying?(playing: boolean): void
  size?: {width: number; height: number}
  point?: Point
  onOrganize?(target?: { text: string; location: string }): Promise<void>
  onBindings?(seed: GlxBindingSeed): void
  thumbnail?: Thumbnail
  onThumbnail?(value: Thumbnail | null): Promise<void>
  onClose(): void
  onDirtyChange(dirty: boolean): void
  onCommit(source: string, expectedRevision: number): Promise<void>
  project?: ProjectData
  onCommitSources?(change: Submission, expectedRevision: number): Promise<void>
  onExternal?(path: string): void
}
export interface GlxSourceEditorHandle {
  flush(): Promise<boolean>
  activePath(): string
  drafts(): Record<string, string>
  openSource(path: string, range?: SourceRange): boolean
}
type Sheet = {
  read(): { before?: string; after: string; dirty: boolean; blocked: boolean; composing: boolean; program?: GlxProgramInput | null }
  accept(next: string): void
}
type SheetProps = Props & {
  displayPath: string
  active: boolean; created: boolean; absent: boolean; saving: boolean; total: number; navigation: ReactNode
  submit(replace?: string): Promise<boolean>
  discard(): void
  locate(hit: EditorHit): boolean
  pinned: boolean
  returnToPage(): void
}
type Selection = { field: Field; label: string; value: string; rule?: HtmlSourceStyleRule }
const message = (error: unknown) => error instanceof Error ? error.message : '修改未提交，输入已保留。'

function sourceOffset(text: string, offset: number) {
  for (let p = text.indexOf('\r\n'); p >= 0 && p < offset; p = text.indexOf('\r\n', p + 2)) offset++
  return offset
}

function preserveEndings(text: string, next: string) {
  if (!text.includes('\r')) return next
  const change = documentSourceReplacement(text.replace(/\r\n?/g, '\n'), next)
  if (!change) return text
  const ending = text.match(/\r\n?|\n/)![0]
  return text.slice(0, sourceOffset(text, change.from)) + change.text.replace(/\n/g, ending) +
    text.slice(sourceOffset(text, change.to))
}

// Source locations use the original UTF-16 offsets. Textareas expose LF even
// when the original file uses CRLF. Only convert the selection, not the file.
function revealRange(area: HTMLTextAreaElement, source: string, { from, to }: SourceRange) {
  const before = source.slice(0, from).replace(/\r\n?/g, '\n')
  area.setSelectionRange(before.length, before.length + source.slice(from, to).replace(/\r\n/g, '\n').length)
  if (!area.clientHeight) return
  const line = before.split('\n'), style = getComputedStyle(area)
  const top = (line.length - 1) * parseFloat(style.lineHeight)
  // Measure the actual text including tabs, CJK and fallback fonts. Character
  // counts alone can easily place a hit outside a narrow, unwrapped pane.
  const probe = document.createElement('span')
  probe.className = 'glx-source-measure'
  probe.textContent = line.at(-1)!
  area.parentElement!.append(probe)
  const left = probe.getBoundingClientRect().width
  probe.remove()
  area.scrollTop = Math.max(0, top - area.clientHeight / 3)
  area.scrollLeft = Math.max(0, left - area.clientWidth / 4)
}

function focusInPanel(area: HTMLTextAreaElement) {
  area.focus({ preventScroll: true })
  const panel = area.closest('.glx-source-panel')
  if (!panel) return
  const box = area.getBoundingClientRect(), edge = panel.getBoundingClientRect()
  if (box.top < edge.top || box.height > edge.height) panel.scrollTop += box.top - edge.top - 6
  else if (box.bottom > edge.bottom) panel.scrollTop += box.bottom - edge.bottom + 6
}

type Tab = { path: string; created?: boolean; range?: SourceRange }

// Keep each textarea mounted for its own selection, scroll and search. Only
// the accepted batch crosses the document history boundary.
export const GlxSourceEditor = forwardRef<GlxSourceEditorHandle, Props>(function GlxSourceEditor(props, ref) {
  const { project, path: root, revision, onCommitSources, onDirtyChange } = props
  const [tabs, setTabs] = useState<Tab[]>([{ path: root, range: props.sourceRange }])
  const label = useMemo(() => originalLabels([...new Set([...Object.keys(project?.files ?? {}), ...tabs.map(t => t.path)])],
    'path', project?.deck.pages), [project?.files, project?.deck.pages, tabs])
  const [active, activate] = useState(root)
  const [entry, start] = useState<{ previous: string; next: string }>()
  const [saving, save] = useState(false)
  const [issue, report] = useState('')
  const [dirty, mark] = useState(new Set<string>())
  const sheets = useRef(new Map<string, Sheet>())
  const pending = useRef<Promise<boolean> | undefined>(undefined)
  const currentEntry = project && entryPage(project)?.id
  const total = dirty.size + (entry ? 1 : 0)
  function status(path: string, changed: boolean) {
    mark(old => {
      if (changed === old.has(path)) return old
      const result = new Set(old)
      if (changed) result.add(path)
      else result.delete(path)
      return result
    })
  }
  useLayoutEffect(() => { onDirtyChange(total > 0) }, [total, onDirtyChange])
  // A manual save and a close request can ask for the same input before
  // React has published the accepted revision. Share the first receipt.
  useLayoutEffect(() => { if (!saving) pending.current = undefined })
  useLayoutEffect(() => {
    if (props.sourceRange) open(root, props.sourceRange)
  }, [props.sourceRange])
  useLayoutEffect(() => {
    if (!project || saving) return
    // Undo of a newly created file removes only its clean tab.
    const keep = tabs.filter(t => t.path === root || t.created || dirty.has(t.path) || typeof project.files[t.path] === 'string')
    if (keep.length < tabs.length) {
      setTabs(keep)
      if (!keep.some(t => t.path === active)) activate(root)
    }
  }, [project, saving])
  function open(path: string, range?: SourceRange, created = false) {
    if (pending.current) return false
    const tab = tabs.find(t => t.path === path)
    if (!tab && !created && typeof project?.files[path] !== 'string') return false
    setTabs(old => !tab ? [...old, { path, range, created }] : range
      ? old.map(t => t.path === path ? { ...t, range: { ...range } } : t) : old)
    activate(path)
    report('')
    return true
  }
  function close(path: string) {
    if (path === root || pending.current) return
    const i = tabs.findIndex(t => t.path === path)
    if (active === path) activate(tabs[i - 1]?.path ?? root)
    status(path, false)
    setTabs(old => old.filter(t => t.path !== path))
    report('')
  }
  function drafts() {
    const values: [string, string][] = []
    for (const [path, sheet] of sheets.current) {
      const value = sheet.read()
      if (value.program !== undefined) {
        try { values.push([path, value.program?.prepare() ?? value.after]) }
        catch { values.push([path, value.after]) }
      } else if (value.dirty) values.push([path, value.after])
    }
    return Object.fromEntries(values)
  }
  const flush = (override?: { path: string; source: string }): Promise<boolean> => {
    if (pending.current) return pending.current
    const changes: Extract<Submission, { type: 'sources' }>['changes'] = []
    const inputs: GlxProgramInput[] = []
    for (const { path } of tabs) {
      const item = sheets.current.get(path)?.read()
      if (!item || item.blocked || item.composing) {
        activate(path)
        report(!item ? '正在打开文件，请稍后重试。' : item.composing ? '请先完成输入法选字。' : '')
        return Promise.resolve(false)
      }
      let after = override?.path === path ? override.source : item.after
      if (item.program !== undefined) {
        try {
          const next = item.program?.prepare()
          if (!item.program || next === undefined) throw new Error('请检查「程序字段与条件」中的输入。')
          inputs.push(item.program)
          after = next
        } catch (error) {
          activate(path)
          report(message(error))
          return Promise.resolve(false)
        }
      }
      if (item.before !== after) changes.push({ path, before: item.before, after })
    }
    const operations = entry && entry.next !== currentEntry
      ? [{ op: 'page.update' as const, pageId: entry.next, patch: {}, entry: true as const }] : undefined
    if (operations && entry?.previous !== currentEntry) {
      report('工程入口已改变，请在文件栏重新选择入口。')
      return Promise.resolve(false)
    }
    if (!changes.length && !operations) {
      for (const input of inputs) input.accepted()
      start(undefined)
      return Promise.resolve(true)
    }
    save(true)
    report('')
    pending.current = Promise.resolve().then(async () => {
      if (onCommitSources) {
        if (changes.length) await onCommitSources({ type: 'sources', changes, operations }, revision)
        else if (operations) await onCommitSources({ type: 'project', operations }, revision)
      } else await props.onCommit(changes[0].after, revision)
      for (const input of inputs) input.accepted()
      for (const change of changes) sheets.current.get(change.path)?.accept(change.after)
      setTabs(old => old.map(t => t.created ? { ...t, created: false } : t))
      start(undefined)
      mark(new Set())
      onDirtyChange(false)
      return true
    }).catch(error => {
      report(message(error))
      return false
    }).finally(() => save(false))
    return pending.current
  }
  function locate(hit: EditorHit) {
    if (!project || !onCommitSources) return false
    const result = programSourceAt(root, props.source, project.files, hit)
    if (result) return Object.hasOwn(drafts(), result.path) ? open(result.path) :
      open(result.path, { from: result.from, to: result.to })
    const issue = externalTextField(root, props.source, project.files, hit)?.issue
    if (issue) throw new Error(issue)
    return false
  }
  useImperativeHandle(ref, () => ({ flush, openSource: open, drafts, activePath: () => active }))
  const split = active !== root && !!(props.liveHost || props.previewUrl) && /\.html?$/i.test(root)
  return <div className="glx-source-set">
    <SourceFailure frame={props.liveHost} error={props.buildError} project={project} open={open} drafts={drafts} />
    <DismissibleError className="glx-source-issue" message={issue} onDismiss={() => report('')} />
    <div className="glx-source-stack" data-split={split}>
    {tabs.map(tab => {
      const { path } = tab
      const owner = path === root, source = owner ? props.source : project?.files[path]
      const selected = active === path
      return <SourceSheet {...props} key={path} path={path} source={typeof source === 'string' ? source : ''}
        displayPath={(selected && split ? '正在编辑　' : '') + (path.startsWith('web/') ? label(path) : path)}
        active={selected} ref={sheet => { if (sheet) sheets.current.set(path, sheet); else sheets.current.delete(path) }}
        created={!!tab.created} absent={typeof (project ? project.files[path] : source) !== 'string'} sourceRange={tab.range}
        liveHost={owner ? props.liveHost : undefined} previewUrl={owner ? props.previewUrl : undefined}
        onOrganize={owner ? props.onOrganize : undefined} onThumbnail={owner ? props.onThumbnail : undefined}
        point={owner ? props.point : undefined} onDirtyChange={value => status(path, value)}
        saving={saving} total={total} submit={next => flush(next === undefined ? undefined : { path, source: next })}
        discard={() => close(path)} locate={locate} pinned={split && owner} returnToPage={() => open(root)}
        navigation={selected && project && onCommitSources && <GlxSourceTabs project={project} active={active} label={label}
          disabled={saving} entry={entry?.next ?? currentEntry} onEntry={id => start(currentEntry && id !== currentEntry
            ? { previous: currentEntry, next: id } : undefined)}
          tabs={tabs} dirty={dirty} drafts={drafts} open={open} close={close} onExternal={props.onExternal} />} />
    })}
    </div>
  </div>
})

function SourceFailure({ frame, error, project, open, drafts }: {
  frame?: HTMLDivElement; error?: string; project?: ProjectData
  open: GlxSourceEditorHandle['openSource']; drafts: GlxSourceEditorHandle['drafts']
}) {
  const [failure, setFailure] = useState('')
  useLayoutEffect(() => {
    if (!frame) return
    const sync = () => setFailure(frame.querySelector('.glx-load-failure')?.textContent ?? '')
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(frame, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [frame])
  const problem = frame ? failure : error
  if (!problem) return null
  // esbuild reports project paths and one-based lines with zero-based
  // UTF-8 byte columns. Don't apply old offsets to a modified buffer.
  const match = /(?:^|\n)\s*(?:project:)?([^:\r\n]+):(\d+):(\d+):/.exec(problem)
  const path = match?.[1], code = path && project?.files[path]
  const locate = () => {
    if (!path || !match || typeof code !== 'string') return
    if (Object.hasOwn(drafts(), path)) return open(path)
    const lines = /\r\n?|\n/g
    let at = 0
    for (let i = 1; i < Number(match[2]); i++) {
      if (!lines.exec(code)) return open(path)
      at = lines.lastIndex
    }
    const line = code.slice(at, lines.exec(code)?.index ?? code.length)
    const bytePrefix = new TextEncoder().encode(line).subarray(0, Number(match[3]))
    const from = at + new TextDecoder().decode(bytePrefix).length
    const length = (line.codePointAt(from - at) ?? 0) > 0xffff ? 2 : 1
    open(path, { from, to: Math.min(code.length, from + length) })
  }
  if (frame && typeof code !== 'string') return null
  const location = typeof code === 'string' && <button type="button" onClick={locate}>查看错误位置 · {path} 第 {match?.[2]} 行</button>
  return frame ? <div className="glx-source-issue">{location}</div>
    : <DismissibleError className="glx-source-issue" message={problem}>{location}</DismissibleError>
}

const SourceSheet = forwardRef<Sheet, SheetProps>(function SourceSheet(
  { project, source, sourceRange, revision, path, displayPath, ownerPageId, previewUrl, liveHost, onPlaying, size, point, onClose, onDirtyChange, onOrganize, onBindings,
    thumbnail, onThumbnail, active, created, absent, saving, total, navigation, submit, discard, locate, pinned, returnToPage }, ref) {
  const html = /\.html?$/i.test(path), css = /\.css$/i.test(path)
  const hasPreview = html && !!(previewUrl || liveHost)
  const frame = useRef<HTMLIFrameElement>(null), stage = useRef<HTMLDivElement>(null)
  const [loadedUrl, setLoadedUrl] = useState<string>()
  const sharedSlot = useRef<HTMLDivElement>(null)
  const code = useRef<HTMLTextAreaElement>(null), input = useRef<HTMLTextAreaElement>(null)
  const gutter = useRef<HTMLPreElement>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const [searching, showFind] = useState(false), [query, find] = useState('')
  const [range, highlight] = useState<SourceRange>()
  // Chromium shares textarea undo across the document. Keep only this
  // buffer's unsubmitted replacements, discarding them at accept/reset.
  type Edit = { at: number; before: string; after: string; typing?: number }
  const undo = useRef<Edit[]>([]), redo = useRef<Edit[]>([])
  const composingCode = useRef<string | undefined>(undefined)
  const [expanded, expand] = useState(true)
  const codeOpen = expanded || !hasPreview
  const [jump, setJump] = useState<{ range?: SourceRange; focus: 'code' | 'input' | 'none' }>()
  const [scale, setScale] = useState(1)
  const [base, setBase] = useState({ source, revision, path, created })
  const [draft, setDraft] = useState(source), [selection, setSelection] = useState<Selection>()
  const [hit, setHit] = useState<EditorHit & { row?: ReturnType<typeof listFieldsAt> }>(), [playing, setPlaying] = useState(false)
  const [issue, setIssue] = useState(''), [picking, setBusy] = useState(false)
  const busy = picking || saving
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const view = ownerPageId ? project?.deck.pages.find(p => p.id === ownerPageId && p.path === path)?.view : undefined
  const managed = !!view || !!project?.deck.pages.some(p => p.view && p.path === path)
  const [pageIndex, setPageIndex] = useState(view?.index ?? 0)
  useLayoutEffect(() => { if (view) setPageIndex(view.index) }, [ownerPageId, view?.index])
  const previewIndex = useRef<number | null>(null)
  const composing = useRef(false)
  const request = useRef(0)
  const initialPick = useRef(!sourceRange && point && point.x >= 0 && point.y >= 0 ? point : undefined)
  type Drag = { x: number; y: number; request: number; pointer: number; hit?: EditorHit
    drop?: { x: number; y: number; left: number; top: number } }
  const drag = useRef<Drag | null>(null)
  const width = size?.width || point?.width || 1280, height = size?.height || point?.height || 720
  const tree = useMemo(() => html ? inspectHtmlSource(base.source) : undefined, [html, base.source])
  const inlineSvg = useMemo(() => tree && hit && inlineGraphic(tree, hit), [tree, hit])
  const [graphic, showGraphic] = useState<ReturnType<typeof inlineGraphic>>()
  const [graphicDirty, setGraphicDirty] = useState(false)
  const [programDirty, setProgramDirty] = useState(false)
  const applyingProgram = useRef(false)
  const programInput = useRef<GlxProgramInput | undefined>(undefined)
  const applyingGraphic = useRef(false)
  const program = useMemo(() => html ? inspectProgramRoutes(base.source)
    : /\.[cm]?js$/i.test(path) ? inspectProgramRoutes(base.source, 'module') : undefined, [html, path, base.source])
  const page = program ? Math.min(pageIndex, program.pages.length - 1) : 0
  const formulas = useMemo(() => html ? formulaFields(base.source) : [], [html, base.source])
  const [editingFormula, setEditingFormula] = useState(false)
  const formula = selection?.field.display !== undefined ? selection.field : formulas.length === 1 ? formulas[0] : undefined
  const rules = useMemo(() => tree?.rules ?? (css ? styleRules(base.source) : []), [tree, css, base.source])
  const targets = useMemo(() => selection?.rule ? cssTargets(selection.rule) : [], [selection?.rule])
  const edit = useMemo(() => {
    if (!selection || selection.value === selection.field.value) return { source: draft }
    try { return { source: selection.field.replace(selection.value) } }
    catch (error) { return { source: draft, error: message(error) } }
  }, [draft, selection])
  const dirty = base.created || edit.source !== base.source || !!edit.error
  const stale = base.created ? !absent : absent || source !== base.source
  const blocked = dirty || busy || stale || programDirty
  const preview = useMemo(() => {
    if (selection?.field.display === undefined || edit.error) return
    try { return renderDocumentMath(selection.value, selection.field.display) } catch { return }
  }, [selection, edit.error])
  const reset = (value = source, next = value) => {
    undo.current.length = redo.current.length = 0
    highlight(undefined)
    request.current++
    stopDrag()
    setHit(undefined)
    setSelection(undefined)
    setDraft(next)
    setBase({ source: value, revision, path, created: absent && value === source })
    setIssue('')
  }
  useLayoutEffect(() => {
    if (!absent && stale && (!dirty || source === edit.source && !edit.error)) reset()
  }, [source, revision, absent])
  useLayoutEffect(() => { onDirtyChange(dirty || graphicDirty || programDirty) }, [dirty, graphicDirty, programDirty, onDirtyChange])
  const commit = (next: string) => submit(next)
  const flush = () => submit()
  useImperativeHandle(ref, () => ({
    read: () => ({ before: base.created ? undefined : base.source, after: edit.source, dirty,
      program: programDirty && !applyingProgram.current ? programInput.current ?? null : undefined,
      blocked: !!edit.error || stale && dirty || graphicDirty && !applyingGraphic.current, composing: composing.current }),
    accept(next) {
      reset(next)
      setBase({ source: next, revision, path, created: false })
    },
  }))
  const showPage = (index: number) => {
    if (program?.previewFunction) frame.current?.contentWindow?.postMessage({ type: 'glx.edit.page', index }, '*')
  }
  const reorder = async (to: number) => {
    if (!program || program.orderIssue || to === page || busy || dirty) return
    const ids = program.pages.map(row => row.id)
    ids.splice(to, 0, ids.splice(page, 1)[0]!)
    const next = applyProgramRouteEdit(base.source, { kind: 'order', ids }, html ? 'html' : 'module')
    if (!next) { setIssue('内页来源已改变，请核对当前稿的页序。'); return }
    setDraft(next)
    setSelection(undefined)
    const prior = previewIndex.current
    previewIndex.current = to
    if (await commit(next)) setPageIndex(to)
    else previewIndex.current = prior
  }
  const select = (field: Field, label: string, focus = true, rule?: HtmlSourceStyleRule) => {
    setSelection({ field, label, value: field.value, rule })
    setIssue('')
    setJump({ range: { from: field.from, to: field.to }, focus: focus ? 'input' : 'none' })
  }
  // Each explicit search activation supplies a fresh range. Editing, saving
  // and other renders must never pull focus back to an earlier search hit.
  useLayoutEffect(() => {
    if (!sourceRange) return
    const { from, to } = sourceRange
    if (edit.error || stale || from < 0 || to < from || to > edit.source.length) {
      setIssue('当前稿已改变，请重新查找。')
      return
    }
    request.current++
    initialPick.current = undefined
    if (!dirty) setSelection(undefined)
    setHit(undefined)
    setIssue('')
    expand(true)
    setJump({ range: sourceRange, focus: 'code' })
  }, [sourceRange])
  useLayoutEffect(() => {
    if (!jump || !code.current) return
    if (jump.focus === 'code') focusInPanel(code.current)
    if (jump.range) revealRange(code.current, edit.source, jump.range)
    if (jump.focus === 'input' && input.current) {
      focusInPanel(input.current)
      input.current.select()
    }
  }, [jump])
  // An unplaced file gets its preview asynchronously. If it arrives after a
  // search, keep the selection in view as the full-width source pane shrinks.
  useLayoutEffect(() => {
    const area = code.current
    if (hasPreview && area && document.activeElement === area && area.selectionStart !== area.selectionEnd)
      revealRange(area, area.value, { from: area.selectionStart, to: area.selectionEnd })
  }, [hasPreview])
  const locateSelection = () => {
    expand(true)
    const field = selection?.field
    setJump({ focus: 'code', range: field && { from: field.from, to: field.to + edit.source.length - base.source.length } })
  }
  // Render only the visible line numbers, even for large author programs.
  const lineCount = useMemo(() => {
    let count = 1
    for (let i = 0; i < edit.source.length; ++i)
      if (edit.source[i] === '\n' || edit.source[i] === '\r' && edit.source[i + 1] !== '\n') count++
    return count
  }, [edit.source])
  const syncGutter = () => {
    const area = code.current, numbers = gutter.current
    if (!area || !numbers || !area.clientHeight) return
    const height = parseFloat(getComputedStyle(area).lineHeight)
    const first = Math.floor(area.scrollTop / height)
    const visible = Math.min(lineCount - first, Math.ceil(area.clientHeight / height) + 1)
    numbers.textContent = Array.from({ length: visible }, (_, i) => String(first + i + 1)).join('\n')
    numbers.style.transform = 'translateY(' + (first * height - area.scrollTop) + 'px)'
  }
  useLayoutEffect(() => {
    if (!codeOpen || !code.current) return
    syncGutter()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(syncGutter)
    observer.observe(code.current)
    return () => observer.disconnect()
  }, [active, codeOpen, lineCount])

  useLayoutEffect(() => {
    const box = stage.current
    if (!box) return
    const fit = () => {
      const scale = Math.min(box.clientWidth / width, box.clientHeight / height)
      if (scale > 0) setScale(scale)
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const resize = new ResizeObserver(fit)
    resize.observe(box)
    return () => resize.disconnect()
  }, [width, height, previewUrl, html, liveHost, codeOpen])

  // Chromium's state-preserving move keeps the exact same browsing context and
  // the original React owner. Returning to the canvas must not re-run the app.
  useLayoutEffect(() => {
    const slot = sharedSlot.current
    const parent = liveHost?.parentElement
    const child = liveHost?.querySelector('iframe')
    if (!slot || !parent || !child || !liveHost) return
    const oldTitle = child.title
    slot.moveBefore(liveHost, null)
    // Explicit restart and structural source edits can replace just the iframe.
    const bind = () => {
      frame.current = liveHost.querySelector('iframe')
      if (frame.current) frame.current.title = '原件画面'
    }
    bind()
    const observer = new MutationObserver(bind)
    observer.observe(liveHost, { childList: true, subtree: true })
    const first = initialPick.current
    initialPick.current = undefined
    if (first) pick(first.x, first.y)
    return () => {
      observer.disconnect()
      if (parent.isConnected && liveHost.parentElement === slot) parent.moveBefore(liveHost, null)
      if (frame.current) frame.current.title = oldTitle
      frame.current = null
    }
  }, [liveHost])

  // A shared original already carries its own layer and playback controller.
  // Only standalone previews need one here, after this URL has finished loading.
  const standalone = !liveHost && !!previewUrl && loadedUrl === previewUrl
  // A live canvas keeps its current browsing context and its own controller.
  // A separately loaded original must visit the selected view once per load.
  const visit = useMemo(() => ownerPageId ? { id: ownerPageId } : undefined, [ownerPageId, previewUrl])
  const arrived = useSharedPage(frame, standalone, ownerPageId ?? '', view && !liveHost ? {
    view, visit, changed: index => setPageIndex(index),
    refused(index) {
      initialPick.current = undefined
      if (index !== undefined) setPageIndex(index)
      setIssue('原网页未切换到所选页面，已保留当前画面。')
    },
  } : undefined)
  useLayoutEffect(() => {
    if (!standalone || !arrived || !view || !initialPick.current) return
    const point = initialPick.current
    initialPick.current = undefined
    if (!dirty && !playing) pick(point.x, point.y)
  }, [standalone, arrived, view])
  useLayoutEffect(() => {
    if (standalone) frame.current?.contentWindow?.postMessage({
      type: 'glx.edit.control', playing, editable: !playing && !blocked,
    }, '*')
  }, [standalone, playing, blocked])
  useGlxLocatorSelection(hit && frame.current ? { placement: { frame: frame.current }, hit } : undefined)

  function stopDrag() {
    const item = drag.current
    drag.current = null
    if (item?.hit && frame.current) previewGlxGeometry(frame.current, item.hit)
    setOffset({ x: 0, y: 0 })
  }
  useLayoutEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !drag.current) return
      event.preventDefault()
      event.stopPropagation()
      request.current++
      stopDrag()
    }
    if (hasPreview && !playing) window.addEventListener('keydown', cancel, true)
    return () => {
      window.removeEventListener('keydown', cancel, true)
      if (drag.current) stopDrag()
    }
  }, [hasPreview, playing, previewUrl, liveHost])
  // A fast pointer release can arrive before the asynchronous hit. Keep that
  // one delta with the matching request and finish once both are available.
  function drop(item: Drag) {
    const target = item.hit, delta = item.drop
    if (!target || !delta || !tree || blocked || item.request !== request.current) return
    stopDrag()
    if (target.liveBox?.movable === false) return
    try {
      if (target.canvasRow && programInterior(target, (item.x - delta.left) / scale, (item.y - delta.top) / scale, scale)) {
        setIssue('请返回画布拖动图形，预览移动和可同步调整的点击范围。')
        return
      }
      const next = moveHit(base.source, tree, target, delta.x / scale, delta.y / scale)
      setDraft(next); setSelection(undefined); void commit(next)
    } catch (error) { setIssue(message(error)) }
  }

  const pick = (x: number, y: number) => {
    if (frame.current?.matches('[data-stale=true],[data-syncing=true]') || liveHost?.dataset.awaiting) {
      setIssue('当前画面尚未同步，请更新后再点选。')
      request.current++
      return
    }
    const id = ++request.current
    frame.current?.contentWindow?.postMessage({ type: 'glx.edit.activate', request: id, x, y }, '*')
    return id
  }
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (!tree || !frame.current || event.source !== frame.current.contentWindow ||
        event.data?.request !== request.current || blocked || playing) return
      if (event.data.type === 'glx.edit.miss') return stopDrag()
      if (event.data.type !== 'glx.edit.hit') return
      const parsed = editorHit.safeParse(event.data)
      if (!parsed.success) return
      const next = parsed.data
      const item = drag.current
      if (item?.request === next.request) {
        item.hit = next
        if (item.drop) {
          drop(item)
          if (next.liveBox?.movable !== false) return
        }
      }
      const row = listFieldsAt(base.source, next)
      setHit({ ...next, row })
      if (next.pageIndex !== undefined && next.pageIndex >= 0) {
        previewIndex.current = next.pageIndex
        setPageIndex(next.pageIndex)
      }
      try {
        if (!row && next.text && locate(next)) return
        const field = row ? row.text : fieldAt(base.source, tree, next, formulas)
        const style = !row && styleField(base.source, tree, next)
        if (field) select(field, field.display === undefined ? '选中文字' : '公式 LaTeX')
        else if (row?.styles.size) {
          setSelection(undefined)
          setIssue(next.text ? '这处文字无法单独定位。仍可修改列表项样式。' : '')
        }
        else if (style) {
          select(style, '行内 CSS', false)
          if (next.text || next.latex) {
            const content = next.latex ? '公式' : '文字'
            setIssue(`无法唯一定位这处${content}的源码。仍可编辑样式，请在右侧源码中修改${content}。`)
          }
        } else {
          setSelection(undefined)
          setIssue(next.liveBox?.movable ? '' : '无法唯一定位这处内容，请在右侧源码中修改。')
        }
      } catch (error) { setSelection(undefined); setIssue(message(error)) }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [tree, base.source, dirty, formulas, busy, playing, locate, scale, stale, programDirty])
  const row = hit?.row
  const style = !row && tree && hit && styleField(base.source, tree, hit)
  const swapRow = (swap: () => string) => {
    const next = swap()
    setDraft(next)
    setSelection(undefined)
    void commit(next)
  }
  const replaceImage = async (all = false) => {
    if (!hit || !tree) return
    setBusy(true)
    setIssue('')
    try {
      const asset = await window.desktopAPI.selectImage()
      if (!asset || request.current !== hit.request || !stage.current || stage.current.closest('[hidden]')) return
      const next = replaceHitImage(base.source, tree, hit, bytesToDataUrl(Uint8Array.from(asset.bytes), asset.mimeType), all)
      setDraft(next)
      setSelection(undefined)
      await commit(next)
    } catch (error) { setIssue(message(error)) }
    finally { setBusy(false) }
  }
  const label = hit?.box.at(-1)
  const binding = useMemo(() => {
    if (!project || !hit) return
    const seed = bindingAtPoint(project, path, hit)
    if (seed && (seed.mode === 'publicCells' || seed.targetPath !== path || seed.targetField?.startsWith('记录 · ') ||
        project.bindings.links.some(({ to }) => to.path === seed.targetPath && to.field === seed.targetField))) return seed
  }, [project, hit, path])
  const origin = binding && project?.bindings.links.find(({ to }) => to.path === binding.targetPath && to.field === binding.targetField)?.from
  const table = useMemo(() => html && hit && !origin && chartTableField(path, base.source, hit), [html, hit, origin, path, base.source])
  function bindPickedText() {
    if (binding) return onBindings?.(binding)
    if (table && selection?.field === table) return onBindings?.({ targetPath: path, targetField: table.key })
    if (!tree || !hit || !selection || !onBindings) return
    const node = elementAt(tree, hit.path)
    if (!node?.address || node.children.length !== 1 || node.children[0].kind !== 'text'
        || node.children[0].address?.from !== selection.field.from || node.children[0].address?.to !== selection.field.to) {
      setIssue('请选择原件中一段独立文字。程序生成的读数请在其数据来源处联动。')
      return
    }
    try { onBindings(stageReading(path, source, node.address, node.attributes.id)) }
    catch (error) { setIssue(message(error)) }
  }
  const error = edit.error || issue
  function restoreInput() {
    if (!absent) return reset()
    if (created) return discard()
    reset(base.source)
    setBase({ source: base.source, path, revision, created: false })
  }
  const focus = useMemo(() => {
    if (!active || !range || range.from === range.to || !codeOpen) return
    const text = edit.source.slice(range.from, range.to)
    const line = edit.source.slice(0, range.from).split(/\r\n?|\n/).length
    const endLine = line + text.replace(/(?:\r\n?|\n)$/, '').split(/\r\n?|\n/).length - 1
    return { kind: 'source' as const, path, text, ...range, line, endLine, draft: dirty }
  }, [active, range, codeOpen, edit.source, path, dirty])
  const reference = useGlxAiFocus(focus)
  function search(direction: number) {
    const area = code.current
    if (!area || !query) return
    const from = direction > 0 ? area.value.indexOf(query, area.selectionEnd)
      : area.value.lastIndexOf(query, area.selectionStart - query.length)
    const offset = from >= 0 ? from : direction > 0 ? area.value.indexOf(query) : area.value.lastIndexOf(query)
    if (offset < 0) return setIssue('此文件中没有“' + query + '”。')
    setIssue('')
    focusInPanel(area)
    revealRange(area, area.value, { from: offset, to: offset + query.length })
  }
  function selectCode(area: HTMLTextAreaElement) {
    if (area.selectionStart === area.selectionEnd) return highlight(undefined)
    const start = sourceOffset(edit.source, area.selectionStart), end = sourceOffset(edit.source, area.selectionEnd)
    highlight({ from: start, to: end })
  }
  function editText(before: string, after: string, typing = false) {
    const change = documentSourceReplacement(before, after)
    if (!change) return
    const last = undo.current.at(-1), now = performance.now()
    const { from, to, text } = change
    if (typing && last?.typing !== undefined && now - last.typing < 800 && from === to &&
      from === last.at + last.after.length) {
      last.after += text
      last.typing = now
    } else undo.current.push({ at: from, before: before.slice(from, to), after: text, typing: typing ? now : undefined })
    redo.current.length = 0
  }
  function history(backwards: boolean) {
    if (busy || composing.current || edit.error || programDirty) return
    const previous = backwards ? undo.current : redo.current
    const step = previous.at(-1)
    if (!step) return
    const { at, before, after } = step
    const current = backwards ? after : before, next = backwards ? before : after
    if (edit.source.slice(at, at + current.length) !== current) return
    previous.pop()
    const future = backwards ? redo.current : undo.current
    future.push(step)
    setDraft(edit.source.slice(0, at) + next + edit.source.slice(at + current.length))
    setSelection(undefined); setHit(undefined); setIssue('')
    setJump({ range: { from: at, to: at + next.length }, focus: 'code' })
  }
  return <section className="glx-source-editor" aria-label={pinned ? '原件画面' : '网页与源码'}
    hidden={!active && !pinned} data-pinned={pinned}
    onCompositionStart={() => { composing.current = true }}
    onCompositionEnd={() => { composing.current = false }}>
    {graphic && <GlxInlineSvgEditor html={source} graphic={graphic} onDirty={setGraphicDirty} path={path}
      project={project} onBindings={onBindings}
      onClose={() => showGraphic(undefined)} commit={async next => {
        applyingGraphic.current = true
        try { return await commit(next) }
        finally { applyingGraphic.current = false }
      }} />}
    <div className="glx-source-tools">
      <button disabled={busy} title="返回画布" aria-label="返回画布" onClick={async () => { if (await flush()) onClose() }}><ArrowLeft /><span>返回画布</span></button>
      <strong title={path}>{displayPath}</strong>
      {selection && <button className="glx-source-selected" disabled={busy} title={selection.label + ' · ' + selection.value.slice(0, 100)}
        onClick={() => { if (input.current) focusInPanel(input.current) }}>
        <span>{selection.value.trim().slice(0, 28) || selection.label}</span>
      </button>}
      {inlineSvg && <button type="button" disabled={blocked} onClick={() => showGraphic(inlineSvg)}>编辑 SVG</button>}
      {table && <button type="button" disabled={blocked} onClick={() => select(table, '原表读数')}>编辑原表读数</button>}
      {html && onBindings && !(origin && hit?.list) && (binding || selection?.label === '选中文字' || selection?.label === '原表读数') && <button disabled={blocked} type="button"
        title={dirty ? '先应用当前修改' : '查看来源、建立或更换此处的单元格联动'} onClick={bindPickedText}>
        <Link2 /><span>{origin || binding?.mode === 'publicCells' ? '查看数据来源' : '数据联动'}</span></button>}
      {html && onOrganize && <button disabled={blocked} className="glx-source-organize"
        title={dirty ? '先应用当前修改' : '把整理要求和当前原件引用加入助手草稿，确认后再发送'}
        onClick={async () => {
          try {
            // The observed text and DOM position help identify the user's
            // choice. Neither is a source address or a write instruction.
            const text = hit?.text?.trim()
            const nodes = hit?.path ?? []
            const anchor = nodes.findLastIndex(node => !!node.id)
            const location = nodes.slice(Math.max(0, anchor)).map(node => node.id
              ? `${node.name}#${node.id}` : `${node.name}:nth-child(${node.index + 1})`).join(' > ')
            await onOrganize(text && location ? { text: text.slice(0, 160), location: location.slice(0, 240) } : undefined)
          }
          catch (error) { setIssue(message(error)) }
        }} aria-label="AI 整理源码">AI<span>整理源码</span></button>}
      {hasPreview && <button aria-expanded={codeOpen} aria-label={codeOpen ? '收起源码' : '展开源码'} title={codeOpen ? '收起源码' : '展开源码'}
        onClick={() => codeOpen ? expand(false) : locateSelection()}><Code2 /><span>{codeOpen ? '收起源码' : '展开源码'}</span></button>}
      {hasPreview && <button disabled={blocked} aria-pressed={playing}
        aria-label={playing ? '点选编辑' : '运行交互'} title={playing ? '点选编辑' : '运行交互'} onClick={() => {
        onPlaying?.(!playing); setPlaying(!playing); setHit(undefined); setSelection(undefined); setIssue(''); request.current++
      }}>{playing ? <><MousePointer2 /><span>点选编辑</span></> : <><Play /><span>运行交互</span></>}</button>}
      <button disabled={busy || !dirty} title="还原此文件输入" aria-label="还原输入" onClick={restoreInput}><RotateCcw /><span>还原输入</span></button>
      <button className="glx-source-apply" disabled={busy || !total || stale && dirty || !!edit.error}
        title={busy ? '正在写入' : '应用修改'} aria-label={busy ? '正在写入' : '应用修改'}
        onClick={() => void flush()}><Check /><span>{busy ? '正在写入' : total > 1 ? '一起应用 · ' + total : '应用修改'}</span></button>
    </div>
    {navigation}
    {stale && <div className="glx-source-issue" role="alert">
      {absent ? '这份原件已移除。' : '这份原件已更新。'}{dirty ? '本地输入仍在下方，选择如何继续。' : '可恢复原件或直接返回。'}
      {!absent && <details><summary>对照工程当前稿</summary><pre>{source}</pre></details>}
      {!edit.error && <>
        {!absent && !base.created && <button onClick={() => {
          const merged = mergeGlxSource(path, base.source, edit.source, source)
          if (merged === undefined) setIssue('双方改到了同一处，请核对后选用。')
          else reset(source, merged)
        }}>合并不重叠的修改</button>}
        <button onClick={() => reset(source, edit.source)}>{absent ? '按原路径恢复草稿' : '用本地输入作为草稿'}</button>
      </>}
      {dirty && <button onClick={restoreInput}>{absent ? '放弃本地输入' : '采用工程当前稿'}</button>}
    </div>}
    <DismissibleError className="glx-source-issue" message={error} onDismiss={() => setIssue('')} />
    <div className="glx-source-body" data-source-open={codeOpen}>
      {hasPreview && <div className="glx-source-scene">
        <div ref={stage} className="glx-source-stage" data-locate={!playing && !blocked}>
          <div style={{ width: width * scale, height: height * scale, position: 'relative' }}>
            {liveHost ? <div ref={sharedSlot} className="glx-embedded-frame" style={{ width, height, transform: 'scale(' + scale + ')' }} />
              : <iframe ref={frame} title="原件画面" sandbox={glxPreviewSandbox(previewUrl)} src={previewUrl}
              style={{ width, height, transform: 'scale(' + scale + ')' }}
              onLoad={() => {
                setLoadedUrl(previewUrl)
                if (view) return
                const point = initialPick.current
                initialPick.current = undefined
                if (point && !dirty && !playing) pick(point.x, point.y)
                else if (previewIndex.current !== null) showPage(previewIndex.current)
              }} />}
            {standalone && !playing && !blocked && <GlxLocatorLayer frame={frame} viewBox={`0 0 ${width} ${height}`} />}
            {!playing && <div className="glx-source-pick" data-testid="glx-source-pick"
              onPointerDown={event => {
                if (pinned) returnToPage()
                if (event.button !== 0 || blocked) return
                const { left, top, width, height } = event.currentTarget.getBoundingClientRect()
                setSelection(undefined); setHit(undefined); setIssue('')
                const id = pick((event.clientX - left) / width, (event.clientY - top) / height)
                if (id === undefined) return
                drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, request: id }
                event.currentTarget.setPointerCapture(event.pointerId)
              }}
              onPointerMove={event => {
                const start = drag.current
                if (start?.pointer !== event.pointerId || start.drop || !start.hit || start.hit.liveBox?.movable === false) return
                const x = event.clientX - start.x, y = event.clientY - start.y
                const moving = Math.hypot(x, y) >= 3
                setOffset(moving ? { x, y } : { x: 0, y: 0 })
                if (frame.current && !start.hit.canvasRow)
                  previewGlxGeometry(frame.current, start.hit, moving ? { dx: x / scale, dy: y / scale } : undefined)
              }}
              onPointerCancel={stopDrag}
              onLostPointerCapture={() => { if (drag.current && !drag.current.drop) stopDrag() }}
              onPointerUp={event => {
                const start = drag.current
                if (start?.pointer !== event.pointerId) return
                const x = event.clientX - start.x, y = event.clientY - start.y
                if (!tree || blocked || Math.hypot(x, y) < 3) return stopDrag()
                const { left, top } = event.currentTarget.getBoundingClientRect()
                start.drop = { x, y, left, top }
                drop(start)
              }}>
              {hit && <div className="glx-source-outline" style={{ left: hit.rect.x * scale + offset.x, top: hit.rect.y * scale + offset.y,
                width: hit.rect.width * scale, height: hit.rect.height * scale }} />}
              {hit && tree && !blocked && hit.liveBox?.movable !== false && !offset.x && !offset.y && <GlxResizeHandle frame={frame.current ?? undefined} hit={hit} scale={scale} tree={tree}
                source={base.source} onCommit={next => { setDraft(next); setSelection(undefined); void commit(next) }} onError={setIssue} />}
            </div>}
          </div>
        </div>
        {standalone && playing && temporaryGlxStorage(previewUrl) && <small role="status">{temporaryStorageNotice}</small>}
        {pinned ? <button className="glx-source-owner" title={'返回 ' + path} onClick={returnToPage}>
          固定预览<strong>{displayPath}</strong><span>返回原件</span></button>
          : codeOpen && <small>{playing ? '可操作页面中的按钮和交互。' : dirty ? '应用修改后刷新画面。' : '点选文字或公式进行修改，拖动对象可移动，拖动角点等比缩放。'}</small>}
      </div>}
      <div className="glx-source-panel">
        {!codeOpen && !selection && <small>{playing ? '当前正在运行，点击「点选编辑」可继续修改。' : dirty ? '有待应用的修改，可展开源码继续编辑。' : '点选画面中的文字、图片或公式，在这里修改。'}</small>}
        {!managed && program && program.pages.length > 1 && <div className="glx-source-order">
          <div>{program.previewFunction ? '程序内页' : '选择调序对象'} · 共 {program.pages.length} 页</div>
          <div className="glx-source-fields">
            <select aria-label="选择程序内页" disabled={blocked} value={page} onChange={event => {
              request.current++
              setHit(undefined)
              setSelection(undefined)
              const index = Number(event.target.value)
              previewIndex.current = index
              setPageIndex(index)
              showPage(index)
            }}>
              {program.pages.map((row, i) => <option key={row.id} value={i}>{i + 1} · {row.title}</option>)}
            </select>
            <button title="上移内页" aria-label="上移内页" disabled={blocked || !!program.orderIssue || page === 0}
              onClick={() => void reorder(page - 1)}><ArrowUp /></button>
            <button title="下移内页" aria-label="下移内页" disabled={blocked || !!program.orderIssue || page === program.pages.length - 1}
              onClick={() => void reorder(page + 1)}><ArrowDown /></button>
            <select aria-label="移至内页位置" value="" disabled={blocked || !!program.orderIssue}
              onChange={event => void reorder(Number(event.target.value))}>
              <option value="" disabled>移至…</option>
              {program.pages.map((row, i) => <option key={row.id} value={i} disabled={page === i}>第 {i + 1} 页</option>)}
            </select>
          </div>
          {program.orderIssue && <small>{program.orderIssue}</small>}
        </div>}
        {html && <GlxExerciseSettings source={base.source} disabled={blocked || playing} onApply={next => void commit(next)} />}
        {html && <GlxDataFigureSettings source={base.source} disabled={blocked || playing} onApply={next => void commit(next)} />}
        {(programDirty || (html ? /<script\b/i.test(base.source) : /\.[cm]?js$/i.test(path))) &&
          <GlxProgramFields source={base.source} html={html} program={program} issue={setIssue}
            path={path} project={project} onBindings={onBindings} input={programInput} range={sourceRange}
            blocked={dirty || busy || stale || playing} onPending={setProgramDirty} commit={async next => {
              applyingProgram.current = true
              try { return await commit(next) }
              finally { applyingProgram.current = false }
            }} />}
        <GlxRecordActions source={base.source} program={program} page={page} managed={managed} html={html} hit={hit}
          reading={origin && onBindings ? { label: (origin.sheet ?? origin.path) + '!' + origin.field, open: bindPickedText } : undefined}
          blocked={blocked || playing} thumbnail={thumbnail} onThumbnail={onThumbnail} commit={commit}
          issue={setIssue} onStep={index => { previewIndex.current = index; setPageIndex(index) }}
          locate={range => { expand(true); setJump({ range, focus: 'code' }) }} />
        <div className="glx-source-fields">
          {row && row.styles.size > 0 && <select aria-label="列表项样式" value="" disabled={blocked} onChange={event => {
            const name = event.target.value
            select(row.styles.get(name)!, '列表项 · ' + name)
          }}>
            <option value="" disabled>列表项样式</option>
            {[...row.styles.keys()].map(name => <option key={name} value={name}>{name}</option>)}
          </select>}
          {(row?.up || row?.down) && <>
            <button title="上移列表项" aria-label="上移列表项" disabled={blocked || !row.up} onClick={() => swapRow(row.up!)}><ArrowUp /></button>
            <button title="下移列表项" aria-label="下移列表项" disabled={blocked || !row.down} onClick={() => swapRow(row.down!)}><ArrowDown /></button>
          </>}
          {hit?.path.at(-1)?.name === 'img' && (hit.imageIndex !== undefined || liveImageField(base.source, hit)) && <button disabled={blocked || hit.rendition === null}
            title="保留其他尺寸版本、布局和替代文字" onClick={() => void replaceImage()}>
            {hit.rendition === null ? '当前图源不唯一' : hit.rendition ? '换当前图源' : '替换图片'}</button>}
          {hit?.rendition !== undefined && <button disabled={blocked}
            title="同时替换所有候选与回退图源" onClick={() => void replaceImage(true)}>换全部尺寸</button>}
          {style && <button disabled={blocked} onClick={() => select(style, '行内 CSS')}>{label?.name} 样式</button>}
          {rules.length > 0 && <select aria-label="CSS 规则" value="" disabled={blocked} onChange={event => {
            const rule = rules[Number(event.target.value)]!
            select({ ...rule.address, value: rule.declarations, replace(value) {
              return base.source.slice(0, rule.address.from) + value + base.source.slice(rule.address.to)
            } }, 'CSS · ' + rule.selector, true, rule)
          }}>
            <option value="" disabled>CSS 规则</option>
            {rules.map((rule, i) => <option key={i} value={i}>{[...rule.context, rule.selector].join(' ')}</option>)}
          </select>}
          {selection?.rule && targets.length > 0 && <select aria-label="CSS 属性" value="" disabled={blocked} onChange={event => {
            const target = targets[Number(event.target.value)]!
            try { select(cssField(base.source, selection.rule!, target), [target.property, target.part].filter(Boolean).join(' '), true, selection.rule) }
            catch (error) { setIssue(message(error)) }
          }}>
            <option value="" disabled>属性</option>
            {targets.map((t, i) => <option key={i} value={i}>{[t.property, t.part].filter(Boolean).join(' ')}</option>)}
          </select>}
          {formulas.length > 0 && <select aria-label="选择公式" value="" disabled={blocked}
            onChange={event => select(formulas[Number(event.target.value)]!, '公式 LaTeX')}>
            <option value="" disabled>公式</option>
            {formulas.map((f, i) => <option key={f.from} value={i}>{f.display ? '块级' : '行内'} · {f.value}</option>)}
          </select>}
        </div>
        {selection && <label className="glx-source-field">{selection.label}
          <textarea ref={input} value={selection.value} spellCheck={false} disabled={busy || programDirty} rows={3}
            onChange={event => { setIssue(''); setSelection({ ...selection, value: event.target.value }) }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && !event.shiftKey &&
                (selection.label === '选中文字' || event.ctrlKey || event.metaKey)) {
                event.preventDefault(); void flush()
              }
            }} />
        </label>}
        {html && !row && selection?.label === '选中文字' && dirty && !edit.error &&
          <button disabled={busy || stale} onClick={() => {
            const result = replacePageCopy({ html: base.source }, {}, selection.field.value, selection.value)
            const next = result.sources[0]?.value
            if (!next || next === edit.source) { setIssue('未找到其他可一同替换的文字。'); return }
            // The selected field must be among the replacements. Script
            // templates may look identical while belonging to a different key.
            const remaining = replacePageCopy({ html: edit.source }, {}, selection.field.value, selection.value)
            if (remaining.sources[0]?.value !== next) { setIssue('此处请单独修改。'); return }
            setDraft(next)
            setSelection(undefined)
            setHit(undefined)
            setIssue('')
            expand(true)
          }}>在整个网页原件中替换相同文案并预览源码</button>}
        {preview && <div className="glx-source-formula" dangerouslySetInnerHTML={{ __html: preview }} />}
        {formula && <button type="button" disabled={blocked || playing} onClick={() => setEditingFormula(true)}>公式排版与结构</button>}
        {formula && editingFormula && <GlxFormulaDialog source={base.source} from={formula.from} to={formula.to}
          disabled={blocked || playing} close={() => setEditingFormula(false)} onSource={async next => {
            if (!await commit(next)) throw new Error('公式未写入，请核对原件状态后重试。')
          }} />}
        <div className="glx-source-code" hidden={!codeOpen}>
          <div className="glx-source-heading"><Code2 />源码{dirty && ' · 待应用'}
            {selection && <button type="button" onClick={locateSelection}>定位选中项</button>}
            {focus && <button type="button" onClick={() => void reference().catch(e => setIssue(message(e)))}
              title="把当前选中的源码片段加入助手引用">引用选段</button>}
            {(undo.current.length > 0 || redo.current.length > 0) && <>
              <button type="button" aria-label="撤销本文件输入" title="撤销本文件输入" disabled={busy || !undo.current.length}
                onClick={() => history(true)}><Undo2 /></button>
              <button type="button" aria-label="重做本文件输入" title="重做本文件输入" disabled={busy || !redo.current.length}
                onClick={() => history(false)}><Redo2 /></button>
            </>}
            <button type="button" aria-label="查找本文件" title="查找本文件 Ctrl+F"
              onClick={() => { showFind(true); requestAnimationFrame(() => findInput.current?.select()) }}><Search /></button>
          </div>
          {searching && <div className="glx-source-find">
            <input aria-label="本文件查找" ref={findInput} value={query} onChange={e => find(e.currentTarget.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter') { e.preventDefault(); search(e.shiftKey ? -1 : 1) }
                if (e.key === 'Escape') { e.stopPropagation(); showFind(false); code.current?.focus() }
              }} />
            <button title="上一处" onClick={() => search(-1)}><ArrowUp /></button>
            <button title="下一处" onClick={() => search(1)}><ArrowDown /></button>
            <button title="关闭查找" onClick={() => showFind(false)}><X /></button>
          </div>}
          <div className="glx-source-text">
            <pre aria-hidden="true" ref={gutter} style={{ width: String(lineCount).length + 'ch' }} />
            <textarea aria-label={active ? '原件源码' : undefined} ref={code} spellCheck={false} wrap="off" value={edit.source}
              onKeyDown={e => {
                if (!(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return
                const key = e.key.toLowerCase()
                if (key === 'z' || key === 'y') {
                  e.stopPropagation(); e.preventDefault(); history(key === 'z' && !e.shiftKey); return
                }
                if (key !== 'f') return
                e.stopPropagation(); e.preventDefault()
                const text = e.currentTarget.value.slice(e.currentTarget.selectionStart, e.currentTarget.selectionEnd)
                if (text && !text.includes('\n')) find(text)
                showFind(true)
                requestAnimationFrame(() => findInput.current?.select())
              }}
              onCompositionStart={() => { composingCode.current = edit.source }}
              onCompositionEnd={e => {
                const initial = composingCode.current
                if (initial !== undefined) editText(initial, preserveEndings(initial, e.currentTarget.value))
                composingCode.current = undefined
              }}
              onSelect={event => selectCode(event.currentTarget)}
              onScroll={syncGutter} readOnly={busy || programDirty || !!edit.error} onChange={event => {
                const next = preserveEndings(edit.source, event.target.value)
                if (composingCode.current === undefined)
                  editText(edit.source, next, (event.nativeEvent as InputEvent).inputType === 'insertText')
                setDraft(next)
                setSelection(undefined); setHit(undefined); highlight(undefined); setIssue('')
              }} />
          </div>
        </div>
      </div>
    </div>
  </section>
})
