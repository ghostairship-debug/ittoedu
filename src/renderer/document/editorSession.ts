import { projectDocumentRanges, type DocumentRangeProjection, type TextRangeProjection } from '../../shared/document/textInteraction'
import type { MarkdownSourceMap } from '../../shared/document/markdownSourceMap'
import { Plugin, EditorState, NodeSelection, TextSelection, type Transaction, type Selection } from 'prosemirror-state'
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view'
import { baseKeymap, chainCommands, exitCode, newlineInCode, splitBlock } from 'prosemirror-commands'
import { keymap } from 'prosemirror-keymap'
import { parseDocumentMarkdown, type MarkdownDocument } from '../../shared/document/markdown'
import type { DocumentPoint, DocumentSelection } from '../../shared/document/ports'
import { toEditorDocument, fromEditorDocument, renewEditorIdentities, editorPositionToPoint, readEditorMath } from './documentAdapter'
import { documentEditorSchema as schema } from './editorSchema'
import { CellSelection, tableEditing } from 'prosemirror-tables'
import { pasteDocumentTable } from './documentTablePaste'
import { Fragment, Slice } from 'prosemirror-model'
import { dropPoint } from 'prosemirror-transform'
import { parseFlowHtml } from '../../shared/document/html'
import { walkDocument, type DocumentBlock, type DocumentContent } from '../../shared/document/content'
import { prepareDocumentClipboard, type DocumentClipboardResourcePort } from './documentClipboard'
import { documentResourceReferences } from '../../shared/document/resources'
import { resolveFlowParagraphPresentation } from '../../shared/flowBodyPresentation'
import { resolveSectionPresentation } from '../../shared/componentPresentation'
import { flowFormulaBlockElement, flowInlineFormulaHtml } from '../../shared/document/render'
import { previewCaretTransaction } from './editPreviewWidgets'
import { createDocumentInputRuleResult, matchDocumentInputRule, type DocumentFormulaDraftRequest } from './documentInputRules'
import { MermaidCodeBlockView } from './mermaidCodeBlockView'
import { documentComponentKey } from './documentClipboardContext'
import { editorTextChangeBlockIds } from './documentTransactionChanges'
import { DocumentInsertionTargetError } from '../../shared/document/blockInsertion'
import { flowSelectionSlice, flowSelectionTransaction, isFlowCompositionPreparation, preserveFlowTextTransaction, withFlowSelection } from './documentFlowEditing'
import { editorShortcut, type TextFormatShortcut } from '../../shared/editorShortcuts'
import { observeFlowBilateralLayout, createFlowBilateralGap } from '../../shared/flowBilateralLayout'

/** Sent from a document object (picture, chart, component) that was right-clicked, after selecting it (M21). */
export const DOCUMENT_OBJECT_CONTEXT_MENU_EVENT = 'document-object-context-menu'
export interface DocumentObjectContextMenuDetail { x: number; y: number; blockId: string }

/** A component can own a nested editor or native input inside an otherwise atomic document object. */
function isObjectControlEvent(event: Event, host: HTMLElement): boolean {
  const target = event.target instanceof Element ? event.target
    : event.target instanceof globalThis.Node ? event.target.parentElement : null
  const control = target?.closest('input,button,select,textarea,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],[data-component-professional-editor]')
  // closest() may reach the outer document editor: that is not a control owned by this object.
  return Boolean(control && host.contains(control))
}

