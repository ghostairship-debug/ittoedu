import { DismissibleError } from '../../ui/DismissibleError'
import { WordComments } from './WordComments'
import { OfficeRibbon, RibbonButton, RibbonFileActions, RibbonGroup, RibbonRow } from './OfficeRibbon'
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, ChevronDown, ChevronUp, Copy, IndentDecrease, IndentIncrease, Italic, List, ListOrdered, Paintbrush, PanelLeft, Search, Strikethrough, Underline, X } from 'lucide-react'
import './wordRibbon.css'
import { forwardRef, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { TextSelection, type EditorState } from 'prosemirror-state'
import { toggleMark } from 'prosemirror-commands'
import { FitRow } from '../../ui/FitRow'
import { useWordPagePan } from './useWordPagePan'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import type { DocxParagraphStyle, DocxTextStyle } from '../../../shared/workbench/officeFiles'
import type { OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import type { OfficeField } from '../../../shared/workbench/officeFields'
import type { WorkspaceWordTarget } from '../../../shared/workbench/workspaceLinks'
import { wordSources } from '../../../shared/workbench/wordSources'
import { wordTargetKey } from '../../../shared/workbench/workspaceOfficeLinks'
import type { OfficeEditorHandle } from './officeEditorHandle'
import type { OfficeLeafEditorProps } from './officeLeafEditorProps'
import { createWordEditor, wordReplaceMeta } from './wordEditorKernel'
import { captureWordSaveFocus } from './wordSaveFocus'
import { canRestructureWordParagraph, wordEditorSchema, wordFormatting, wordFormattingParagraphs, wordParagraphs, wordSelectedParagraphs, type WordEdit } from './wordEditorModel'
import { QuickBarButton, QuickBarPopoverButton } from '../../editing/quickbar/SelectionQuickBar'
import { OfficeSelectionHost, OfficeSelectionTools, type OfficeSelection } from './OfficeSelectionTools'
import { OfficeFieldButton } from './OfficeFieldLinks'
import { WordParagraphControls, WordTextControls } from './WordFormattingControls'
import { wordFindMatches, wordSearchHighlights } from './wordFindReplace'
import { wordCharacters, wordStatistics } from './wordStatistics'
import './wordSearch.css'
import { wordTableContext } from './wordTableContext'
import { WordInsertControls, WordPageSetupControls, WordTableControls } from './WordStructureControls'
import type { DocxAdvancedEdit, DocxSectionStory } from '../../../shared/workbench/docxAdvancedEditing'
import { WordImageControls, WordImageSizeControls, type readWordImageFile } from './WordImageControls'
import { captureWordToolbarSelection } from './wordToolbarSelection'
import { applyWordCopiedFormat, copyWordFormat, type WordCopiedFormat } from './wordFormatClipboard'
import { WordPageFurnitureControls, WordPageStoryField, type WordStoryEdit } from './WordPageFurniture'
import { WordBreakControls, WordDocumentOutline } from './WordDocumentNavigation'
import { wordDocumentOutline } from './wordDocumentOutline'
import { clearWordImageSelection, selectWordImage } from './wordImagePlugin'
import { wordImageContext } from './wordImageContext'
import { refreshWordPagination } from './wordPaginationPlugin'
import type { WordPaginationLayout } from './wordPaginationModel'
import './officeLeafEditor.css'
import './wordEditorKernel.css'
import './wordPagination.css'

type WordPoint = { paragraph: number; offset: number }
type SelectionSummary = { index: number; from: number; to: number; text: string; style: DocxParagraphStyle; flags: DocxTextStyle;
  editScope: { format: 'docx'; start: WordPoint; end: WordPoint; wholeParagraphs?: number[] } | null }

const wordInlineFormats = [
  { flag: 'bold', label: '加粗', symbol: Bold, icon: <b>B</b> },
  { flag: 'italic', label: '斜体', symbol: Italic, icon: <i>I</i> },
  { flag: 'underline', label: '下划线', symbol: Underline, icon: <u>U</u> },
  { flag: 'strike', label: '删除线', symbol: Strikethrough, icon: <s>S</s> },
] as const

type DocxEditorProps = OfficeLeafEditorProps & {
  initialParagraph?: number
  revealField?: ({ id: string } | WorkspaceWordTarget) & { handled(): void }
}

function originalSelection(state: EditorState, doc: OfficeDocumentSnapshot['inspection'], { word }: WorkspaceWordTarget) {
  if (doc.format !== 'docx') return '未找到来源文档。'
  const key = wordTargetKey(word)
  const item = wordSources(doc).items.find(entry => wordTargetKey(entry.target) === key)
  const paragraph = item && wordParagraphs(state.doc).find(p => p.index === item.paragraph)
  if (!item || !paragraph || paragraph.node.attrs.index !== paragraph.index || paragraph.node.textContent !== item.value)
    return '当前稿中无法确定原段落，请核对文稿中的修改。'
  return TextSelection.create(state.doc, paragraph.from, paragraph.from + item.value.length)
}

function fieldSelection(state: EditorState, fields: OfficeField[] | undefined, id: string) {
  const matches = fields?.filter(field => field.id === id)
  if (!matches?.length) return '当前稿中找不到这处关联。'
  const [field] = matches
  if (matches.length !== 1 || field.duplicateId) return '关联标记重复，无法确定文字位置。'
  // Both the paragraph id and the UTF-16 range belong to this inspection only.
  const paragraph = wordParagraphs(state.doc).find(item => 'p' + item.index === field.paragraphId)
  if (!paragraph || paragraph.node.attrs.index !== paragraph.index || !field.value || field.start < 0 ||
    paragraph.node.textContent.slice(field.start, field.start + field.value.length) !== field.value) {
    return '当前稿中无法确定关联文字的位置。'
  }
  const from = paragraph.from + field.start
  return TextSelection.create(state.doc, from, from + field.value.length)
}

/** ProseMirror supplies input and selection; the existing Office file service owns every write/history entry. */
export const DocxFileEditor = forwardRef<OfficeEditorHandle, DocxEditorProps>(function DocxFileEditor({
  snapshot, name, active = true, onEdit, onUndo, onRedo, onDirtyChange, onFocusChange, retrySaveAs, autoSave, onAutoSaveChange, onSave, onSaveAs,
  initialParagraph, revealField,
}, ref) {
  const [toolsOpen, setToolsOpen] = useState(true)
  const [toolTab, setToolTab] = useState('开始')
  const [commentsOpen, setCommentsOpen] = useState(false)
  const host = useRef<HTMLDivElement>(null), kernel = useRef<ReturnType<typeof createWordEditor> | null>(null)
  const officeHost = useContext(OfficeSelectionHost)
  const viewport = useRef<HTMLDivElement>(null), editVersion = useRef(0)
  const pagePan = useWordPagePan()
  const pending = useRef<Array<{ edits: WordEdit[]; separateHistory: boolean }>>([]), baseline = useRef<OfficeDocumentSnapshot | null>(null)
  const storyDrafts = useRef(new Map<string, WordStoryEdit>())
  const source = useRef(snapshot)
  const incoming = useRef(snapshot); incoming.current = snapshot
  const displayedBinding = useRef(JSON.stringify(snapshot.binding))
  const revealed = useRef<string | null>(null)
  const composing = useRef(false), inFlight = useRef<Promise<boolean> | null>(null), domInputPending = useRef(false)
  const commandLock = useRef(false)
  const saveFocus = useRef<ReturnType<typeof captureWordSaveFocus> | null>(null)
  const [, update] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const [selection, setSelection] = useState<SelectionSummary | null>(null)
  const [engaged, setEngaged] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(() => {
    const { inspection } = snapshot
    return inspection.format === 'docx' && (!!inspection.outline?.length || (inspection.sections?.length ?? 0) > 1)
  })
  const [copiedFormat, setCopiedFormat] = useState<WordCopiedFormat | null>(null)
  const [pageSectionIndex, setPageSectionIndex] = useState(0), [storyVariant, setStoryVariant] = useState<DocxSectionStory['variant']>('default'), [storyVisibility, setStoryVisibility] = useState<boolean>()
  const [imageSelection, setImageSelection] = useState<OfficeSelection | null>(null), [zoom, setZoom] = useState<number | 'fit'>('fit'), [fitZoom, setFitZoom] = useState(100), [pageGuides, setPageGuides] = useState(true)
  const [pageLayout, setPageLayout] = useState<WordPaginationLayout>({ status: 'waiting', version: '', pages: [], spaces: [] })
  const [visiblePage, setVisiblePage] = useState(0), paper = useRef<HTMLElement>(null)
  const paginationPreferences = useRef({ enabled: pageGuides, active }); paginationPreferences.current = { enabled: pageGuides, active }
  const selectedImage = imageSelection?.focus.image ?? null
  const [findOpen, setFindOpen] = useState(false), [findText, setFindText] = useState(''), [replacement, setReplacement] = useState(''), [matchCase, setMatchCase] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const findInput = useRef<HTMLInputElement>(null)
  const dirty = pending.current.length > 0 || storyDrafts.current.size > 0 || domInputPending.current || composing.current
  const changedOutside = dirty && JSON.stringify(snapshot.binding) !== JSON.stringify((baseline.current ?? source.current).binding)
  const callbacks = useRef({ active, onDirtyChange, onFocusChange, stage: commit, save: onSave ?? commit, history, resizeImage, insertBreak, resizeTableColumns, readVersion })
  callbacks.current = { active, onDirtyChange, onFocusChange, stage: commit, save: onSave ?? commit, history, resizeImage, insertBreak, resizeTableColumns, readVersion }
  function readVersion() { return `${JSON.stringify(snapshot.binding)}:${JSON.stringify(source.current.binding)}:${editVersion.current}` }
  function imageVersionCurrent() {
    const shown = source.current.binding, latest = incoming.current.binding
    return sameWorkspacePath(shown.path, latest.path) && (shown.bindingVersion > latest.bindingVersion || shown.bindingVersion === latest.bindingVersion && shown.fileVersion === latest.fileVersion)
  }

  function selectionChanged(state: EditorState) {
    const paragraphs = wordSelectedParagraphs(state)
    const paragraph = paragraphs[0] ?? wordParagraphs(state.doc)[0], last = paragraphs.at(-1) ?? paragraph
    const { from, to } = state.selection
    // Image indices belong to the inspected version. A delayed parent render
    // may lag our own receipt, but a newer external version cannot reuse them.
    const image = imageVersionCurrent() ? wordImageContext(state) : null
    setImageSelection(image)
    const editScope = paragraph && last && state.selection.ranges.length === 1 && paragraphs.every(value => value.node.attrs.editable !== false)
      ? { format: 'docx' as const, start: { paragraph: paragraph.index, offset: from === to ? 0 : Math.max(0, from - paragraph.from) },
        end: { paragraph: last.index, offset: from === to ? paragraph.to - paragraph.from : Math.min(last.to, to) - last.from },
        wholeParagraphs: from === to ? [paragraph.index] : paragraphs.filter(value => from <= value.from && to >= value.to).map(value => value.index) }
      : null
    // A rectangular selection puts the head cell first. Read each selected
    // cell in document order, excluding cells between rows of the rectangle.
    const text = state.selection.ranges.length === 1 ? state.doc.textBetween(from, to, '\n')
      : [...state.selection.ranges].sort((a, b) => a.$from.pos - b.$from.pos)
        .map(range => state.doc.textBetween(range.$from.pos, range.$to.pos, '\n')).join('\n')
    setSelection(paragraph ? { index: paragraph.index, from, to, text,
      style: paragraph.node.attrs.style, flags: wordFormatting(state), editScope } : null)
    if (callbacks.current.active) {
      if (image) callbacks.current.onFocusChange?.(image.focus)
      else if (paragraph) callbacks.current.onFocusChange?.(editScope && editScope.start.paragraph !== editScope.end.paragraph
        ? { paragraph: editScope.start.paragraph, lastParagraph: editScope.end.paragraph } : { paragraph: paragraph.index })
    }
  }
  useLayoutEffect(() => {
    if (!host.current || source.current.inspection.format !== 'docx') return
    kernel.current = createWordEditor(host.current, source.current.inspection, {
      changed(edits, separateHistory) {
        editVersion.current++
        baseline.current ??= source.current
        domInputPending.current = false; pending.current.push({ edits, separateHistory }); callbacks.current.onDirtyChange?.(true); setError(null); update(value => value + 1)
      },
      selection: selectionChanged,
      composition(value) {
        composing.current = value
        if (value) baseline.current ??= source.current
        callbacks.current.onDirtyChange?.(value || domInputPending.current || pending.current.length > 0 || storyDrafts.current.size > 0); update(revision => revision + 1)
      },
      input(value) {
        domInputPending.current = value
        if (value) baseline.current ??= source.current
        else if (!pending.current.length && !storyDrafts.current.size && !composing.current && !inFlight.current) baseline.current = null
        callbacks.current.onDirtyChange?.(value || composing.current || pending.current.length > 0 || storyDrafts.current.size > 0); update(revision => revision + 1)
      },
      error: setError,
      stage() { void callbacks.current.stage() },
      save() { void callbacks.current.save() },
      history(redo) { void callbacks.current.history(redo) },
      selectImage() { const view = kernel.current?.view; if (view && !imageVersionCurrent()) clearWordImageSelection(view) },
      resizeImage: (image, width, height) => callbacks.current.resizeImage(image, width, height),
      insertPageBreak: () => void callbacks.current.insertBreak('page'),
      resizeTableColumns: (table, widths, version) => callbacks.current.resizeTableColumns(table, widths, version),
      readVersion: () => callbacks.current.readVersion(),
      pagination: {
        read: () => ({ enabled: paginationPreferences.current.enabled && paginationPreferences.current.active, version: callbacks.current.readVersion(),
          inspection: source.current.inspection.format === 'docx' ? source.current.inspection : null,
          suspended: composing.current || domInputPending.current || !!inFlight.current || commandLock.current }),
        changed: setPageLayout,
      },
    })
    selectionChanged(kernel.current.view.state)
    if (initialParagraph !== undefined && !revealField) kernel.current.focusParagraph(initialParagraph)
    else if (active && !revealField && document.activeElement === document.body && !snapshot.draftDirty &&
      !snapshot.history.undoDepth && !snapshot.history.redoDepth) {
      const { paragraphs, tables } = source.current.inspection
      if (paragraphs.length === 1 && !tables.length && !paragraphs[0].text && !paragraphs[0].images?.length && paragraphs[0].editable) {
        kernel.current.focusParagraph(paragraphs[0].index)
        setEngaged(false)
      }
    }
    return () => { saveFocus.current?.(false); saveFocus.current = null; kernel.current?.destroy(); kernel.current = null }
  }, [])
  useLayoutEffect(() => {
    kernel.current?.view.setProps({ decorations: findOpen && findText
      ? state => wordSearchHighlights(state, findText, matchCase, wholeWord) : undefined })
  }, [findOpen, findText, matchCase, wholeWord])
  useEffect(() => { const current = kernel.current; current?.cancelTableResize(); if (current) clearWordImageSelection(current.view) }, [JSON.stringify(snapshot.binding)])
  useEffect(() => {
    if (pending.current.length || storyDrafts.current.size || domInputPending.current || composing.current || kernel.current?.view.composing || inFlight.current || commandLock.current || snapshot.inspection.format !== 'docx') return
    if (snapshot.binding.path === source.current.binding.path && snapshot.binding.bindingVersion < source.current.binding.bindingVersion) return
    baseline.current = null; source.current = snapshot
    const binding = JSON.stringify(snapshot.binding)
    if (binding !== displayedBinding.current) { kernel.current?.reset(snapshot.inspection); displayedBinding.current = binding }
  }, [snapshot, busy, dirty])
  useEffect(() => { const state = kernel.current?.view.state; if (active && state) selectionChanged(state) }, [active])
  useEffect(() => {
    if (!revealField) { revealed.current = null; return }
    const key = 'word' in revealField ? 'source:' + wordTargetKey(revealField.word) : 'field:' + revealField.id
    if (!active || busy || dirty || revealed.current === key) return
    // Let a just-activated editor finish resetting, including StrictMode's remount.
    let cancelled = false
    queueMicrotask(() => {
      const view = kernel.current?.view
      if (cancelled || !view || hasDraft() || commandLock.current || inFlight.current ||
        snapshot.inspection.format !== 'docx' || displayedBinding.current !== JSON.stringify(snapshot.binding)) return
      const target = 'word' in revealField ? originalSelection(view.state, snapshot.inspection, revealField)
        : fieldSelection(view.state, snapshot.inspection.workspaceFields, revealField.id)
      revealed.current = key
      if (typeof target === 'string') setError(target)
      else {
        setError(null)
        // ProseMirror only scrolls when the browser selection is already inside the view.
        view.focus()
        view.dispatch(view.state.tr.setSelection(target).scrollIntoView())
      }
      revealField.handled()
    })
    return () => { cancelled = true }
  }, [active, busy, dirty, revealField, snapshot])
  useLayoutEffect(() => { refreshWordPagination(kernel.current?.view) })

  function setSaving(value: boolean, lockInput = false) {
    // Body transactions are already projected in PM and can accept a suffix
    // while their prefix is written. History and OOXML-only toolbar commands
    // have no such projection, so keep their bounded input/focus lease.
    const wasLocked = commandLock.current
    commandLock.current = value && lockInput
    if (commandLock.current) {
      saveFocus.current?.(false); saveFocus.current = captureWordSaveFocus(kernel.current?.view, () => callbacks.current.active)
      kernel.current?.setEditable(false)
    }
    setBusy(value)
    if (!value) {
      if (wasLocked) kernel.current?.setEditable(true)
      const release = saveFocus.current; saveFocus.current = null; release?.(true)
    }
  }
  function hasDraft() {
    return pending.current.length > 0 || storyDrafts.current.size > 0 || domInputPending.current || composing.current || !!kernel.current?.view.composing
  }
  async function commit(extra: WordEdit[] = [], stillCurrent?: () => boolean, staleMessage = '文档已更新，本次列宽调整已取消；请重新拖动。'): Promise<boolean> {
    // Native DOM input is observed by PM in a microtask. Capture its original
    // binding synchronously above, then drain that observation before saving.
    await Promise.resolve()
    const previous = inFlight.current
    if (previous && !await previous) return false
    if (stillCurrent && !stillCurrent()) { setError(staleMessage); return false }
    // Another waiter may already have captured this suffix. Do not create a
    // second writer or an unbounded drain loop; a caller can retry stable flush.
    if (inFlight.current) return false
    if (composing.current || kernel.current?.view.composing) { setError('请先完成当前输入，再保存或切换。'); return false }
    const capturedStories = [...storyDrafts.current.entries()]
    const captured = pending.current.slice()
    if (!captured.length && !capturedStories.length && !extra.length) return !domInputPending.current
    if (commandLock.current) return false
    let saved = baseline.current ?? source.current
    setSaving(true, extra.length > 0); setError(null)
    const writing = Promise.resolve().then(async () => {
      try {
        // Paste and find/replace each own an undo step. Only ordinary typing
        // may share a step with a later toolbar command, including on retry.
        const trailing = [...capturedStories.map(([, edit]) => edit), ...extra]
        do {
          const boundary = captured.findIndex(change => change.separateHistory)
          const group = captured.splice(0, boundary < 0 ? captured.length : Math.max(1, boundary))
          const edits = group.flatMap(change => change.edits)
          if (boundary < 0) edits.push(...trailing.splice(0))
          saved = await onEdit(saved.binding, { format: 'docx', edits })
          pending.current.splice(0, group.length)
          source.current = baseline.current = saved
          displayedBinding.current = JSON.stringify(saved.binding)
        } while (captured.length || trailing.length)
        // Let a native DOM mutation already queued in this turn reach PM before
        // deciding that the acknowledged projection can safely replace the view.
        await Promise.resolve()
        for (const [key, edit] of capturedStories) if (storyDrafts.current.get(key) === edit) storyDrafts.current.delete(key)
        const remaining = hasDraft()
        baseline.current = remaining ? saved : null
        if (!remaining && saved.inspection.format === 'docx') kernel.current?.reset(saved.inspection)
        onDirtyChange?.(remaining); update(value => value + 1)
        return true
      } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); return false }
      finally { inFlight.current = null; setSaving(false) }
    })
    inFlight.current = writing
    return await writing && !hasDraft()
  }
  useImperativeHandle(ref, () => ({ flush: () => commit() }))
  async function history(redo: boolean) {
    if (commandLock.current || !await commit() || commandLock.current) return
    setSaving(true, true); setError(null)
    try { await (redo ? onRedo : onUndo)() }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setSaving(false) }
  }
  function format(style: DocxParagraphStyle) {
    const state = kernel.current?.view.state
    if (state) void commit(wordFormattingParagraphs(state).map(paragraph => ({ type: 'paragraphStyle', index: paragraph.index, style })))
  }
  function copyFormat() {
    const view = kernel.current?.view
    if (!view) return
    const copied = copyWordFormat(view.state)
    if (copied) { setCopiedFormat(copied); setError(null); view.focus() }
  }
  async function applyCopiedFormat() {
    if (!copiedFormat || !await commit()) return
    const view = kernel.current?.view
    if (!view) return
    try { if (await commit(applyWordCopiedFormat(view.state, copiedFormat))) view.focus() }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }
  const storyKey = (section: number, story: Pick<DocxSectionStory, 'kind' | 'variant'>) => `${section}:${story.kind}:${story.variant}`
  function changeStory(section: number, story: DocxSectionStory, value: Pick<WordStoryEdit, 'text' | 'pageNumber'>) {
    if (commandLock.current || !story.editable) return
    const key = storyKey(section, story), draft = { ...storyDrafts.current.get(key), ...value }
    const text = draft.text ?? story.text, pageNumber = draft.pageNumber ?? story.pageNumber
    baseline.current ??= source.current; editVersion.current++
    if (text === story.text && pageNumber === story.pageNumber) storyDrafts.current.delete(key)
    else storyDrafts.current.set(key, { type: 'sectionStory', section, kind: story.kind, variant: story.variant, ...(text !== story.text ? { text } : {}), ...(pageNumber !== story.pageNumber ? { pageNumber } : {}) })
    if (!hasDraft() && !inFlight.current) baseline.current = null
    onDirtyChange?.(hasDraft()); setError(null); update(value => value + 1)
  }
  function cancelStory(section: number, story: DocxSectionStory) {
    storyDrafts.current.delete(storyKey(section, story))
    if (!hasDraft() && !inFlight.current) baseline.current = null
    onDirtyChange?.(hasDraft()); update(value => value + 1)
  }
  function storyComposition(value: boolean) {
    composing.current = value
    if (value) baseline.current ??= source.current
    onDirtyChange?.(hasDraft()); update(revision => revision + 1)
  }
  function toggleFormat(flag: keyof DocxTextStyle) {
    const view = kernel.current?.view
    if (!view || !selection) return
    if (view.state.selection.empty) format({ [flag]: !selection.flags[flag] })
    else { toggleMark(wordEditorSchema.marks[flag])(view.state, view.dispatch, view); view.focus() }
  }
  function textFormat(style: DocxTextStyle) {
    const view = kernel.current?.view
    if (!view || !selection?.editScope) return
    if (view.state.selection.empty) { format(style); return }
    const transaction = view.state.tr
    for (const [key, value] of Object.entries(style)) {
      const mark = wordEditorSchema.marks[key]
      for (const range of view.state.selection.ranges) transaction.addMark(range.$from.pos, range.$to.pos, mark.create({ value }))
    }
    view.dispatch(transaction); view.focus()
  }
  function findNext(backwards = false) {
    const view = kernel.current?.view
    if (!view) return
    const matches = wordFindMatches(view.state, findText, matchCase, wholeWord)
    const match = backwards ? [...matches].reverse().find(item => item.to <= view.state.selection.from) ?? matches.at(-1)
      : matches.find(item => item.from >= view.state.selection.to && (view.state.selection.empty || item.to !== view.state.selection.to)) ?? matches[0]
    if (!match) return
    // Enter can arrive from the find field. ProseMirror only scrolls a focused selection.
    view.focus()
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, match.from, match.to)).scrollIntoView())
    alignPageAfterJump()
  }
  function replaceFound(all: boolean) {
    const view = kernel.current?.view
    if (!view || !findText || /[\r\n\t]/.test(replacement)) { setError('查找替换支持段内文字；分段内容请在正文中编辑。'); return }
    const matches = wordFindMatches(view.state, findText, matchCase, wholeWord)
    const selected = all ? matches : matches.filter(item => item.from === view.state.selection.from && item.to === view.state.selection.to)
    if (!selected.length) { findNext(); return }
    const transaction = view.state.tr
    for (const match of [...selected].reverse()) transaction.insertText(replacement, match.from, match.to)
    view.dispatch(transaction.setMeta(wordReplaceMeta, true)); view.focus(); void commit()
  }
  async function tableCommand(action: Extract<DocxAdvancedEdit, { type: 'tableStructure' }>['action']) {
    if (!await commit()) return
    const view = kernel.current?.view, inspection = source.current.inspection
    const context = view && inspection.format === 'docx' ? wordTableContext(inspection, view.state) : null
    if (!context) { setError('请在可编辑表格中选择单元格。'); return }
    const { table, row, column, rowCount, columnCount } = context
    await commit([{ type: 'tableStructure', table, row, column, rowCount, columnCount, action }])
  }
  async function cellStyle(style: Pick<Extract<DocxAdvancedEdit, { type: 'tableCellStyle' }>, 'fill' | 'border'>) {
    if (!await commit()) return
    const view = kernel.current?.view, inspection = source.current.inspection
    const context = view && inspection.format === 'docx' ? wordTableContext(inspection, view.state) : null
    if (!context) { setError('请在可编辑表格中选择单元格。'); return }
    const { table, row, column, rowCount, columnCount } = context
    await commit([{ type: 'tableCellStyle', table, row, column, rowCount, columnCount, ...style }])
  }
  async function insertTable(rows: number, columns: number) {
    if (!await commit()) return
    const state = kernel.current?.view.state, after = state ? wordSelectedParagraphs(state)[0]?.index ?? -1 : -1
    await commit([{ type: 'insertTable', after, rows, columns }])
  }
  async function hyperlink(url: string | null) {
    if (!await commit()) return
    const state = kernel.current?.view.state
    if (!state || state.selection.empty) { setError('请先选中要设置链接的文字。'); return }
    const paragraphs = wordSelectedParagraphs(state)
    if (paragraphs.length !== 1) { setError('请选择同一段落中的链接文字。'); return }
    const paragraph = paragraphs[0], from = Math.max(0, state.selection.from - paragraph.from), to = Math.min(paragraph.node.content.size, state.selection.to - paragraph.from)
    await commit([{ type: 'hyperlink', index: paragraph.index, from, to, url }])
  }
  async function insertImage(image: Awaited<ReturnType<typeof readWordImageFile>>) {
    if (!await commit()) return
    const state = kernel.current?.view.state, after = state ? wordSelectedParagraphs(state)[0]?.index ?? -1 : -1
    if (await commit([{ type: 'insertImage', after, ...image }])) {
      const inspection = source.current.inspection
      if (inspection.format === 'docx') { const inserted = inspection.paragraphs.find(paragraph => paragraph.index === after + 1)?.images?.[0]; if (inserted) selectImage(inserted.index) }
    }
  }
  async function resizeImage(image: number, width: number, height: number, alt?: string) {
    if (!await commit()) return false
    const applied = await commit([{ type: 'imageSize', image, width, height, ...(alt !== undefined ? { alt } : {}) }])
    if (applied) selectImage(image)
    return applied
  }
  async function moveImage(direction: 'up' | 'down') {
    const target = imageSelection, version = readVersion()
    if (!target || !imageVersionCurrent()) { setError('请重新选择当前版本中的图片。'); return }
    // A body flush may change paragraph positions. Never reuse a captured image
    // index across that update; the user can select its new inspected identity.
    if (!await commit()) return
    if (readVersion() !== version || !imageVersionCurrent()) { setError('文档已更新，请重新选择图片后移动。'); return }
    const image = target.focus.image
    if (image === undefined) return
    const applied = await commit([{ type: 'moveImage', image, direction }], () => readVersion() === version && imageVersionCurrent(), '文档已更新，图片移动已取消；请重新选择图片后重试。')
    if (applied) {
      const current = source.current.inspection
      const moved = current.format === 'docx' ? current.paragraphs.flatMap(paragraph => paragraph.images ?? []).find(value => value.index === image) : undefined
      // The writer refuses crossing another drawing. Confirm the inspected
      // identity before restoring the quick bar after the document reset.
      if (moved && moved.part === target.focus.part && moved.name === target.focus.imageName) selectImage(image)
    }
  }
  async function resizeTableColumns(table: number, widths: number[], version: string, fixed = false) {
    return commit([{ type: 'tableColumnWidths', table, widths, ...(fixed ? { fixed: true } : {}) }], () => readVersion() === version)
  }
  function fixTableColumns() {
    const inspection = source.current.inspection, state = kernel.current?.view.state
    if (inspection.format !== 'docx' || !state) return
    const context = wordTableContext(inspection, state)
    if (context?.columnSizing?.convertible) void resizeTableColumns(context.table, context.columnSizing.widths, readVersion(), true)
  }
  function selectImage(image: number) {
    const view = kernel.current?.view
    if (view) { if (imageVersionCurrent()) selectWordImage(view, image); else clearWordImageSelection(view) }
  }
  function captureToolbarSelection(event: { target: EventTarget | null }) {
    if (event.target instanceof Node && host.current?.contains(event.target)) return
    const view = kernel.current?.view
    if (view) captureWordToolbarSelection(view)
  }
  async function insert() {
    const after = selection?.index ?? -1
    if (await commit([{ type: 'insertParagraph', after, text: '' }])) kernel.current?.focusParagraph(after + 1)
  }
  async function insertBreak(kind: 'page' | 'nextPage' | 'continuous') {
    if (!await commit()) return
    const state = kernel.current?.view.state, paragraph = state && wordSelectedParagraphs(state)[0]
    if (!state?.selection.empty || !paragraph || paragraph.parent !== '' || !canRestructureWordParagraph(paragraph.node)) { setError('请把光标放入普通正文段落，再插入分页或分节。'); return }
    const offset = Math.max(0, Math.min(paragraph.node.content.size, state.selection.from - paragraph.from))
    if (await commit([{ type: 'insertBreak', index: paragraph.index, offset, kind }])) kernel.current?.focusParagraph(paragraph.index + 1)
  }
  function keydown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    if (findOpen && event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); setFindOpen(false); kernel.current?.view.focus(); return
    }
    if (findOpen && event.key === 'F3') {
      event.preventDefault(); event.stopPropagation(); findNext(event.shiftKey); return
    }
    if ((!event.ctrlKey && !event.metaKey) || event.altKey) return
    const key = event.key.toLowerCase()
    if (event.shiftKey && ['c', 'v'].includes(key) && event.target instanceof Node && host.current?.contains(event.target)) {
      event.preventDefault(); event.stopPropagation(); if (key === 'c') copyFormat(); else void applyCopiedFormat(); return
    }
    if (key === 's') { event.preventDefault(); event.stopPropagation(); void (onSave ?? commit)() }
    if (key === 'f' || key === 'h') {
      event.preventDefault(); event.stopPropagation()
      if (selection?.text && selection.text.length <= 4096 && !/[\r\n\t]/.test(selection.text)) setFindText(selection.text)
      setFindOpen(true); queueMicrotask(() => { findInput.current?.focus(); findInput.current?.select() })
    }
    if (key === 'z' || key === 'y') {
      event.stopPropagation()
      const target = event.target
      // Text and numeric fields own native undo for their uncommitted input.
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement && ['text', 'search', 'url', 'number'].includes(target.type)) return
      event.preventDefault(); void history(key === 'y' || event.shiftKey)
    }
  }
  function measureSelection() {
    const view = kernel.current?.view
    if (!view || !selection || !view.dom.isConnected) return null
    if (imageSelection) return host.current?.querySelector(`[data-word-image-index="${imageSelection.focus.image}"] img`)?.getBoundingClientRect() ?? null
    const { from, to } = view.state.selection
    const native = window.getSelection()
    if (from !== to && native?.rangeCount && !native.isCollapsed && host.current?.contains(native.anchorNode)) {
      return native.getRangeAt(0).getBoundingClientRect?.() ?? null
    }
    if (from === to) {
      const block = host.current?.querySelector(`[data-paragraph-index="${selection.index}"]`)
      if (block) return block.getBoundingClientRect()
    }
    if (typeof Range.prototype.getClientRects !== 'function') return null
    const start = view.coordsAtPos(from), end = view.coordsAtPos(to)
    const left = Math.min(start.left, end.left), top = Math.min(start.top, end.top)
    return { left, top, width: Math.max(1, Math.max(start.right, end.right) - left),
      height: Math.max(start.bottom, end.bottom) - top }
  }
  const hasUnsavedChanges = dirty || snapshot.draftDirty
  const inspection = source.current.inspection.format === 'docx' ? source.current.inspection : null
  const stats = kernel.current && wordStatistics(kernel.current.view.state.doc)
  const tableContext = inspection && kernel.current ? wordTableContext(inspection, kernel.current.view.state) : null
  const outline = kernel.current ? wordDocumentOutline(kernel.current.view.state.doc) : []
  const breakParagraph = kernel.current && wordSelectedParagraphs(kernel.current.view.state)[0]
  const canBreak = !busy && !!kernel.current?.view.state.selection.empty && !!breakParagraph && canRestructureWordParagraph(breakParagraph.node) && breakParagraph.parent === ''
  const headings = kernel.current ? wordParagraphs(kernel.current.view.state.doc).filter(paragraph => paragraph.node.attrs.style.heading && paragraph.node.attrs.style.heading !== 'Normal' || paragraph.node.attrs.style.pageBreakBefore).map(paragraph => ({ index: paragraph.index, text: paragraph.node.textContent })) : []
  const page = inspection?.sections?.find(section => section.index === pageSectionIndex) ?? inspection?.sections?.[0]
  // Empty headers and footers are available on demand without taking space from the page.
  const showStories = storyVisibility ?? (toolTab === '页眉页脚与分栏' || !!page?.stories?.some(story =>
    story.variant === storyVariant && (story.present || story.inherited || storyDrafts.current.has(storyKey(page.index, story)))))
  const paginated = pageLayout.status === 'paginated' && !!pageLayout.geometry
  const paginationPending = pageLayout.pending || pageLayout.version !== readVersion()
  const currentPage = Math.max(0, Math.min(visiblePage, pageLayout.pages.length - 1))
  const reportPage = officeHost?.project?.onWordPage
  useLayoutEffect(() => {
    if (!reportPage) return
    const doc = kernel.current?.view.state.doc
    if (!doc) return reportPage()
    const all = wordParagraphs(doc)
    if (!paginated) {
      // In continuous editing there are no page numbers. Quote only paragraphs
      // intersecting the visible paper and identify them explicitly as such.
      const root = viewport.current, paper = host.current
      if (!root || !paper) return reportPage()
      const nodes = Array.from(paper.querySelectorAll<HTMLElement>('[data-paragraph-index]'))
      let previous = '', frame = 0
      function readVisible() {
        const bounds = root!.getBoundingClientRect()
        const visible = new Set(nodes.flatMap(node => {
          const rect = node.getBoundingClientRect()
          return rect.height > 0 && rect.width > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom
            && rect.right > bounds.left && rect.left < bounds.right ? [Number(node.dataset.paragraphIndex)] : []
        }))
        const paragraphs = all.filter(p => visible.has(p.index))
        const first = paragraphs[0], last = paragraphs.at(-1)
        const key = paragraphs.map(p => p.index).join(',') || 'empty'
        if (previous === key) return
        previous = key
        if (!first || !last) return reportPage!()
        const contiguous = paragraphs.every((p, i) => p.index === first.index + i)
        reportPage!({ scope: 'paragraph', focus: { paragraph: first.index },
          label: '当前可见段落 · 第 ' + (contiguous ? first.index + 1 + (first === last ? '' : '–' + (last.index + 1))
            : paragraphs.map(p => p.index + 1).join('、')) + ' 段',
          readEditVersion: () => editVersion.current,
          editScope: contiguous && paragraphs.every(p => p.node.attrs.editable !== false) ? {
            format: 'docx', start: { paragraph: first.index, offset: 0 },
            end: { paragraph: last.index, offset: last.to - last.from }, wholeParagraphs: paragraphs.map(p => p.index),
          } : undefined })
      }
      const update = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(readVisible) }
      const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
      resize?.observe(root)
      readVisible()
      root.addEventListener('scroll', update, { passive: true })
      return () => { root.removeEventListener('scroll', update); resize?.disconnect(); cancelAnimationFrame(frame) }
    }
    const page = !paginationPending && pageLayout.pages[currentPage]
    if (!page) return reportPage()
    // A Word editing page can start and end in the middle of a paragraph.
    // Use the actual ProseMirror positions, never the printed page number.
    const paragraphs = wordParagraphs(doc).filter(p => p.to >= page.from && p.from < page.to)
    const first = paragraphs[0], last = paragraphs.at(-1)
    if (!first || !last) return reportPage()
    reportPage({
      scope: 'page', focus: { page: currentPage, paragraph: first.index },
      label: `第 ${currentPage + 1} 编辑页 · 第 ${first.index + 1}${last === first ? '' : '–' + (last.index + 1)} 段`,
      readEditVersion: () => editVersion.current,
      editScope: paragraphs.every(p => p.node.attrs.editable !== false) ? {
        format: 'docx', start: { paragraph: first.index, offset: Math.max(0, page.from - first.from) },
        end: { paragraph: last.index, offset: Math.min(page.to, last.to) - last.from },
        wholeParagraphs: paragraphs.filter(p => page.from <= p.from && page.to >= p.to).map(p => p.index),
      } : undefined,
    })
  }, [reportPage, currentPage, paginated, paginationPending, pageLayout, fitZoom, zoom, active])
  const pageSampleY = (scroll: HTMLElement) => scroll.getBoundingClientRect().top + Math.min(scroll.clientHeight / 3, 100)
  const pageBounds = (index: number) => paper.current?.querySelector(`[data-word-editing-page="${index + 1}"]`)?.getBoundingClientRect()
  function alignPageAfterJump() {
    const scroll = viewport.current, head = kernel.current?.view.state.selection.head
    if (!paginated || paginationPending || !scroll || head === undefined) return
    const page = pageLayout.pages.find(value => head >= value.from && head < value.to)
    const box = page && pageBounds(page.index)
    if (!box) return
    // ProseMirror revealed the match, but the page controls can still point
    // at its neighbour. Move only the near edge past the sampling line.
    const sample = pageSampleY(scroll)
    if (box.top > sample) scroll.scrollTop += box.top - sample
    else if (box.bottom <= sample) scroll.scrollTop -= sample - box.bottom + 1
  }
  function navigateHeading(index: number) {
    kernel.current?.focusParagraph(index)
    alignPageAfterJump()
  }
  function navigatePage(index: number) {
    if (!paginated || paginationPending || !viewport.current) return
    const target = pageBounds(index)
    if (!target) return
    viewport.current.scrollTop += target.top - viewport.current.getBoundingClientRect().top - 12
  }
  useLayoutEffect(() => {
    const scroll = viewport.current, element = paper.current
    if (!scroll || !element || !paginated) return
    const updatePage = () => {
      const top = pageSampleY(scroll)
      const pages = [...element.querySelectorAll<HTMLElement>('[data-word-editing-page]')]
      const index = pages.findIndex(page => page.getBoundingClientRect().bottom > top)
      setVisiblePage(index < 0 ? Math.max(0, pages.length - 1) : index)
    }
    updatePage(); scroll.addEventListener('scroll', updatePage, { passive: true })
    return () => scroll.removeEventListener('scroll', updatePage)
  }, [paginated, pageLayout, zoom, fitZoom, active])
  const images = inspection?.paragraphs.flatMap(paragraph => paragraph.images ?? []) ?? []
  const picture = images.find(image => image.index === selectedImage)
  const formatDisabled = busy || !selection?.editScope
  function canMoveImage(direction: 'up' | 'down') {
    if (busy || selectedImage === null || !inspection || !imageVersionCurrent()) return false
    const paragraph = inspection.paragraphs.find(value => value.images?.some(image => image.index === selectedImage))
    if (!paragraph || paragraph.text !== '' || paragraph.images?.length !== 1 || paragraph.images[0].offset !== 0) return false
    const position = inspection.body?.findIndex(block => block.type === 'paragraph' && block.index === paragraph.index) ?? -1
    if (position < 0) return false
    const adjacent = inspection.body?.[position + (direction === 'up' ? -1 : 1)]
    if (!adjacent || adjacent.type === 'container') return false
    return adjacent.type === 'table' || !inspection.paragraphs.find(value => value.index === adjacent.index)?.images?.length
  }
  useLayoutEffect(() => {
    const measure = () => {
      const element = viewport.current
      if (!element?.clientWidth) return
      const style = getComputedStyle(element)
      const width = element.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0) - 2
      // Wide landscape sheets can need less than 25% alongside the outline.
      setFitZoom(Math.max(1, Math.min(125, Math.floor(width / ((page?.width || 210) * 96 / 25.4) * 100))))
    }
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (viewport.current) observer?.observe(viewport.current)
    return () => observer?.disconnect()
  }, [page?.width, active])

  return <section className="office-leaf-editor office-word-editor" aria-label={`${name} Word 编辑器`} aria-busy={busy} hidden={!active}
    onKeyDownCapture={event => {
      // ProseMirror consumes Escape after search moves the selection back to the document.
      if (findOpen && event.key === 'Escape' && host.current?.contains(event.target as Node)) keydown(event)
    }} onKeyDown={keydown} onPointerDownCapture={captureToolbarSelection} onFocusCapture={captureToolbarSelection}>
    <OfficeRibbon label="文档功能区" expanded={toolsOpen} onToggle={() => setToolsOpen(value => !value)}
      activeTab={toolTab} onTabChange={setToolTab}
      header={<><OfficeFieldButton disabled={busy} table={tableContext ? {
        label: '表格 ' + (tableContext.table + 1),
        target: { format: 'docx', table: tableContext.table, row: tableContext.row, column: tableContext.column },
      } : undefined} target={selection?.editScope && selection.editScope.start.paragraph === selection.editScope.end.paragraph
        ? { paragraph: selection.index, start: selection.editScope.start.offset, text: selection.text } : undefined} />
        <button type="button" className="office-word-comments-toggle" aria-label="Word 批注" aria-expanded={commentsOpen}
          onClick={() => { setCommentsOpen(!commentsOpen); setEngaged(false) }}>批注{inspection?.comments?.length ? ' ' + inspection.comments.length : ''}</button>
        <RibbonFileActions name={name} retrySaveAs={retrySaveAs} busy={busy} dirty={!!hasUnsavedChanges} onSave={() => void (onSave ?? commit)()}
        onSaveAs={onSaveAs} autoSave={autoSave} onAutoSaveChange={onAutoSaveChange}
        undoDisabled={busy || (!dirty && !snapshot.history.undoDepth)} redoDisabled={busy || dirty || !snapshot.history.redoDepth}
        onUndo={() => void history(false)} onRedo={() => void history(true)} /></>}
      tabs={[
        { label: '开始', toolbarLabel: 'Word 正文格式', content: <>
          <RibbonGroup label="格式刷">
            <RibbonRow><RibbonButton label="复制格式" icon={Copy} title="复制文字和段落格式（Ctrl+Shift+C）" disabled={formatDisabled} onClick={copyFormat} /></RibbonRow>
            <RibbonRow><RibbonButton label="应用格式" icon={Paintbrush} title="应用复制的格式（Ctrl+Shift+V）" disabled={formatDisabled || !copiedFormat} onClick={() => void applyCopiedFormat()} /></RibbonRow>
          </RibbonGroup>
          <WordTextControls style={selection?.flags ?? {}} disabled={formatDisabled} onApply={textFormat}>
            {wordInlineFormats.map(({ flag, label, symbol }) => <RibbonButton key={flag} label={label} icon={symbol}
              disabled={formatDisabled} aria-pressed={!!selection?.flags[flag]} onClick={() => toggleFormat(flag)} />)}
          </WordTextControls>
          <RibbonGroup label="段落">
            <RibbonRow>
              {([['bullet', '项目符号', List], ['decimal', '编号列表', ListOrdered]] as const).map(([list, label, icon]) =>
                <RibbonButton key={list} label={label} icon={icon} disabled={formatDisabled} aria-pressed={selection?.style.list === list}
                  onClick={() => format({ list: selection?.style.list === list ? 'none' : list })} />)}
              <RibbonButton label="减少缩进" icon={IndentDecrease} disabled={formatDisabled || !selection?.style.indentLeft}
                onClick={() => format({ indentLeft: Math.max(0, (selection?.style.indentLeft ?? 0) - 18) })} />
              <RibbonButton label="增加缩进" icon={IndentIncrease} disabled={formatDisabled || (selection?.style.indentLeft ?? 0) >= 1440}
                onClick={() => format({ indentLeft: Math.min(1440, (selection?.style.indentLeft ?? 0) + 18) })} />
            </RibbonRow>
            <RibbonRow>
              {([['left', '左对齐', AlignLeft], ['center', '居中', AlignCenter], ['right', '右对齐', AlignRight], ['both', '两端对齐', AlignJustify]] as const)
                .map(([alignment, label, icon]) => <RibbonButton key={alignment} label={label} icon={icon}
                  disabled={formatDisabled} aria-pressed={(selection?.style.alignment ?? 'left') === alignment} onClick={() => format({ alignment })} />)}
            </RibbonRow>
          </RibbonGroup>
          <RibbonGroup label="样式">
            <RibbonRow>
              <select aria-label="段落样式" disabled={formatDisabled} value={selection?.style.heading ?? 'Normal'}
                onChange={event => format({ heading: event.target.value as DocxParagraphStyle['heading'] })}>
                <option value="Normal">正文</option><option value="Title">标题</option><option value="Heading1">标题 1</option><option value="Heading2">标题 2</option><option value="Heading3">标题 3</option>
              </select>
            </RibbonRow>
            <RibbonRow>
              {(['Normal', 'Heading1', 'Heading2'] as const).map((heading, i) => <button type="button" key={heading} disabled={formatDisabled}
                className="office-word-style" aria-pressed={(selection?.style.heading ?? 'Normal') === heading}
                onClick={() => format({ heading })}>{i ? `标题 ${i}` : '正文'}</button>)}
            </RibbonRow>
          </RibbonGroup>
          <RibbonGroup label="编辑">
            <RibbonButton icon={Search} label="查找替换" title="查找替换（Ctrl+F / Ctrl+H）" caption="查找替换" aria-expanded={findOpen}
              onClick={() => setFindOpen(value => !value)} />
          </RibbonGroup>
        </> },
        { label: '插入', toolbarLabel: 'Word 插入与导航', content: <>
          <WordInsertControls busy={busy} canLink={!!selection?.editScope && selection.from !== selection.to && selection.editScope.start.paragraph === selection.editScope.end.paragraph}
            onInsertTable={(rows, columns) => void insertTable(rows, columns)} onLink={url => void hyperlink(url)} />
          <WordImageControls images={images} selectedImage={selectedImage} busy={busy} onSelect={selectImage} onInsert={insertImage} onError={setError} />
        </> },
        { label: '布局', toolbarLabel: 'Word 页面设置', content: <>
          <WordPageSetupControls busy={busy} sections={inspection?.sections ?? []} onPageSetup={edit => void commit([edit])} />
          <WordBreakControls disabled={!canBreak} onInsert={kind => void insertBreak(kind)} />
        </> },
        { label: '段落', toolbarLabel: 'Word 段落与列表',
          content: <WordParagraphControls style={selection?.style ?? {}} disabled={formatDisabled} onApply={format} /> },
        ...(!page ? [] : [{ label: '页眉页脚与分栏', toolbarLabel: 'Word 页眉页脚与分栏', content:
          <WordPageFurnitureControls sections={inspection?.sections ?? []} sectionIndex={page.index} variant={storyVariant} visible={showStories} busy={busy}
            onSection={setPageSectionIndex} onVariant={setStoryVariant} onVisible={setStoryVisibility} onColumns={edit => void commit([edit])} /> }]),
        { label: '视图', toolbarLabel: 'Word 视图', content: <>
          <RibbonGroup label="导航">
            <RibbonButton icon={PanelLeft} label="切换大纲" caption="大纲" aria-pressed={outlineOpen} onClick={() => setOutlineOpen(value => !value)} />
            <select aria-label="标题导航" value="" onChange={event => { if (event.target.value) navigateHeading(Number(event.target.value)) }}>
              <option value="">跳转到标题或分页段落</option>
              {headings.map(item => <option key={item.index} value={item.index}>第 {item.index + 1} 段 · {item.text.slice(0, 40) || '空段落'}</option>)}
            </select>
          </RibbonGroup>
          {officeHost?.toolbarTrailing && <RibbonGroup label="版式与转换">{officeHost.toolbarTrailing}</RibbonGroup>}
        </> },
        ...(!tableContext ? [] : [{ label: '表格', toolbarLabel: 'Word 表格操作', content:
          <WordTableControls context={tableContext} busy={busy} onTable={action => void tableCommand(action)} onCellStyle={style => void cellStyle(style)} onFixColumns={fixTableColumns} /> }]),
        ...(!picture ? [] : [{ label: '图片格式', toolbarLabel: 'Word 图片格式', content:
          <WordImageSizeControls busy={busy} selected={picture} onResize={resizeImage} /> }]),
      ]} />
    {findOpen && <FitRow className="office-leaf-toolbar office-word-find" role="search" aria-label="Word 查找替换">
      <input ref={findInput} aria-label="查找文字" maxLength={4096} placeholder="查找文字" value={findText} onChange={event => setFindText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); findNext(event.shiftKey) } }} />
      <input aria-label="替换为" placeholder="替换为" value={replacement} onChange={event => setReplacement(event.target.value)} />
      <label><input type="checkbox" checked={matchCase} onChange={event => setMatchCase(event.target.checked)} />区分大小写</label>
      <label><input type="checkbox" checked={wholeWord} onChange={event => setWholeWord(event.target.checked)} />全字匹配</label>
      <span role="status">{kernel.current ? wordFindMatches(kernel.current.view.state, findText, matchCase, wholeWord).length : 0} 处匹配</span>
      <RibbonButton icon={ChevronUp} label="上一处" disabled={busy || !findText} onClick={() => findNext(true)} />
      <RibbonButton icon={ChevronDown} label="下一处" disabled={busy || !findText} onClick={() => findNext()} />
      <button type="button" disabled={busy || !findText} onClick={() => replaceFound(false)}>替换</button><button type="button" disabled={busy || !findText} onClick={() => replaceFound(true)}>全部替换</button>
      <RibbonButton icon={X} label="关闭查找替换" onClick={() => setFindOpen(false)} />
    </FitRow>}
    {changedOutside && <DismissibleError className="office-leaf-message" message="文件已被其他操作更新。当前输入已保留，保存时将检查原版本，避免覆盖新内容。" />}
    <DismissibleError className="office-leaf-message" message={error} onDismiss={() => setError(null)} />
    <div className="office-word-workspace">
    {outlineOpen && <WordDocumentOutline entries={outline} sections={inspection?.sections ?? []} paragraph={selection?.index} onNavigate={navigateHeading} onSection={(section, paragraph) => { setPageSectionIndex(section); navigateHeading(paragraph) }} onClose={() => setOutlineOpen(false)} />}
    <div ref={viewport} className="office-leaf-scroll" {...pagePan}>
      <p className="office-leaf-hint" title="拖动页边空白，或按住鼠标中键拖动画面">{paginated ? '按完整段落与表格分页编辑 · 原件排版与实际页码可查看版式预览' : '连续正文编辑 · 原件分栏、分页与页码设置保留'}</p>
      <div className="office-word-pagination-canvas" style={{ zoom: (zoom === 'fit' ? fitZoom : zoom) / 100, width: `${page?.width || 210}mm` }}>
      {showStories && page?.stories?.filter(story => story.kind === 'header' && story.variant === storyVariant).map(story => <WordPageStoryField key={`${page.index}:${story.kind}:${story.variant}`} section={page.index} story={story} draft={storyDrafts.current.get(storyKey(page.index, story))} busy={busy}
        onChange={value => changeStory(page.index, story, value)} onCommit={() => void commit()} onCancel={() => cancelStory(page.index, story)} onFocus={() => setEngaged(false)} onComposition={storyComposition} />)}
      <article ref={paper} className={`office-word-paper${paginated ? ' office-word-paper--paged' : ''}`} aria-label="Word 正文" data-word-pagination={paginated ? 'paginated' : pageLayout.status}
        style={{ ...(page ? { width: '100%', minHeight: paginated ? pageLayout.pages.length * pageLayout.geometry!.height + Math.max(0, pageLayout.pages.length - 1) * pageLayout.geometry!.gap : `${page.height}mm`, maxWidth: 'none', paddingTop: `${page.margins.top}mm`, paddingBottom: `${page.margins.bottom}mm`, paddingLeft: `${page.margins.left}mm`, paddingRight: `${page.margins.right}mm` } : {}) }}>
      {paginated && <div className="office-word-page-shells" aria-hidden="true">{pageLayout.pages.map(value => <div key={value.index} className="office-word-page-shell" data-word-editing-page={value.index + 1} style={{ top: value.top, height: pageLayout.geometry!.height }}><span>第 {value.index + 1} 页 · 编辑视图</span></div>)}</div>}
      <div ref={host} className="office-word-pagination-host" onFocusCapture={() => setEngaged(true)}
        onPointerDownCapture={() => setEngaged(true)} onKeyDownCapture={() => setEngaged(true)}
        onBlurCapture={() => { const view = kernel.current?.view; if (view) captureWordToolbarSelection(view) }} />
      {!selection && <button type="button" disabled={busy} onClick={() => void insert()}>添加第一段</button>}
      </article>
      {showStories && page?.stories?.filter(story => story.kind === 'footer' && story.variant === storyVariant).map(story => <WordPageStoryField key={`${page.index}:${story.kind}:${story.variant}`} section={page.index} story={story} draft={storyDrafts.current.get(storyKey(page.index, story))} busy={busy}
        onChange={value => changeStory(page.index, story, value)} onCommit={() => void commit()} onCancel={() => cancelStory(page.index, story)} onFocus={() => setEngaged(false)} onComposition={storyComposition} />)}
    </div></div>
    {commentsOpen && <WordComments comments={inspection?.comments ?? []} disabled={busy || changedOutside}
      navigate={navigateHeading} close={() => setCommentsOpen(false)} submit={commit}
      anchor={selection?.editScope && selection.editScope.start.paragraph === selection.editScope.end.paragraph
        ? { index: selection.index, ...(selection.text && { from: selection.editScope.start.offset, to: selection.editScope.end.offset }) }
        : undefined} />}
    </div>
    <nav className="office-word-page-navigation" aria-label="Word 编辑页导航" aria-busy={!!paginationPending}>
      <FitRow className="office-leaf-toolbar office-word-page-tools">
      <button type="button" className="office-word-outline-toggle" aria-label="文档大纲" title="文档大纲"
        aria-expanded={outlineOpen} onClick={() => setOutlineOpen(value => !value)}><PanelLeft size={16} aria-hidden="true" />大纲</button>
      <select aria-label="页面缩放" value={zoom} onChange={event => setZoom(event.target.value === 'fit' ? 'fit' : Number(event.target.value))}><option value="fit">适合宽度</option>{[50, 75, 100, 125, 150, 200].map(value => <option key={value} value={value}>{value}%</option>)}</select>
      <label className="office-word-page-guide-toggle"><input type="checkbox" checked={pageGuides} disabled={busy || composing.current} onChange={event => setPageGuides(event.target.checked)} />分页编辑</label>
      <RibbonButton icon={ChevronUp} label="上一编辑页" disabled={!paginated || paginationPending || currentPage === 0} onClick={() => navigatePage(currentPage - 1)} />
      <span aria-live="polite" data-word-page-count={paginated ? pageLayout.pages.length : 0}>{paginated ? `${paginationPending ? '分页更新中 · ' : ''}第 ${currentPage + 1} / ${pageLayout.pages.length} 编辑页` : pageLayout.reason ?? '正在计算编辑分页。'}</span>
      <RibbonButton icon={ChevronDown} label="下一编辑页" disabled={!paginated || paginationPending || currentPage >= pageLayout.pages.length - 1} onClick={() => navigatePage(currentPage + 1)} />
      {paginated && <label>转到<input aria-label="转到编辑页" type="number" min={1} max={pageLayout.pages.length} value={currentPage + 1} disabled={!!paginationPending}
        onChange={event => { const index = Number(event.target.value) - 1; if (Number.isInteger(index) && index >= 0 && index < pageLayout.pages.length) navigatePage(index) }} />页</label>}
      {stats && <small className="office-word-count" aria-live="off" aria-label="正文字符统计" title="按正文 Unicode 字符统计，不含空白和页眉页脚">
        {selection?.text && `已选 ${wordCharacters(selection.text)} / `}{stats.characters} 字符 · {stats.paragraphs} 段
      </small>}
      </FitRow>
    </nav>
    <OfficeSelectionTools active={active && engaged} viewport={() => viewport.current} measure={measureSelection}
      suspended={busy || composing.current} selectionKey={imageSelection ? `image:${imageSelection.focus.image}:${imageSelection.focus.part ?? ''}` : selection ? `${selection.from}:${selection.to}` : ''}
      placementKey={`${zoom}:${fitZoom}:${displayedBinding.current}`}
      selection={imageSelection ? { ...imageSelection, readEditVersion: () => editVersion.current } : selection ? { scope: 'paragraph', focus: { paragraph: selection.index }, text: selection.text, editScope: selection.editScope ?? undefined,
        label: `第 ${selection.index + 1}${selection.editScope && selection.editScope.end.paragraph !== selection.index ? `–${selection.editScope.end.paragraph + 1}` : ''} 段${selection.text ? ' · 所选文字' : ''}`,
        readEditVersion: () => editVersion.current } : null}>
      {imageSelection ? <>
        <QuickBarButton label="上移图片" text="上移" disabled={!canMoveImage('up')} onClick={() => void moveImage('up')} />
        <QuickBarButton label="下移图片" text="下移" disabled={!canMoveImage('down')} onClick={() => void moveImage('down')} />
        <QuickBarButton label="图片尺寸" text="图片尺寸" onClick={() => {
          setToolTab('图片格式')
          setToolsOpen(true)
          queueMicrotask(() => host.current?.closest('section')?.querySelector<HTMLInputElement>('input[aria-label="图片宽（毫米）"]')?.focus())
        }} />
      </> : <>{wordInlineFormats.map(({ flag, label, icon }) => <QuickBarButton key={flag} label={label} icon={icon}
        pressed={!!selection?.flags[flag]} onClick={() => toggleFormat(flag)} />)}
      <QuickBarPopoverButton label="段落格式与操作" text="段落">{close => <div className="office-selection-options">
        <select aria-label="段落样式" disabled={busy || !selection} value={selection?.style.heading ?? 'Normal'} onChange={event => { format({ heading: event.target.value as DocxParagraphStyle['heading'] }); close() }}>
          <option value="Normal">正文</option><option value="Title">标题</option><option value="Heading1">标题 1</option><option value="Heading2">标题 2</option><option value="Heading3">标题 3</option>
        </select>
        <select aria-label="段落对齐" disabled={busy || !selection} value={selection?.style.alignment ?? 'left'} onChange={event => { format({ alignment: event.target.value as DocxParagraphStyle['alignment'] }); close() }}>
          <option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option><option value="both">两端对齐</option>
        </select>
        <button type="button" disabled={busy} onClick={() => { void insert(); close() }}>新增段落</button>
        <button type="button" disabled={busy || !selection} onClick={() => { if (selection) void commit([{ type: 'deleteParagraph', index: selection.index }]); close() }}>删除段落</button>
      </div>}</QuickBarPopoverButton></>}
    </OfficeSelectionTools>
  </section>
})
