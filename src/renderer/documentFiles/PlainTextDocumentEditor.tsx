import { DismissibleError } from '../ui/DismissibleError'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { DocumentContextSelection } from '../../shared/document/ports'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { capturePlainTextSelection, workbenchSelection } from '../workbench/SelectionContextController'
import { TextAiButton } from '../workbench/elementCards/ElementTextCards'
import { prepareDocumentTextEdit } from '../document/documentSelectionCommands'
import { SelectionQuickBar } from '../editing/quickbar/SelectionQuickBar'
import { textBarAnchor, visibleBounds, type QuickBarAnchor } from '../editing/quickbar/placeQuickBar'
import { cancelEditPreview, useEditPreviews } from '../workbench/EditPreviewProjection'
import { sourcePreviewEffect, sourcePreviewExtensions } from '../document/editPreviewWidgets'
import { Compartment, EditorState, type ChangeSet, type Text as EditorText } from '@codemirror/state'
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { applyEditorChanges, editorText, sourceOffset, editorOffset } from './plainTextSourceMapping'
import { loadSourceLanguage } from './sourceLanguage'
import { sourceNavigation } from './sourceNavigation'

export type PlainTextSourceRange = { revision: number; from: number; to: number; backward?: boolean }

export interface PlainTextDocumentEditorHandle {
  flush(): { ready: boolean; source: string }
  clearSelection(): void
  revealRange(target: PlainTextSourceRange): boolean
}
export interface PlainTextDocumentEditorProps {
  filename?: string
  documentId?: string
  documentEpoch?: string
  snapshot?: DocumentSnapshot
  active?: boolean
  focusOnMount?: boolean
  placeholder?: string
  source: string
  revision: number
  onDraft(source: string): void
  onUndo(): void
  onRedo(): void
  onSelectionRange?(range: PlainTextSourceRange | null): void
}

function rangeRect(editor: EditorView | null, source: string, range: { from: number; to: number }) {
  if (!editor) return null
  try {
    const a = editor.coordsAtPos(editorOffset(source, range.from)), b = editor.coordsAtPos(editorOffset(source, range.to))
    if (!a || !b) return null
    const left = Math.min(a.left, b.left), top = Math.min(a.top, b.top)
    return new DOMRect(left, top, Math.max(1, Math.max(a.right, b.right) - left), Math.max(a.bottom, b.bottom) - top)
  } catch { return null }
}