export interface DocumentOperation {
  /** Present only for PM text/mark steps that preserve the existing document structure. */
  changedBlockIds?: readonly string[]
  rangeProjection?: DocumentRangeProjection[]
  dataRangeProjection?: TextRangeProjection[]
  operationId: string; historyGroup: string; source: 'layout' | 'source'
  preparedResources?: unknown
  /** All still-local resource batches; the canonical caller assembles them with the body. */
  preparedResourceBatches?: readonly unknown[]
}
export type DocumentContentScope = 'document' | 'inline-text' | 'formula'
export type DocumentCommitResult = boolean | void | Promise<boolean | void>
export interface DocumentInsertionSelection { read(currentContent?: DocumentContent): DocumentSelection | null; drain?(): Promise<boolean>; release(): void }
/** Editable content stays local until its caller acknowledges the formal transaction. */
export function createDocumentDraftSession(initial: MarkdownDocument) {
  let document = initial, failed = false, sequence = 0
  const pending = new Set<Promise<boolean | void>>()
  const prepared = new Set<{ value: unknown; discard(): Promise<void> }>()
  return {
    get document() { return document },
    get retained() { return pending.size > 0 || failed || prepared.size > 0 },
    get rejected() { return failed },
    prepare(batch: { value: unknown; discard(): Promise<void> }) { prepared.add(batch) },
    receive(next: MarkdownDocument) {
      if (pending.size || failed || prepared.size) return false
      document = next
      return true
    },
    publish(next: MarkdownDocument, operation: DocumentOperation, commit: LayoutEditorOptions['change']): DocumentCommitResult {
      document = next
      const current = ++sequence
      const resources = [...prepared]
      if (resources.length) operation = { ...operation, preparedResources: resources.length === 1 ? resources[0].value : undefined,
        preparedResourceBatches: resources.map(batch => batch.value) }
      const acceptedResources = (accepted: boolean | void) => { if (accepted !== false) resources.forEach(batch => prepared.delete(batch)) }
      try {
        const result = commit(next, operation)
        if (result instanceof Promise) {
          failed = false
          const ack = result.then(accepted => { acceptedResources(accepted); if (current === sequence) failed = accepted === false; return accepted }, error => {
            if (current === sequence) failed = true
            throw error
          })
          pending.add(ack)
          void ack.then(() => pending.delete(ack), () => pending.delete(ack))
          return ack
        }
        acceptedResources(result)
        failed = result === false
        return result
      } catch (error) { failed = true; throw error }
    },
    async drain() {
      while (pending.size) await Promise.allSettled([...pending])
      return !failed
    },
    async discard(next: MarkdownDocument) {
      if (pending.size) return false
      for (const batch of prepared) { await batch.discard(); prepared.delete(batch) }
      sequence++; failed = false; document = next
      return true
    },
  }
}
export type DocumentDraftSession = ReturnType<typeof createDocumentDraftSession>
export interface LayoutEditorOptions {
  document: MarkdownDocument; revision: string; sourceMap?: MarkdownSourceMap
  change(document: MarkdownDocument, operation: DocumentOperation): DocumentCommitResult
  /** Shared by layout/source views of one editor; it owns no formal history. */
  draftSession?: DocumentDraftSession
  contentScope?: DocumentContentScope
  hiddenBlockIds?:readonly string[]
  stateChanged?(state: EditorState): void
  /** The shell's existing formatting command; PM keeps the actual input/selection owner. */
  formatShortcut?(format: TextFormatShortcut): boolean
  requestMathDraft?(draft: DocumentFormulaDraftRequest): void
  selection?(selection: DocumentSelection | null, passiveDomSelection?: boolean): void
  undo(): void; redo(): void
  diagnostic(message: string): void
  readOnly?: boolean
  presentation?: 'flow'
  /** Current PM input relation; selection remains enabled while input is inactive. */
  inputChanged?(active: boolean): void
  blockMoveDisabledReason?(blockId: string): string | null
  /** View-only space after document blocks; it is absent from the ProseMirror document and history. */
  runtimeSpacers?: readonly { readonly blockId: string; readonly height: number }[]
  renderInline?(instanceId: string, container: HTMLElement): (() => void) | void
  renderObject?(block: DocumentBlock, container: HTMLElement): (() => void) | void
  /** Style only. ProseMirror exclusively owns every child of contentDOM. */
  renderGroup?(instanceId: string, wrapper: HTMLElement, contentDOM: HTMLElement): void
  objectRevision?: unknown
  objectRevisionFor?(block:DocumentBlock):unknown
  objectChangedIds?(previousRevision: unknown): ReadonlySet<string>
  beforeProjectionMutation?():void
  afterProjectionMutation?():void
  clipboardContext?: unknown
  clipboardResourcePort?(context: unknown): DocumentClipboardResourcePort<unknown>
  projectionPlugins?: Plugin[]
  projectionClipboard?(view: EditorView, event: ClipboardEvent, cut: boolean): boolean
}
export function createLayoutEditor(element: HTMLElement, initial: LayoutEditorOptions) {
  let options = initial
  const draftSession = initial.draftSession ?? createDocumentDraftSession(initial.document)
  let composing = false
  let inputActive = initial.presentation !== 'flow' || Boolean(initial.contentScope && initial.contentScope !== 'document')
  const usesObjectSelection = () => options.presentation === 'flow' && (!options.contentScope || options.contentScope === 'document')
  const canInput = () => !options.readOnly && (!usesObjectSelection() || inputActive)
  function setInputActive(active: boolean) {
    if (!usesObjectSelection() || inputActive === active) return
    inputActive = active
    view.setProps({ editable: canInput })
    options.inputChanged?.(active)
  }
  function blockPosition(id: string): number | null {
    let position: number | null = null
    view.state.doc.descendants((node, at) => { if (position !== null) return false; if (node.attrs.id === id && NodeSelection.isSelectable(node)) { position = at; return false }; return true })
    return position
  }
  function selectBlock(id: string): boolean {
    const position = blockPosition(id)
    if (position === null) return false
    setInputActive(false)
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position)))
    if (!view.editable) view.dom.focus({ preventScroll: true })
    view.focus()
    return true
  }
  function enterSelectedInput(): boolean {
    const selected = view.state.selection
    if (!(selected instanceof NodeSelection)) return false
    let position: number | null = selected.node.isTextblock ? selected.from + 1 : null
    if (position === null) selected.node.descendants((node, at) => { if (position === null && node.isTextblock) position = selected.from + 1 + at + 1; return position === null })
    if (position === null) return false
    setInputActive(true)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)))
    view.focus()
    return true
  }
  let startingComposition = false
  let observingDomChange = false
  let group = crypto.randomUUID()
  let lastInput = 0
  let deferred: LayoutEditorOptions | null = null
  const editorId = crypto.randomUUID()
  let pendingCut: string | null = null
  let plainPastePending = false
  const preparations = new Set<Promise<void>>()
  let plainPasteTimer: ReturnType<typeof setTimeout> | null = null
  let publishTimer: ReturnType<typeof setTimeout> | null = null
  const clearPublishTimer=()=>{if(publishTimer!==null)clearTimeout(publishTimer);publishTimer=null}
  const clearPlainPaste = () => { plainPastePending = false; if (plainPasteTimer) clearTimeout(plainPasteTimer); plainPasteTimer = null }
  const clipboardType = 'application/x-cw-document-slice'
  const boundary = () => { if(publishTimer!==null&&!composing)publish();group = crypto.randomUUID(); lastInput = 0 }
  const tablePlugin=tableEditing()
  const bookmarks=new Set<{bookmark:import('prosemirror-state').SelectionBookmark; insertion?: boolean; valid?: boolean}>()
  const objectRefreshers = new Map<string, Set<() => void>>()
  const registerObjectRefresher = (id: string, refresh: () => void) => {
    let values = objectRefreshers.get(id)
    if (!values) { values = new Set(); objectRefreshers.set(id, values) }
    values.add(refresh)
    return () => { values!.delete(refresh); if (!values!.size) objectRefreshers.delete(id) }
  }
  let pendingTextBlocks: Set<string> | undefined = new Set()
  let publishedDocument: import('prosemirror-model').Node | null = null
  // A whole projection replacement can cover an untouched paragraph. Retain its
  // exact slot/caret rather than treating that coarse PM step as a user deletion.
  const preservedTextPosition = (before: import('prosemirror-model').Node, after: import('prosemirror-model').Node, position: number): number | null => {
    const resolved = before.resolve(position), point = editorPositionToPoint(before, position)
    if (!point || !resolved.parent.isTextblock) return null
    let kept: number | null = null
    after.descendants((node, at) => {
      if (kept !== null || !node.isTextblock || !node.content.eq(resolved.parent.content)) return
      const candidate = editorPositionToPoint(after, at + 1)
      if (candidate?.blockId === point.blockId && JSON.stringify(candidate.slot) === JSON.stringify(point.slot)) kept = at + 1 + resolved.parentOffset
    })
    return kept
  }
  const preservedSelection = (before: import('prosemirror-model').Node, after: import('prosemirror-model').Node, selection: Selection): Selection | null => {
    if (selection instanceof TextSelection) {
      const anchor = preservedTextPosition(before, after, selection.anchor), head = preservedTextPosition(before, after, selection.head)
      return anchor !== null && head !== null ? TextSelection.create(after, anchor, head) : null
    }
    if (selection instanceof NodeSelection && selection.node.attrs.id) {
      let at: number | null = null
      after.descendants((node, position) => { if (at === null && node.attrs.id === selection.node.attrs.id && node.type === selection.node.type) at = position })
      return at !== null ? NodeSelection.create(after, at) : null
    }
    if (selection instanceof CellSelection) {
      let depth = selection.$anchorCell.depth
      while (depth > 0 && !selection.$anchorCell.node(depth).attrs.id) depth--
      const tableId = selection.$anchorCell.node(depth).attrs.id
      const anchorKey = selection.$anchorCell.nodeAfter?.firstChild?.attrs.key, headKey = selection.$headCell.nodeAfter?.firstChild?.attrs.key
      let anchor: number | null = null, head: number | null = null
      after.descendants((node, at) => {
        if (node.attrs.id !== tableId) return
        node.descendants((cell, offset) => {
          if (!cell.type.spec.tableRole) return
          if (cell.firstChild?.attrs.key === anchorKey) anchor = at + 1 + offset
          if (cell.firstChild?.attrs.key === headKey) head = at + 1 + offset
        })
        return false
      })
      return anchor !== null && head !== null ? CellSelection.create(after, anchor, head) : null
    }
    return null
  }
  const mapBookmarks=(transactions:readonly Transaction[])=>{for(const target of bookmarks)for(const transaction of transactions){
    if (target.insertion && target.valid) {
      const selection = target.bookmark.resolve(transaction.before)
      const anchor = transaction.mapping.mapResult(selection.anchor), head = transaction.mapping.mapResult(selection.head)
      if (anchor.deletedAcross || head.deletedAcross || selection instanceof NodeSelection && anchor.deleted) {
        const preserved = preservedSelection(transaction.before, transaction.doc, selection)
        if (preserved) { target.bookmark = preserved.getBookmark(); continue }
        target.valid = false
      }
    }
    target.bookmark=target.bookmark.map(transaction.mapping)
  }}
  const clearCells=(state:EditorState,dispatch?: (transaction:Transaction)=>void)=>{
    if(!(state.selection instanceof CellSelection))return false
    const tr=state.tr
    state.selection.forEachCell((cell,pos)=>{tr.delete(tr.mapping.map(pos+2),tr.mapping.map(pos+cell.nodeSize-2))})
    dispatch?.(tr);return true
  }
  const hiddenBoundary=(state:EditorState,direction:-1|1)=>{
    if(!state.selection.empty)return false
    const point=state.selection.$from
    if(!point.parent.isTextblock || (direction<0 ? point.parentOffset!==0:point.parentOffset!==point.parent.content.size))return false
    const at=direction<0 ? point.before():point.after(),neighbor=direction<0 ? state.doc.resolve(at).nodeBefore:state.doc.resolve(at).nodeAfter
    return Boolean(neighbor?.attrs.id && options.hiddenBlockIds?.includes(neighbor.attrs.id))
  }
  // Browser document-edge navigation can escape a nested contenteditable into
  // its containing Flow editor. The active editor owns its selection boundary.
  const documentEdge = (state: EditorState, dispatch: ((transaction: Transaction) => void) | undefined, end: boolean, extend = false) => {
    const edge = end ? TextSelection.atEnd(state.doc) : TextSelection.atStart(state.doc)
    dispatch?.(state.tr.setSelection(extend ? TextSelection.between(state.selection.$anchor, edge.$head) : edge).scrollIntoView())
    return true
  }
  let bilateralDecorations = DecorationSet.empty
  let bilateralLayout: ReturnType<typeof observeFlowBilateralLayout> | undefined
  const view = new EditorView(element, {
    state: EditorState.create({ doc: toEditorDocument(initial.document.content), plugins: [...(initial.projectionPlugins ?? []), new Plugin({
      props: { handleKeyDown(current, event) {
        const shortcut = editorShortcut(event)
        if (shortcut !== 'bold' && shortcut !== 'italic' && shortcut !== 'underline') return false
        if (!canInput() || composing || current.composing || !options.formatShortcut) return false
        const owner = event.target instanceof Element ? event.target.closest('input,textarea,select,[contenteditable]') : null
        if (owner !== current.dom) return false
        return options.formatShortcut(shortcut)
      } },
    }), new Plugin({ view(view) { options.stateChanged?.(view.state); return { update(view) { options.stateChanged?.(view.state) } } } }), keymap({
      'Mod-z': () => { boundary(); void navigateHistory('undo'); return true },
      'Mod-Shift-z': () => { boundary(); void navigateHistory('redo'); return true },
      'Mod-y': () => { boundary(); void navigateHistory('redo'); return true },
      'Mod-Home': (state, dispatch) => documentEdge(state, dispatch, false),
      'Mod-End': (state, dispatch) => documentEdge(state, dispatch, true),
      'Mod-Shift-Home': (state, dispatch) => documentEdge(state, dispatch, false, true),
      'Mod-Shift-End': (state, dispatch) => documentEdge(state, dispatch, true, true),
      'Shift-Enter': (state,dispatch,currentView)=>options.contentScope==='formula' || withFlowSelection(chainCommands(exitCode,(state,dispatch)=>{dispatch?.(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView());return true}))(state,dispatch,currentView),
      Delete:(state,dispatch)=>clearCells(state,dispatch)||hiddenBoundary(state,1), Backspace:(state,dispatch)=>clearCells(state,dispatch)||hiddenBoundary(state,-1),
      Enter: (state, dispatch, currentView) => {
        if (options.contentScope === 'formula') return true
        if(newlineInCode(state,dispatch,currentView))return true
        if (options.contentScope === 'inline-text') {
          boundary(); dispatch?.(flowSelectionTransaction(state).replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView()); return true
        }
        if (state.selection.$from.parent.type.name === 'slot') {
          if (state.selection.$from.parent.attrs.key.startsWith('item:')) {
            const tr = flowSelectionTransaction(state).deleteSelection()
            const sourceSlot=options.sourceMap?.blocks.flatMap(block=>block.slots).find(slot=>slot.key===state.selection.$from.parent.attrs.key)
            tr.split(tr.selection.from, 1, [{ type: schema.nodes.slot, attrs: { key: `item:${crypto.randomUUID()}`,depth:sourceSlot?.depth ?? state.selection.$from.parent.attrs.depth,ordered:sourceSlot?.ordered ?? state.selection.$from.parent.attrs.ordered } }])
            boundary(); dispatch?.(tr); return true
          }
          dispatch?.(flowSelectionTransaction(state).replaceSelectionWith(schema.nodes.hard_break.create()))
          return true
        }
        boundary(); return withFlowSelection(splitBlock)(state, dispatch, currentView)
      },
    }), keymap(baseKeymap), tablePlugin] }),
    attributes: () => ({ tabindex: '0', role: 'textbox', 'aria-label': '正文编辑', 'aria-multiline': 'true', ...(usesObjectSelection() ? { 'data-flow-input-active': String(inputActive) } : {}) }),
    editable: canInput,
    decorations: state => {
      const decorations: Decoration[] = [...bilateralDecorations.find()]
      const spacers = options.presentation === 'flow'
        ? new Map(options.runtimeSpacers?.map(spacer => [spacer.blockId, spacer.height]) ?? []) : new Map<string, number>()
      state.doc.descendants((node, pos) => {
        const id = node.attrs.id as string | undefined
        if (!id) return
        decorations.push(Decoration.node(pos, pos + node.nodeSize, { 'data-testid': `flow-block-${id}`, 'data-flow-block-id': id,
          'data-flow-layer-kind': 'document-block', ...(usesObjectSelection() ? { 'data-flow-object-movable': String(!options.blockMoveDisabledReason?.(id)) } : {}), ...(usesObjectSelection() && inputActive && editorPositionToPoint(state.doc, state.selection.head)?.blockId === id ? { 'data-flow-editing-target': 'true' } : {}), ...(options.presentation === 'flow' ? { 'data-flow-body-block': node.attrs.data?.type ?? node.type.name } : {}) }))
        const height = spacers.get(id)
        if (!height || !Number.isFinite(height) || height <= 0) return
        decorations.push(Decoration.widget(pos + node.nodeSize, () => {
          const spacer = document.createElement('div')
          spacer.dataset.flowRuntimeSpacer = id
          spacer.contentEditable = 'false'
          spacer.setAttribute('aria-hidden', 'true')
          spacer.style.cssText = `display:block;height:${height}px;pointer-events:none;user-select:none;`
          return spacer
        }, { key: `flow-runtime-spacer:${id}:${height}`, side: 1, ignoreSelection: true, stopEvent: () => true }))
      })
      return DecorationSet.create(state.doc, decorations)
    },
    nodeViews: {
      inline_component: node => {
        const dom = document.createElement('span'); dom.dataset.inlineInstance = node.attrs.data.instanceId; dom.contentEditable = 'false'
        dom.style.display = 'inline-block'; dom.style.verticalAlign = 'baseline'
        let release = options.renderInline?.(node.attrs.data.instanceId, dom)
        if (!options.renderInline) dom.textContent = node.attrs.data.accessibleText
        return { dom, ignoreMutation: () => true, stopEvent: event => isObjectControlEvent(event, dom), destroy: () => release?.() }
      },
      object: (node, view, getPos) => objectView(node, false, view, getPos),
      layout_group: node => {
        const dom = flowBlockElement(node, 'div'), contentDOM = document.createElement('div')
        dom.dataset.flowReadingGroup = node.attrs.id
        contentDOM.dataset.flowReadingGroupContent = node.attrs.id
        dom.append(contentDOM)
        const refresh = () => options.renderGroup?.(node.attrs.id, dom, contentDOM)
        refresh(); const releaseRefresh = registerObjectRefresher(node.attrs.id, refresh)
        return { dom, contentDOM,
          update: (next: import('prosemirror-model').Node) => next.type === node.type && next.attrs.id === node.attrs.id,
          ignoreMutation: (mutation: MutationRecord | { type: 'selection'; target: globalThis.Node }) => mutation.type === 'attributes' && (mutation.target === dom || mutation.target === contentDOM),
          destroy: releaseRefresh }
      },
      compound: (node, view, getPos) => objectView(node, true, view, getPos),
      code_block: (node, current) => new MermaidCodeBlockView(node, current),
      ...(initial.presentation !== 'flow' ? { slot: (node: import('prosemirror-model').Node) => {
        const key = node.attrs.key as string, dom = document.createElement(key.startsWith('item:') ? 'li' : 'div')
        dom.dataset.documentSlot = key
        const slot = options.sourceMap?.blocks.flatMap(block => block.slots).find(slot => slot.key === key)
        const depth=slot?.depth ?? node.attrs.depth,ordered=slot?.ordered ?? node.attrs.ordered
        if (depth) dom.style.marginLeft = `${depth * 1.5}em`
        if (ordered !== null && ordered !== undefined) dom.style.listStyleType = ordered ? 'decimal' : 'disc'
        return { dom, contentDOM: dom }
      } } : {}),
      ...(initial.presentation === 'flow' ? {
        paragraph: (node: import('prosemirror-model').Node) => textView(node, 'p'),
        formula: (node: import('prosemirror-model').Node) => flowFormulaView(node),
        math: (node: import('prosemirror-model').Node) => flowInlineMathView(node),
        heading: (node: import('prosemirror-model').Node) => textView(node, `h${node.attrs.data.level}`),
        section: (node: import('prosemirror-model').Node) => {
          const dom = flowBlockElement(node, 'details') as HTMLDetailsElement
          dom.open = resolveSectionPresentation(node.attrs.data, 'author').open
          return { dom, contentDOM: dom }
        },
        slot: (node: import('prosemirror-model').Node, current: EditorView, getPos: () => number | undefined) => {
          const pos = getPos(), parent = pos === undefined ? undefined : current.state.doc.resolve(pos).parent
          const type = parent?.attrs.data?.type, key = node.attrs.key as string
          const tag = key.startsWith('item:') ? 'li' : key === 'citation' ? 'cite' : key === 'caption' ? 'figcaption'
            : type === 'section' && key === 'title' ? 'summary' : type === 'callout' && key === 'title' ? 'strong' : type === 'quote' || type === 'callout' ? 'p' : 'div'
          const dom = document.createElement(tag); dom.dataset.documentSlot = key
          const contentDOM = richTextHost(); dom.append(contentDOM)
          return { dom, contentDOM }
        },
      } : {}),
    },
    handleDOMEvents: {
      mousedown: (current, event) => {
        if (!usesObjectSelection() || inputActive || options.readOnly || event.button !== 0) return false
        const target = event.target instanceof Element ? event.target : null
        const id = target?.closest<HTMLElement>('[data-flow-block-id]')?.dataset.flowBlockId
        if (!id) return false
        event.preventDefault(); selectBlock(id); return true
      },
      keydown: (currentView, event) => {
        if (usesObjectSelection() && !inputActive && !options.readOnly && !event.isComposing) {
          if (event.key === 'Enter' || event.key === 'F2') { event.preventDefault(); enterSelectedInput(); return true }
          if (event.key.length === 1 && !event.ctrlKey && !event.metaKey || event.key === 'Process' || event.keyCode === 229) { event.preventDefault(); return true }
        }
        const complete = event.key === 'Escape' || event.key === 'Enter' && (event.ctrlKey || event.metaKey)
        if (!options.contentScope || options.contentScope === 'document' || !complete
          || event.isComposing || currentView.composing || event.keyCode === 229) return false
        if (event.defaultPrevented) return true
        // Professional shells own completion. Preserve preview/keymap priority,
        // but skip PM's browser fallback that prevents unclaimed Esc/Mod-Enter.
        if (currentView.someProp('handleKeyDown', handle => handle(currentView, event))) event.preventDefault()
        return true
      },
      click: (current, event) => {
        const target = event.target instanceof Element ? event.target : event.target instanceof globalThis.Node ? event.target.parentElement : null
        const editable = target?.closest('[contenteditable]')
        // Rendered objects can hand this pointer to their field owner. Their click
        // must not republish a retained PM caret over that more precise selection.
        if (editable?.getAttribute('contenteditable') === 'false' && current.dom.contains(editable)) return false
        const selected = describeSelection(current.state)
        if (selected !== undefined) options.selection?.(selected)
        return false
      },
      compositionstart: () => {
        composing = true; startingComposition = true
        queueMicrotask(() => { startingComposition = false })
        return false
      },
      compositionend: () => { composing = false; queueMicrotask(() => { if (view.isDestroyed) return; publish(); if (deferred) { const next = deferred; deferred = null; update(next) } bilateralLayout?.invalidate() }); return false },
      blur: () => { boundary(); return false },
      keyup: (_view, event) => {
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) syncDomTextSelection()
        return false
      },
      copy: (_view, event) => clipboard(event, false),
      cut: (_view, event) => clipboard(event, true),
    },
    handleKeyDown: (_currentView, event) => {
      if (event.key === 'Enter') syncDomTextSelection()
      return false
    },
    handleTextInput: (currentView, from, to, text) => {
      if (options.readOnly) return false
      if (options.contentScope && options.contentScope !== 'document') return false
      const match = matchDocumentInputRule(currentView.state, from, to, text, composing || currentView.composing)
      if (!match) return false
      try {
        const result = createDocumentInputRuleResult(currentView.state, match, () => crypto.randomUUID())
        boundary()
        currentView.dispatch(result.transaction)
        if (result.kind === 'formula-draft') options.requestMathDraft?.(result.draft)
      } catch (error) { options.diagnostic(error instanceof Error ? error.message : String(error)) }
      return true
    },
    handleDrop: (current,event,slice,move)=>{
      if(options.readOnly)return false
      const point=current.posAtCoords({left:event.clientX,top:event.clientY})
      if(!point)return false
      if (move) {
        const transaction = flowSelectionTransaction(current.state)
        if (!transaction.docChanged) return false
        if (point.pos >= current.state.selection.from && point.pos <= current.state.selection.to) return true
        const moving = flowSelectionSlice(current.state, slice)
        const retainedIds = new Set<string>()
        transaction.doc.descendants(node => { if (node.attrs.id) retainedIds.add(node.attrs.id) })
        const fragment = renewEditorIdentities(schema.nodes.doc.create(null, moving.content), () => crypto.randomUUID(), false, retainedIds).content
        const mapped = transaction.mapping.map(point.pos), position = dropPoint(transaction.doc, mapped, new Slice(fragment, moving.openStart, moving.openEnd)) ?? mapped
        boundary(); current.dispatch(transaction.replaceRange(position, position, new Slice(fragment, moving.openStart, moving.openEnd)).scrollIntoView())
        return true
      }
      const position=dropPoint(current.state.doc,point.pos,slice) ?? point.pos
      const formal = formalDocumentSlice(slice)
      if(formal && options.clipboardResourcePort){const preparation=pastePrepared(clipboardPayload(slice),'copy',position);preparations.add(preparation);void preparation.finally(()=>preparations.delete(preparation));return true}
      const copied=renewEditorIdentities(schema.nodes.doc.create(null,slice.content),()=>crypto.randomUUID(),true)
      boundary();current.dispatch(current.state.tr.replaceRange(position,position,new Slice(copied.content,slice.openStart,slice.openEnd)).scrollIntoView())
      return true
    },
    handlePaste: (_view, event, parsedSlice) => {
      boundary()
      const { selection } = view.state
      const inParagraph = selection instanceof TextSelection && selection.$from.sameParent(selection.$to)
        && selection.$from.parent.type === schema.nodes.paragraph
      // The default clipboard parser collapses consecutive newlines and skips
      // empty paragraphs. Keep each line, joining the outer two to the caret.
      const pasteWithBlankLines = (text: string) => {
        if (!inParagraph || !/[\r\n]/.test(text)) return false
        const lines = text.split(/\r\n?|\n/)
        if (!lines.includes('')) return false
        const paragraphs = lines.map(line => schema.nodes.paragraph.create(null, line ? schema.text(line) : undefined))
        const slice = new Slice(Fragment.fromArray(paragraphs), 1, 1)
        view.dispatch(flowSelectionTransaction(view.state).replaceSelection(slice).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
        return true
      }
      const slotPaste = (slice: Slice) => {
        if (pasteDocumentTable(view, slice, options.diagnostic)) return true
        if (tablePlugin.props.handlePaste?.call(tablePlugin, view, event, slice)) return true
        if (view.state.selection.$from.parent.type !== schema.nodes.slot) return false
        // One slot can hold many lines. Separate actual text blocks (including
        // list items and empty paragraphs), never runs within the same line.
        const nodes: import('prosemirror-model').Node[] = []
        let started = false
        slice.content.descendants(node => {
          if (node.isTextblock) {
            if (started) nodes.push(schema.nodes.hard_break.create())
            started = true
          } else if (node.isInline) {
            nodes.push(node)
            return false
          }
        })
        if (!nodes.length) {
          options.diagnostic('此处只能粘贴文字或行内内容，原文已保留。')
          return true
        }
        view.dispatch(flowSelectionTransaction(view.state).replaceSelection(new Slice(Fragment.from(nodes), 0, 0)).scrollIntoView())
        return true
      }
      if (plainPastePending) {
        clearPlainPaste()
        const text = event.clipboardData?.getData('text/plain') ?? ''
        event.preventDefault()
        if (text && !pasteWithBlankLines(text)) view.pasteText(text, new Event('paste') as ClipboardEvent)
        return true
      }
      const data = event.clipboardData?.getData(clipboardType)
      if (!data) {
        const html=event.clipboardData?.getData('text/html')
        if(html && view.state.selection.$from.parent.type.name!=='code_block') {
          try {
            const parsed = parseFlowHtml(html, { assets: {}, preserveMissingTableHeader: selection.$from.parent.type === schema.nodes.slot || selection instanceof CellSelection })
            if(!parsed.blocks.length)return false
            const fragment = toEditorDocument({ blocks: parsed.blocks }).content
            const single = fragment.childCount === 1 ? fragment.firstChild : null
            // If surrounding text remains, its paragraph owns the alignment.
            // An empty or wholly replaced paragraph can take the source style.
            const inline = inParagraph && selection.to - selection.from < selection.$from.parent.content.size
              && single?.type === schema.nodes.paragraph && single.content.size > 0
            const slice = new Slice(inline ? single.content : fragment, 0, 0)
            event.preventDefault()
            if(!slotPaste(slice))view.dispatch(flowSelectionTransaction(view.state).replaceSelection(slice).scrollIntoView())
            parsed.diagnostics.forEach(value=>options.diagnostic(value.message))
            return true
          } catch(error){options.diagnostic(error instanceof Error ? error.message:String(error));return true}
        }
        if(slotPaste(parsedSlice)){event.preventDefault();return true}
        const text = event.clipboardData?.getData('text/plain') ?? ''
        // Explicit fences carry structure in rich document paste. Within a code block, or
        // for explicit plain paste above, keep the user's literal input.
        if (selection.$from.parent.type === schema.nodes.code_block) return false
        if (!/^ {0,3}(?:`{3,}|~{3,})[^\n]*\n/m.test(text)) return pasteWithBlankLines(text)
        const parsed = parseDocumentMarkdown(text, { createId: () => crypto.randomUUID(), target: 'file', recoverUnsupportedBlocks: true })
        if (parsed.status !== 'valid') { options.diagnostic(parsed.diagnostics.map(value => value.message).join('；')); return false }
        const fragment = toEditorDocument(parsed.document.content).content
        event.preventDefault()
        view.dispatch(flowSelectionTransaction(view.state).replaceSelection(new Slice(fragment, 0, 0)).scrollIntoView())
        return true
      }
      try {
        const payload = JSON.parse(data)
        const moved = payload.editorId === editorId && payload.cutToken && payload.cutToken === pendingCut
        if (moved) {
          const assets = new Map(options.document.resources.assets.map(asset => [asset.assetId, asset]))
          payload.resources.assets.forEach((asset: MarkdownDocument['resources']['assets'][number]) => assets.set(asset.assetId, asset))
          const components = new Map(options.document.resources.components.map(component => [documentComponentKey(component), component]))
          payload.resources.components.forEach((component: MarkdownDocument['resources']['components'][number]) => components.set(documentComponentKey(component), component))
          options = { ...options, document: { ...options.document, resources: { assets: [...assets.values()], components: [...components.values()] } } }
        }
        const slice = Slice.fromJSON(schema, payload.slice)
        const formalInstances = formalDocumentSlice(slice)
        const formalContext = payload.context?.kind === 'cw-course-v10-resources'
        const needsPreparation = payload.resources.assets.length || payload.resources.components.length || formalInstances
        const requiresPreparation = payload.editorId !== editorId || formalInstances && !moved || formalContext && Boolean(needsPreparation)
        if (needsPreparation && options.clipboardResourcePort && requiresPreparation) {
          const preparation = pastePrepared(payload, moved ? 'move' : 'copy')
          preparations.add(preparation)
          void preparation.then(() => preparations.delete(preparation), error => { preparations.delete(preparation); options.diagnostic(error instanceof Error ? error.message : String(error)) })
          return true
        }
        if (needsPreparation && requiresPreparation) throw new Error('此文档尚未连接跨文档素材接入口，请先导入引用素材再粘贴')
        if (payload.resources.assets.some((asset: { assetId: string }) => !options.document.resources.assets.some(current => current.assetId === asset.assetId)) || payload.resources.components.some((component: { packageId: string; version: string }) => !options.document.resources.components.some(current => current.packageId === component.packageId && current.version === component.version))) throw new Error('跨文档粘贴需要先接入对象引用的素材与组件资源')
        pendingCut = null
        const doc = schema.nodes.doc.create(null, slice.content)
        const retainedIds = new Set<string>()
        if (moved) view.state.doc.descendants(node => { if (node.attrs.id) retainedIds.add(node.attrs.id) })
        const copied = renewEditorIdentities(doc, () => crypto.randomUUID(), !moved, retainedIds)
        const pasted=new Slice(copied.content,slice.openStart,slice.openEnd)
        if(!slotPaste(pasted))view.dispatch(flowSelectionTransaction(view.state).replaceSelection(pasted).scrollIntoView())
      } catch (error) { options.diagnostic(error instanceof Error ? error.message : String(error)) }
      return true
    },
    dispatchTransaction(transaction: Transaction) {
      // PM's synchronous composition preparation is not author input. Its
      // startup flush may also deliver real DOM input without composition
      // metadata; observer transactions always take the normal path below.
      if (startingComposition && !observingDomChange && isFlowCompositionPreparation(view.state, transaction)) return
      transaction = preserveFlowTextTransaction(view.state, transaction)
      const applied = view.state.applyTransaction(transaction)
      const changed = applied.transactions.some(item => item.docChanged)
      const textBlocks = changed ? editorTextChangeBlockIds(applied.transactions) : []
      const state = changed && textBlocks === undefined ? identifyEditorState(applied.state) : applied.state
      if (changed) {
        if (textBlocks === undefined) pendingTextBlocks = undefined
        else if (pendingTextBlocks) textBlocks.forEach(id => pendingTextBlocks!.add(id))
      }
      for (const item of applied.transactions) bilateralDecorations = bilateralDecorations.map(item.mapping, item.doc)
      mapBookmarks(applied.transactions); applyState(state)
      if (changed) bilateralLayout?.invalidate()
      if (transaction.docChanged && !composing) {
         const prepared=transaction.getMeta('preparedResources')
         if(initial.presentation==='flow'&&textBlocks!==undefined&&!prepared&&view.hasFocus()){
           // Paint stays synchronous; coalesce only ordinary typing's mechanical author commits.
           if(publishTimer===null)publishTimer=setTimeout(()=>{publishTimer=null;if(!view.isDestroyed&&!composing)publish()},50)
         }else publish(prepared)
       }
      else if (transaction.selectionSet && !transaction.docChanged) boundary()
      // Decoration refreshes and preview-owned caret relocation must not become
      // manual AI context. Inspect appended transactions too: applyTransaction
      // can replace an ordinary caret with a synthetic NodeSelection.
      if ((!transaction.selectionSet && !transaction.docChanged) || applied.transactions.some(item => item.getMeta(previewCaretTransaction))) return
      const described = describeSelection(state)
      if (described !== undefined) {
        if (observingDomChange && !changed && !view.hasFocus()) options.selection?.(described, true)
        else options.selection?.(described)
      }
    },
  })
  const observer = (view as unknown as { domObserver: {
    forceFlush(): void; flush(): void; stop(): void; start(): void
    handleDOMChange(from: number, to: number, typeOver: boolean, added: globalThis.Node[]): void
  } }).domObserver
  const handleDOMChange = observer.handleDOMChange
  observer.handleDOMChange = (...args) => {
    const previous = observingDomChange
    observingDomChange = true
    try { return handleDOMChange.apply(observer, args) } finally { observingDomChange = previous }
  }
  if (initial.presentation === 'flow') bilateralLayout = observeFlowBilateralLayout(view.dom, {
    textRoots: () => [...view.dom.querySelectorAll<HTMLElement>('[data-flow-body-block="paragraph"],[data-flow-body-block="heading"]')],
    paused: () => composing || view.composing,
    beforeMeasure: () => { observer.forceFlush(); observer.flush() },
    apply: gaps => {
      if (!gaps.length && !bilateralDecorations.find().length) return true
      const plannedDoc = view.state.doc
      let applied = false
      paintProjection(() => {
        // paintProjection flushes pending native input. Resolve DOM positions only
        // after that boundary, and discard a plan whose text nodes/state changed.
        if (composing || view.composing || view.state.doc !== plannedDoc
          || gaps.some(gap => !view.dom.contains(gap.node))) return
        const located = gaps.map(gap => ({ gap, position: view.posAtDOM(gap.node, gap.offset) }))
        const counts = new Map<number, number>(), ordinals = new Map<number, number>()
        for (const { position } of located) counts.set(position, (counts.get(position) ?? 0) + 1)
        const widgets = located.map(({ gap, position }) => {
          const ordinal = ordinals.get(position) ?? 0; ordinals.set(position, ordinal + 1)
          return Decoration.widget(position, () => createFlowBilateralGap(view.dom.ownerDocument, gap.width),
            { key: `flow-bilateral:${position}:${ordinal}:${gap.width}`, side: ordinal - counts.get(position)!, ignoreSelection: true })
        })
        bilateralDecorations = DecorationSet.create(view.state.doc, widgets)
        view.setProps({ decorations: view.props.decorations }); applied = true
      })
      return applied
    },
    error: message => options.diagnostic(message),
  })
  function projectionMutation<T>(work:()=>T):T {
    options.beforeProjectionMutation?.()
    try{return work()}finally{options.afterProjectionMutation?.()}
  }
  /** Flow paints its own wrappers and table geometry; those DOM writes are not author input. */
  function paintProjection(paint: () => void): void {
    // Keep this PM implementation detail here. Flush real pending input before excluding
    // only the synchronous projection writes, including during an active composition.

    observer.forceFlush()
    observer.flush()
    if (view.isDestroyed) return
    observer.stop()
    try { paint() } finally { if (!view.isDestroyed) observer.start() }
  }
  function applyState(state:EditorState):void {
    if(state.doc.eq(view.state.doc)){view.updateState(state);return}
    projectionMutation(()=>view.updateState(state))
  }
  /** Splits may create missing/duplicate identities while IME is still local.
   * Repair attrs before any view consumer sees them, without replacing composing text. */
  function identifyEditorState(state: EditorState): EditorState {
    const repaired = renewEditorIdentities(state.doc, () => crypto.randomUUID())
    if (repaired.eq(state.doc)) return state
    const transaction = state.tr
    state.doc.descendants((node, position) => {
      if (node.isText) return
      const identified = repaired.nodeAt(position)!
      if (!node.sameMarkup(identified)) transaction.setNodeMarkup(position, undefined, identified.attrs, node.marks)
    })
    transaction.setStoredMarks(state.storedMarks)
    return state.apply(transaction)
  }
  /** The document selection of `state`; undefined for a cell selection whose cells cannot be identified. */
  function describeSelection(state: EditorState): DocumentSelection | null | undefined {
    if (state.selection instanceof CellSelection) {
      const a = state.selection.$anchorCell.nodeAfter?.firstChild?.attrs.key as string | undefined
      const h = state.selection.$headCell.nodeAfter?.firstChild?.attrs.key as string | undefined
      if (!a?.startsWith('cell:') || !h?.startsWith('cell:')) return null
      const [rowId, columnId] = JSON.parse(a.slice(5)); const [headRow, headColumn] = JSON.parse(h.slice(5))
      let depth = state.selection.$anchorCell.depth
      while (depth > 0 && !state.selection.$anchorCell.node(depth).attrs.id) depth--
      return { revision: options.revision, kind: 'cells', tableId: state.selection.$anchorCell.node(depth).attrs.id, anchor: { rowId, columnId }, head: { rowId: headRow, columnId: headColumn } }
    }
    if (state.selection instanceof NodeSelection && state.selection.node.attrs.id) return { revision: options.revision, kind: 'object', blockId: state.selection.node.attrs.id }
    const anchor = editorPositionToPoint(state.doc, state.selection.anchor)
    const head = editorPositionToPoint(state.doc, state.selection.head)
    return anchor && head ? { revision: options.revision, kind: 'text', anchor, head } : null
  }
  async function pastePrepared(payload: { slice: unknown; resources: MarkdownDocument['resources']; context?: unknown }, identity: 'copy' | 'move', insertAt?: number) {
    const targetState = view.state, targetOptions = options; const revision = targetOptions.revision
    let port: DocumentClipboardResourcePort<unknown> | undefined
    let prepared: Awaited<ReturnType<typeof prepareDocumentClipboard>> | undefined
    try {
      port = targetOptions.clipboardResourcePort!(payload.context)
      const slice = Slice.fromJSON(schema, payload.slice)
      const source = { content: fromEditorDocument(schema.nodes.doc.create(null, slice.content)), resources: payload.resources, identity }
      prepared = await prepareDocumentClipboard(source, targetOptions.document.resources, port)
      if (view.isDestroyed || !view.state.doc.eq(targetState.doc) || !view.state.selection.eq(targetState.selection) || options.revision !== revision) {
        await port.discard(prepared.prepared)
        targetOptions.diagnostic('粘贴目标已改变，素材未应用；请在需要的位置重新粘贴。')
        return
      }
      const assets = new Map(options.document.resources.assets.map(asset => [asset.assetId, asset])); prepared.document.resources.assets.forEach(asset => assets.set(asset.assetId, asset))
      const components = new Map(options.document.resources.components.map(component => [documentComponentKey(component), component])); prepared.document.resources.components.forEach(component => components.set(documentComponentKey(component), component))
      options = { ...options, document: { ...options.document, resources: { assets: [...assets.values()], components: [...components.values()] } } }
      const fragment = toEditorDocument(prepared.document.content).content
      const transaction = (insertAt === undefined ? flowSelectionTransaction(view.state).replaceSelection(new Slice(fragment, slice.openStart, slice.openEnd)) : view.state.tr.replaceRange(insertAt, insertAt, new Slice(fragment, slice.openStart, slice.openEnd)))
        .setMeta('preparedResources', { value: prepared.prepared, discard: () => port!.discard(prepared!.prepared) })
      pendingCut = null
      view.dispatch(transaction)
    } catch (error) { if (prepared) await port?.discard(prepared.prepared); targetOptions.diagnostic(error instanceof Error ? error.message : String(error)) }
  }
  function objectView(node: import('prosemirror-model').Node, editableSlots: boolean, owner: EditorView, getPos: () => number | undefined) {
    let block = { ...node.attrs.data, id: node.attrs.id } as DocumentBlock
    const flow = options.presentation === 'flow'
    // Flow draws a divider as playback does: a real rule, not a label.
    const tag = block.type === 'list' ? block.ordered ? 'ol' : 'ul' : block.type === 'quote' ? 'blockquote' : flow && block.type === 'divider' ? 'hr' : flow && block.type === 'callout' ? 'aside' : flow && ['media', 'chart', 'component', 'course-component', 'course-instance'].includes(block.type) ? 'figure' : 'section'
    const dom = flow ? flowBlockElement(node, tag) : document.createElement(tag)
    if (!flow) dom.className = `document-object document-${node.attrs.data.type}`
    dom.dataset.documentId = node.attrs.id
    if(block.type==='list' && block.ordered)(dom as HTMLOListElement).start=block.start ?? 1
    if(!flow && (block.type==='quote' || block.type==='heading')) {
      const presentation=resolveFlowParagraphPresentation(block);dom.style.textAlign=presentation.textAlign;dom.style.lineHeight=String(presentation.lineHeight)
    }
    // renderObject runs before ProseMirror applies outer decorations.
    dom.dataset.flowBlockId = node.attrs.id
    let destroy: (() => void) | void
    let objectHost:HTMLElement|undefined
    let renderedBlock=JSON.stringify(block),renderedVersion=options.objectRevisionFor ? options.objectRevisionFor(block) : options.objectRevision
    if (options.renderObject && ['media', 'chart', 'component', 'course-component', 'course-instance'].includes(block.type)) {
      const object = document.createElement('div'); object.contentEditable = 'false'; dom.append(object)
      objectHost=object
      // A click on the picture, chart or component itself (not its caption) selects the whole block, so its quick bar
      // opens as it does for objects on a page (M21). ProseMirror alone selects such a block only on Ctrl+click.
      const selectBlock = () => {
        const pos = getPos()
        if (pos === undefined) return false
        if (!(owner.state.selection instanceof NodeSelection && owner.state.selection.from === pos)) owner.dispatch(owner.state.tr.setSelection(NodeSelection.create(owner.state.doc, pos)))
        owner.focus()
        return true
      }
      object.addEventListener('mousedown', event => {
        if (options.readOnly || isObjectControlEvent(event, object)) return
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return
        event.preventDefault()
        selectBlock()
      })
      // A right-click selects the object the same way and asks the editor for its menu.
      object.addEventListener('contextmenu', event => {
        if (options.readOnly || isObjectControlEvent(event, object)) return
        event.preventDefault()
        if (!selectBlock()) return
        dom.dispatchEvent(new CustomEvent<DocumentObjectContextMenuDetail>(DOCUMENT_OBJECT_CONTEXT_MENU_EVENT, { bubbles: true, detail: { x: event.clientX, y: event.clientY, blockId: node.attrs.id } }))
      })
      destroy = options.renderObject(block, object)
    } else if (!editableSlots && !(flow && block.type === 'divider')) dom.textContent = `${block.type} 对象`
    // ProseMirror owns every child of contentDOM. Keep editable captions separate
    // from the React media host so mounting the caption cannot remove the media.
    const ownsRenderedObject = Boolean(options.renderObject && ['media', 'chart', 'component', 'course-component', 'course-instance'].includes(block.type))
    const contentDOM = editableSlots ? (flow || block.type === 'list') && !ownsRenderedObject ? dom : document.createElement('div') : undefined
    if (contentDOM && contentDOM !== dom) dom.append(contentDOM)
    const refresh=()=>{
      if(!objectHost)return
      const version=options.objectRevisionFor ? options.objectRevisionFor(block) : options.objectRevision,next=JSON.stringify(block)
      if(renderedBlock===next && Object.is(renderedVersion,version))return
      renderedBlock=next;renderedVersion=version
      destroy?.()
      // A managed Flow projection disposes its own nodes. Its host also holds
      // the live professional input portal, which only React may unmount.
      if (!flow || !destroy) objectHost.replaceChildren()
      destroy=options.renderObject?.(block,objectHost)
    }
    const releaseRefresh = objectHost ? registerObjectRefresher(node.attrs.id, refresh) : undefined
    return { dom, contentDOM, stopEvent: (event: Event) => Boolean(objectHost && isObjectControlEvent(event, dom)), ...(objectHost ? {update(next:import('prosemirror-model').Node){if(next.type!==node.type || next.attrs.id!==node.attrs.id)return false;block={...next.attrs.data,id:next.attrs.id};refresh();return true}} : {}),
      ignoreMutation: (mutation: MutationRecord | { type: 'selection'; target: globalThis.Node }) => mutation.type !== 'selection' && (!contentDOM || !contentDOM.contains(mutation.target)), destroy: () => {releaseRefresh?.();destroy?.()} }
  }
  function flowBlockElement(node: import('prosemirror-model').Node, tag: string) {
    const dom = document.createElement(tag)
    dom.dataset.documentId = node.attrs.id; dom.dataset.flowBodyBlock = node.attrs.data.type
    const presentation = resolveFlowParagraphPresentation(node.attrs.data)
    if (['paragraph', 'heading', 'quote'].includes(node.attrs.data.type)) {
      dom.style.textAlign = presentation.textAlign; dom.style.lineHeight = String(presentation.lineHeight)
    }
    return dom
  }
  // Flow formulas use playback's renderer and frame (M19); a formula that does not parse shows its source.
  function flowFormulaView(node: import('prosemirror-model').Node) {
    const data = node.attrs.data
    let dom: HTMLElement
    try { dom = flowFormulaBlockElement(document, data) } catch { dom = document.createElement('div'); dom.textContent = data.latex }
    dom.classList.add('document-math'); dom.contentEditable = 'false'
    dom.dataset.documentId = node.attrs.id; dom.dataset.flowBodyBlock = 'formula'; dom.dataset.formulaId = data.formulaId
    return { dom }
  }
  function flowInlineMathView(node: import('prosemirror-model').Node) {
    const data = readEditorMath(node)
    const dom = document.createElement('span')
    dom.className = 'document-math'; dom.contentEditable = 'false'; dom.dataset.formulaId = data.formulaId
    try { dom.innerHTML = flowInlineFormulaHtml(data) } catch { dom.textContent = data.latex }
    return { dom }
  }
  function richTextHost() { const dom = document.createElement('span'); dom.dataset.flowIdleRichText = 'true'; return dom }
  function textView(node: import('prosemirror-model').Node, tag: string) {
    const dom = flowBlockElement(node, tag), contentDOM = richTextHost(); dom.append(contentDOM); return { dom, contentDOM }
  }
  function formalDocumentSlice(slice: Slice): boolean {
    let formal = false
    slice.content.descendants(node => { if (node.attrs.data?.type === 'course-instance' || node.type.name === 'inline_component' || node.marks.some(mark => mark.type.name === 'range')) formal = true })
    return formal
  }
  function clipboardPayload(slice: Slice) {
    const assets = new Set<string>(); const components = new Set<string>(); const formal = formalDocumentSlice(slice)
    slice.content.descendants(node => {
      const data = node.attrs.data
      if (data?.type === 'media' && data.assetId) assets.add(data.assetId)
      if (node.type.name !== 'inline_component' && data?.type === 'component') { assets.add(data.staticFallbackAssetId); components.add(documentComponentKey(data.component)) }
    })
    const resources = { assets: options.document.resources.assets.filter(asset => assets.has(asset.assetId)), components: options.document.resources.components.filter(component => components.has(documentComponentKey(component))) }
    const tableSlice=['table_row','table_cell','table_header'].includes(slice.content.firstChild?.type.name ?? '')
    const pureOpenText=(slice.openStart>0 || slice.openEnd>0) && !assets.size && !components.size && !formal
    // A table cell/row slice is not itself a document block. Its actual editor
    // ancestor supplies the formal source owner; the payload stays the selected slice.
    let sourceBlocks: DocumentBlock[] | undefined
    if (tableSlice && formal) {
      const owners = new Set<string>()
      for (const point of [view.state.selection.$from, view.state.selection.$to]) for (let depth = point.depth; depth > 0; depth--) { const id = point.node(depth).attrs.id; if (typeof id === 'string') owners.add(id) }
      sourceBlocks = []; walkDocument(options.document.content.blocks, block => { if (owners.has(block.id)) sourceBlocks!.push(block) })
    }
    const context = (tableSlice && !formal) || pureOpenText ? undefined : typeof options.clipboardContext === 'function' ? options.clipboardContext(resources, sourceBlocks ? { blocks: sourceBlocks } : fromEditorDocument(schema.nodes.doc.create(null, slice.content))) : options.clipboardContext
    return { slice: slice.toJSON(), resources, context }
  }
  async function duplicateBlock(blockId: string) {
    try {
      if (options.readOnly || !options.clipboardResourcePort) return
      let at: number | null = null
      view.state.doc.descendants((node, position) => { if (at === null && node.attrs.id === blockId) at = position; return at === null })
      const node = at === null ? null : view.state.doc.nodeAt(at)
      if (!node || at === null) throw new Error('段落已变化，请重新选择')
      boundary()
      const preparation = pastePrepared(clipboardPayload(new Slice(Fragment.from(node), 0, 0)), 'copy', at + node.nodeSize)
      preparations.add(preparation)
      try { await preparation } finally { preparations.delete(preparation) }
    } catch (error) { options.diagnostic(error instanceof Error ? error.message : String(error)) }
  }
  function clipboard(event: ClipboardEvent, cut: boolean): boolean {
    if (options.projectionClipboard?.(view, event, cut)) return true
    if (!event.clipboardData || view.state.selection.empty) return false
    const slice = flowSelectionSlice(view.state, view.state.selection.content())
    const cutToken = cut ? crypto.randomUUID() : null
    pendingCut = cutToken
    let payload: ReturnType<typeof clipboardPayload>
    try { payload = clipboardPayload(slice) }
    catch (error) { event.preventDefault(); options.diagnostic(error instanceof Error ? error.message : String(error)); return true }
    event.clipboardData.setData(clipboardType, JSON.stringify({ editorId, cutToken, ...payload }))
    event.clipboardData.setData('text/plain', slice.content.textBetween(0, slice.content.size, '\n', node => node.attrs.data?.accessibleText ?? ''))
    event.preventDefault()
    if (cut) { boundary(); if(!clearCells(view.state,view.dispatch))view.dispatch(flowSelectionTransaction(view.state).deleteSelection()) }
    return true
  }
  function publish(prepared?: { value: unknown; discard(): Promise<void> }) {
    clearPublishTimer()
    if (prepared) draftSession.prepare(prepared)
    try {
      if (!prepared && view.state.doc === publishedDocument) return
      const content = fromEditorDocument(view.state.doc)
      if (JSON.stringify(content) === JSON.stringify(draftSession.document.content)) {
        publishedDocument = view.state.doc; pendingTextBlocks = new Set(); return
      }
      const now = Date.now()
      if (now - lastInput > 800) boundary()
      lastInput = now
      const refs = documentResourceReferences(content.blocks)
      const document = { content, resources: {
        assets: options.document.resources.assets.filter(asset => refs.assets.includes(asset.assetId)),
        components: options.document.resources.components.filter(component => refs.components.some(ref => ref.packageId === component.packageId && ref.version === component.version)),
      } }
      options = { ...options, document }
      const owner = options
      const result = draftSession.publish(document, { operationId: crypto.randomUUID(), historyGroup: group, source: 'layout',
        ...(pendingTextBlocks ? { changedBlockIds: [...pendingTextBlocks] } : {}),
        rangeProjection: projectDocumentRanges(content), ...(prepared ? { preparedResources: prepared.value } : {}) }, owner.change)
      publishedDocument = view.state.doc; pendingTextBlocks = new Set()
      if (result instanceof Promise) void result.catch(error => owner.diagnostic(error instanceof Error ? error.message : String(error)))
    } catch (error) { options.diagnostic(error instanceof Error ? error.message : String(error)) }
  }
  function syncDomTextSelection() {
    if (composing || view.composing || options.readOnly || view.isDestroyed || !view.hasFocus() ||
      view.state.selection instanceof CellSelection || view.state.selection instanceof NodeSelection) return
    const selection = view.dom.ownerDocument.getSelection()
    if (!selection?.anchorNode || !selection.focusNode || !view.dom.contains(selection.anchorNode) || !view.dom.contains(selection.focusNode)) return
    const anchor = view.posAtDOM(selection.anchorNode, selection.anchorOffset)
    const head = view.posAtDOM(selection.focusNode, selection.focusOffset)
    const current = view.state.selection
    if (current.anchor === anchor && current.head === head) return // Keep pending input marks.
    const $anchor = view.state.doc.resolve(anchor), $head = view.state.doc.resolve(head)
    if (!$anchor.parent.inlineContent || !$head.parent.inlineContent) return
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, head)))
  }
  /**
   * A change from outside the editor replaces a block whose data changed, and a selection in it falls back to text.
   * The cells or the object that were selected are selected again while they are still there, so an element card's
   * own edit keeps its element selected (M15).
   */
  function reselect(kept: DocumentSelection | null | undefined) {
    if (!kept || kept.kind === 'text') return
    const identity = (value: DocumentSelection) => JSON.stringify({ ...value, revision: '' })
    const now = describeSelection(view.state)
    if (now && identity(now) === identity(kept)) return
    const { doc } = view.state, blockId = kept.kind === 'cells' ? kept.tableId : kept.blockId
    let at = -1
    doc.descendants((node, position) => { if (at < 0 && node.attrs.id === blockId) at = position; return at < 0 })
    const block = at < 0 ? null : doc.nodeAt(at)
    if (!block) return
    let selection: NodeSelection | CellSelection | null = null
    if (kept.kind === 'object') selection = NodeSelection.isSelectable(block) ? NodeSelection.create(doc, at) : null
    else {
      const cell = (point: { rowId: string; columnId: string }) => {
        const key = `cell:${JSON.stringify([point.rowId, point.columnId])}`
        let found = -1
        block.descendants((node, offset) => { if (found < 0 && node.type.spec.tableRole && node.firstChild?.attrs.key === key) found = at + 1 + offset; return found < 0 })
        return found
      }
      const anchor = cell(kept.anchor), head = cell(kept.head)
      selection = anchor >= 0 && head >= 0 ? CellSelection.create(doc, anchor, head) : null
    }
    if (selection) applyState(view.state.apply(view.state.tr.setSelection(selection)))
  }
  /** Canonical updates across parents need a closed sibling range: fitting an
   * open slice can retain an old group wrapper beside its replacement. */
  function closedBlockReplacement(before: import('prosemirror-model').Node, after: import('prosemirror-model').Node, acrossParents: boolean) {
    let prefix = 0, suffix = 0, from = 0
    while (prefix < before.childCount && prefix < after.childCount && before.child(prefix).eq(after.child(prefix))) {
      from += before.child(prefix).nodeSize; prefix++
    }
    while (suffix < before.childCount - prefix && suffix < after.childCount - prefix &&
      before.child(before.childCount - suffix - 1).eq(after.child(after.childCount - suffix - 1))) suffix++
    const beforeEnd = before.content.size - Array.from({ length: suffix }, (_, i) => before.child(before.childCount - i - 1).nodeSize).reduce((a, b) => a + b, 0)
    const afterEnd = after.content.size - Array.from({ length: suffix }, (_, i) => after.child(after.childCount - i - 1).nodeSize).reduce((a, b) => a + b, 0)
    const hasTable = (node: import('prosemirror-model').Node) => {
      if (node.type.name === 'table_container') return true
      let found = false
      node.descendants(child => { if (child.type.name === 'table_container') { found = true; return false } })
      return found
    }
    const affected = (doc: import('prosemirror-model').Node) =>
      Array.from({ length: doc.childCount - prefix - suffix }, (_, i) => doc.child(prefix + i)).some(hasTable)
    return acrossParents || affected(before) || affected(after) ? { from, beforeEnd, afterEnd } : null
  }
  /** Resolve a logical document point after a closed replacement, including Unicode and math atoms. */
  function pointPosition(doc: import('prosemirror-model').Node, point: DocumentPoint): number | null {
    let blockAt = -1
    doc.descendants((node, at) => { if (blockAt < 0 && node.attrs.id === point.blockId) blockAt = at; return blockAt < 0 })
    const block = blockAt < 0 ? null : doc.nodeAt(blockAt)
    if (!block) return null
    const key = point.slot.kind === 'field' ? point.slot.field : point.slot.kind === 'item' ? `item:` + point.slot.itemId
      : point.slot.kind === 'header' ? `column:` + point.slot.columnId : `cell:` + JSON.stringify([point.slot.rowId, point.slot.columnId])
    let slotAt = blockAt, slot = block
    if (!(key === 'content' && block.isTextblock)) {
      slotAt = -1
      block.descendants((node, at) => { if (slotAt < 0 && node.type.name === 'slot' && node.attrs.key === key) { slotAt = blockAt + 1 + at; slot = node } return slotAt < 0 })
    }
    if (slotAt < 0 || !slot.isTextblock) return null
    let remaining = Math.max(0, point.offset), utf16 = 0
    slot.forEach(child => {
      if (remaining <= 0) return
      const width = child.isText ? Array.from(child.text ?? '').length : 1
      const count = Math.min(remaining, width)
      utf16 += child.isText ? Array.from(child.text ?? '').slice(0, count).join('').length : count
      remaining -= count
    })
    return slotAt + 1 + utf16
  }
  function restoreTextSelection(kept: DocumentSelection | null | undefined) {
    if (kept?.kind !== 'text') return
    const anchor = pointPosition(view.state.doc, kept.anchor), head = pointPosition(view.state.doc, kept.head)
    if (anchor === null || head === null) return
    applyState(view.state.apply(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, head))))
  }
  function update(next: LayoutEditorOptions) {
    if (composing) { deferred = next; return }
    if(publishTimer!==null&&JSON.stringify(next.document.content)!==JSON.stringify(draftSession.document.content))publish()
    // An older ACK or external update may refresh view options, but cannot replace pending/rejected input.
    if (!draftSession.receive(next.document)) next = { ...next, document: draftSession.document }
    const changed = JSON.stringify(next.document.content) !== JSON.stringify(options.document.content)
    const previousObjectRevision = options.objectRevision
    const refreshObjects = next.objectRevision !== previousObjectRevision
    const refreshSpacers = JSON.stringify(next.runtimeSpacers) !== JSON.stringify(options.runtimeSpacers)
    const refreshEditability = Boolean(next.readOnly) !== Boolean(options.readOnly)
    options = next
    if (changed) {
      boundary()
      const kept = describeSelection(view.state)
      const document = toEditorDocument(next.document.content), from = view.state.doc.content.findDiffStart(document.content)
      const end = view.state.doc.content.findDiffEnd(document.content)
      if (from !== null && end) {
        const overlap = from - Math.min(end.a, end.b)
        const to = end.a + Math.max(0, overlap), nextTo = end.b + Math.max(0, overlap)
        const beforeFrom = view.state.doc.resolve(from), beforeTo = view.state.doc.resolve(to)
        const afterFrom = document.resolve(from), afterTo = document.resolve(nextTo)
        const local = beforeFrom.sameParent(beforeTo) && afterFrom.sameParent(afterTo) && beforeFrom.parent.sameMarkup(afterFrom.parent)
        const closed = closedBlockReplacement(view.state.doc, document, !local)
        const before = view.state.doc.nodeAt(from), after = document.nodeAt(from)
        const paragraph = (node: import('prosemirror-model').Node) => node.type === schema.nodes.paragraph || node.type === schema.nodes.heading
        // A type/attribute-only paragraph update keeps its text and the caret through a markup step.
        const markup = before && after && paragraph(before) && paragraph(after) && before.attrs.id === after.attrs.id &&
          before.content.eq(after.content) && end.a === from + before.nodeSize && end.b === from + after.nodeSize ? after : null
        const transaction = markup
          ? view.state.tr.setNodeMarkup(from, markup.type, markup.attrs, markup.marks).setStoredMarks(view.state.storedMarks)
          : closed
          ? view.state.tr.replaceWith(closed.from, closed.beforeEnd, document.content.cut(closed.from, closed.afterEnd))
          : view.state.tr.replace(from, to, document.slice(from, nextTo))
        transaction.setMeta('canonicalUpdate', true)
        bilateralDecorations = bilateralDecorations.map(transaction.mapping, transaction.doc)
        mapBookmarks([transaction]); applyState(view.state.apply(transaction))
        if (closed) restoreTextSelection(kept)
        reselect(kept)
      }
    }
    if (refreshObjects) projectionMutation(() => {
      const changedIds = options.objectChangedIds?.(previousObjectRevision) ?? objectRefreshers.keys()
      for (const id of changedIds) for (const refresh of objectRefreshers.get(id) ?? []) refresh()
    })
    // ProseMirror caches editable and contenteditable until its view props/state refresh.
    if (refreshSpacers || refreshEditability) view.setProps({ decorations: view.props.decorations, editable: view.props.editable })
    if (changed || refreshObjects || refreshSpacers) bilateralLayout?.invalidate()
  }
  async function drain() {
    if (composing || view.composing) return false
    while (preparations.size) await Promise.allSettled([...preparations])
    if (composing || view.composing) return false
    if (!view.isDestroyed) { publish(); boundary() }
    return draftSession.drain()
  }
  function navigateHistory(direction: 'undo' | 'redo'): Promise<void> {
    const owner = options
    const invoke = () => {
      try { return Promise.resolve(owner[direction]()).then(() => {}, error => owner.diagnostic(error instanceof Error ? error.message : String(error))) }
      catch (error) { owner.diagnostic(error instanceof Error ? error.message : String(error)); return Promise.resolve() }
    }
    if (!composing && !view.composing && !preparations.size) {
      publish(); boundary()
      if (!draftSession.retained) return invoke()
    }
    return drain().then(ready => { if (ready) return invoke() })
  }
  return { view, update, boundary, syncDomTextSelection, paintProjection, duplicateBlock, selectBlock, setInputActive, isInputActive: () => !usesObjectSelection() || inputActive,
    captureInsertionSelection(): DocumentInsertionSelection {
      syncDomTextSelection()
      const target = { bookmark: view.state.selection.getBookmark(), insertion: true, valid: true }
      const kind = describeSelection(view.state)?.kind
      bookmarks.add(target)
      return { read(currentContent) {
        if (!bookmarks.has(target) || !target.valid) throw new DocumentInsertionTargetError('原正文插入位置已失效，请在原讲义重新选择落点')
        if (kind === undefined) return null
        const state = view.state, selection = target.bookmark.resolve(state.doc)
        const doc = currentContent ? toEditorDocument(currentContent) : state.doc
        const current = doc === state.doc ? selection : preservedSelection(state.doc, doc, selection)
        if (!current) throw new DocumentInsertionTargetError('原正文插入位置已变化，请在原讲义重新选择落点')
        const described = describeSelection(EditorState.create({ doc, selection: current })) ?? null
        if (described?.kind !== kind) throw new DocumentInsertionTargetError('原正文插入位置已失效，请在原讲义重新选择落点')
        return described
      }, drain, release() { bookmarks.delete(target) } }
    },
    trackSelection(selection=view.state.selection) {
      const target={bookmark:selection.getBookmark()};bookmarks.add(target)
      return {resolve:()=>target.bookmark.resolve(view.state.doc),release:()=>bookmarks.delete(target)}
    },
    requestPlainPaste: () => { clearPlainPaste(); plainPastePending = true; plainPasteTimer = setTimeout(clearPlainPaste, 3000); return clearPlainPaste },
    flush: () => { if (composing || view.composing || preparations.size) return false; publish(); boundary(); return !draftSession.rejected },
    drain,
    discardDraft: async (next: LayoutEditorOptions) => { if (!await draftSession.discard(next.document)) return false; update(next); return true },
    destroy: () => { bilateralLayout?.destroy(); if(publishTimer!==null&&!composing&&!view.isDestroyed)publish();clearPublishTimer();clearPlainPaste(); for (const target of bookmarks) if (!target.insertion) bookmarks.delete(target); projectionMutation(()=>view.destroy()) },
    /** Current selection at the current revision, for re-reporting it after a committed edit such as formatting. */
    readSelection: () => describeSelection(view.state) ?? null }
}