/** Exact source editing with optional language coloring; source text is always authoritative. */
export const PlainTextDocumentEditor = forwardRef<PlainTextDocumentEditorHandle, PlainTextDocumentEditorProps>(function PlainTextDocumentEditor(props, ref) {
  const latest = useRef(props); latest.current = props
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const [selection, setSelection] = useState<DocumentContextSelection | null>(null)
  const [issue, setIssue] = useState('')
  const previews = useEditPreviews(props.documentId, props.revision)
  const draft = useRef(props.source)
  const syncing = useRef(false)
  const composing = useRef<false | 'active' | 'ending'>(false)
  const language = useRef(new Compartment())
  const filename = props.filename ?? (props.snapshot?.binding.kind === 'file' ? props.snapshot.binding.path : props.snapshot?.binding.suggestedName) ?? ''
  useImperativeHandle(ref, () => ({ flush: () => ({ ready: !composing.current, source: draft.current }), revealRange: target => {
    const current = view.current
    if (!current || composing.current || target.revision !== latest.current.revision || draft.current !== latest.current.source
      || target.from < 0 || target.to < target.from || target.to > draft.current.length) return false
    // Explicit source jumps need surrounding context. Scrolling just to the
    // lower edge can leave the selected value under the floating composer.
    const from = editorOffset(draft.current, target.from), to = editorOffset(draft.current, target.to)
    const selection = target.backward ? { anchor: to, head: from } : { anchor: from, head: to }
    current.dispatch({ selection, effects: EditorView.scrollIntoView(from, { y: 'center' }) })
    current.focus()
    return true
  }, clearSelection: () => {
    const editor = view.current; if (editor) editor.dispatch({ selection: { anchor: editor.state.selection.main.head } })
  } }), [])
  useEffect(() => {
    const parent = host.current
    if (!parent) return
    const publishSelection = (editor: EditorView) => {
      const current = editor.state.selection.main, source = draft.current
      const from = sourceOffset(source, current.from), to = current.empty ? from : sourceOffset(source, current.to)
      latest.current.onSelectionRange?.({ revision: latest.current.revision, from, to, ...(current.head < current.anchor && { backward: true }) })
      const target: DocumentContextSelection | null = from === to ? null : { mode: 'source', revision: String(latest.current.revision), source, selection: null, ranges: [{ from, to, before: source.slice(from, to) }], label: '所选文字' }
      setSelection(target)
      const id = latest.current.documentId
      if (id && latest.current.active !== false) workbenchSelection.observeSnapshot(id, latest.current.revision, latest.current.snapshot,
        snapshot => target ? capturePlainTextSelection(snapshot, target) : null, () => latest.current.active !== false && view.current === editor)
    }
    let composition: { before: EditorText; changes: ChangeSet } | undefined
    const editor = new EditorView({ parent, state: EditorState.create({ doc: draft.current, extensions: [
      EditorView.lineWrapping, sourceNavigation,
      props.placeholder ? placeholder(props.placeholder) : [],
      language.current.of([]),
      syntaxHighlighting(defaultHighlightStyle),
      sourcePreviewExtensions(() => setIssue('正在生成的范围暂时只读，请先停止这一处生成。')),
      EditorView.contentAttributes.of({ 'aria-label': '纯文本编辑' }),
      keymap.of([
        { key: 'Mod-z', run: () => { latest.current.onUndo(); return true } },
        { key: 'Mod-y', run: () => { latest.current.onRedo(); return true } },
        { key: 'Mod-Shift-z', run: () => { latest.current.onRedo(); return true } },
      ]),
      EditorView.domEventHandlers({
        beforeinput: (event, editor) => {
          // Chromium can dispatch historyUndo to its last editing host even
          // when a toolbar control or another document now owns the keyboard.
          if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return false
          event.preventDefault()
          if (editor.hasFocus && latest.current.active !== false && !composing.current) {
            if (event.inputType === 'historyUndo') latest.current.onUndo()
            else latest.current.onRedo()
          }
          return true
        },
        compositionstart: () => { composing.current = 'active' },
        compositionend: (_event, current) => {
          // Include the final replacement CodeMirror can deliver just after compositionend.
          composing.current = 'ending'
          queueMicrotask(() => {
            if (view.current !== current || composing.current !== 'ending') return
            const pending = composition
            composition = undefined
            composing.current = false
            // A cancelled replacement can restore the visible text but cover mixed raw line endings.
            if (pending && !pending.before.eq(current.state.doc)) {
              draft.current = applyEditorChanges(draft.current, pending.changes)
              latest.current.onDraft(draft.current)
            }
            publishSelection(current)
          })
        },
      }),
      EditorView.updateListener.of(update => {
        if (composing.current) {
          if (update.docChanged) {
            if (composition) composition.changes = composition.changes.compose(update.changes)
            else composition = { before: update.startState.doc, changes: update.changes }
          }
          return
        }
        if (update.docChanged && !syncing.current) {
          draft.current = applyEditorChanges(draft.current, update.changes)
          latest.current.onDraft(draft.current)
        }
        if (update.selectionSet || update.docChanged) publishSelection(update.view)
      }),
    ] }) })
    view.current = editor
    if (props.focusOnMount && props.active !== false) editor.focus()
    return () => { editor.destroy(); if (view.current === editor) view.current = null; composing.current = false }
  }, [])
  useEffect(() => {
    const editor = view.current
    if (!editor) return
    let live = true
    editor.dispatch({ effects: language.current.reconfigure([]) })
    void loadSourceLanguage(filename).then(extension => {
      if (live && view.current === editor) editor.dispatch({ effects: language.current.reconfigure(extension) })
    }).catch(() => { /* Coloring is optional; source editing and saving remain available. */ })
    return () => { live = false }
  }, [filename])
  useEffect(() => {
    if (composing.current) return
    const text = props.source
    if (text === draft.current) return
    draft.current = text
    const editor = view.current
    if (!editor) return
    syncing.current = true
    const previous = editor.state.doc.toString(), visible = editorText(text)
    let from = 0, before = previous.length, after = visible.length
    while (from < before && from < after && previous[from] === visible[from]) from++
    while (before > from && after > from && previous[before - 1] === visible[after - 1]) { before--; after-- }
    // A line-ending-only reload keeps the visible selection but changes its raw offsets.
    editor.dispatch({ changes: { from, to: before, insert: visible.slice(from, after) },
      selection: previous === visible ? editor.state.selection : undefined, effects: sourcePreviewEffect.of(null) })
    syncing.current = false
  }, [props.source, props.revision])
  useEffect(() => {
    const editor = view.current
    if (!editor) return
    editor.dispatch({ effects: sourcePreviewEffect.of(previews.flatMap(preview => preview.target.kind === 'markdown-range' && (!latest.current.documentEpoch || preview.epoch === latest.current.documentEpoch) && (preview.status === 'finished' ? preview.revision > latest.current.revision : preview.revision === latest.current.revision) ? [{ editId: preview.editId, sequence: preview.sequence,
      from: editorOffset(draft.current, preview.target.from), to: editorOffset(draft.current, preview.target.to), value: preview.value, cancel: () => { void cancelEditPreview(preview).catch(error => setIssue(String(error))) } }] : [])) })
  }, [previews, props.revision, props.source])
  useEffect(() => {
    if (!props.documentId || props.active === false) return
    return workbenchSelection.registerTargetView(props.documentId, {
      matches: (epoch, revision) => latest.current.documentEpoch === epoch && latest.current.revision === revision && latest.current.snapshot?.model.source === draft.current,
      root: () => view.current?.dom ?? null,
      rect: target => target.kind === 'markdown-range' ? rangeRect(view.current, draft.current, target) : null,
      select: target => { if (target.kind !== 'markdown-range' || !view.current) return false; view.current.dispatch({ selection: { anchor: editorOffset(draft.current, target.from), head: editorOffset(draft.current, target.to) }, scrollIntoView: true }); view.current.focus(); return true },
    })
  }, [props.documentId, props.active])
  const selected = selection?.ranges?.[0]
  const [placement, setPlacement] = useState<{ anchor: QuickBarAnchor; bounds: ReturnType<typeof visibleBounds> } | null>(null)
  useEffect(() => {
    const editor = view.current
    if (!selected || !editor || props.active === false) { setPlacement(null); return }
    const update = () => {
      const anchor = rangeRect(editor, draft.current, selected), bounds = visibleBounds(editor.scrollDOM)
      setPlacement(anchor && anchor.top < bounds.bottom && anchor.bottom > bounds.top
        ? { anchor: textBarAnchor(anchor, editor.contentDOM, '.cm-line'), bounds } : null)
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(editor.scrollDOM)
    editor.scrollDOM.addEventListener('scroll', update)
    return () => { observer?.disconnect(); editor.scrollDOM.removeEventListener('scroll', update) }
  }, [selected, props.active])
  return <><div ref={host} className="plain-text-document-editor" />
    {props.active !== false && props.documentId && selection && placement && <SelectionQuickBar {...placement} label="文本选区操作" selectionKey={JSON.stringify(selected)}>
      <TextAiButton documentId={props.documentId} selectionIdentity={JSON.stringify(selected)} start={() => prepareDocumentTextEdit(props.documentId!, selection, capturePlainTextSelection)} />
    </SelectionQuickBar>}
    <DismissibleError message={issue} onDismiss={() => setIssue('')} />
  </>
})
