import { DOMSerializer, Fragment, Slice } from 'prosemirror-model'
import { EditorState, Plugin, Selection, TextSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { baseKeymap, splitBlock, toggleMark } from 'prosemirror-commands'
import { keymap } from 'prosemirror-keymap'
import { tableEditing } from 'prosemirror-tables'
import { toWordEditorDocument, wordEditorSchema, wordListDecorations, wordParagraphs, wordTransactionEdits, wordHtmlPasteTransaction, type WordEdit, type WordInspection } from './wordEditorModel'
import { wordImagePlugin, wordImagePosition } from './wordImagePlugin'
import { captureWordToolbarSelection } from './wordToolbarSelection'
import { wordTableResizing } from './wordTableResizing'
import { wordListKeyboard } from './wordListKeyboard'
import { normalizeWordClipboardHtml } from './wordHtmlFormatting'
import { preserveWordCaretPosition, wordPagination, type WordPaginationOptions } from './wordPaginationPlugin'

export const wordReplaceMeta = 'word-find-replace'

export interface WordKernelOptions {
  changed(edits: WordEdit[], separateHistory: boolean): void
  selection(state: EditorState): void
  composition(active: boolean): void
  input?(pending: boolean): void
  error(message: string): void
  stage(): void
  save(): void
  history(redo: boolean): void
  selectImage?(image: number): void
  resizeImage?(image: number, width: number, height: number): Promise<boolean>
  insertPageBreak?(): void
  resizeTableColumns?(table: number, widths: number[], version: string): Promise<boolean>
  readVersion?(): string
  pagination?: WordPaginationOptions
}

function restoredSelection({ selection, doc }: EditorState, next: EditorState['doc']) {
  // A rewrite can lengthen or shorten the selected passage. Restoring the raw
  // bookmark would select a prefix of the result or spill into the next line.
  const delta = next.content.size - doc.content.size
  if (delta && selection instanceof TextSelection && !selection.empty) {
    const start = doc.content.findDiffStart(next.content)
    const end = doc.content.findDiffEnd(next.content)
    if (start !== null && end && (end.a <= selection.from || start >= selection.from && end.a <= selection.to)) {
      const from = selection.from + (start < selection.from ? delta : 0)
      const to = selection.to + delta
      if (from >= 0 && to >= from && to <= next.content.size &&
          next.resolve(from).parent.inlineContent && next.resolve(to).parent.inlineContent)
        return selection.anchor === selection.from ? TextSelection.create(next, from, to) : TextSelection.create(next, to, from)
    }
  }
  // Keep a body caret before the same suffix on undo/redo. For a change
  // within a paragraph, only compare the local suffix in that paragraph.
  const cursor = selection instanceof TextSelection ? selection.$cursor : null
  const changedParagraphCount = doc.childCount !== next.childCount
  if (cursor?.depth === 1 && (changedParagraphCount || doc.content.size !== next.content.size)) {
    const head = selection.head + next.content.size - doc.content.size
    if (head > 0 && head < next.content.size) {
      const target = next.resolve(head)
      if (target.depth === 1 && target.parent.inlineContent) {
        const sameSuffix = changedParagraphCount
          ? doc.textBetween(selection.head, doc.content.size, '\n') === next.textBetween(head, next.content.size, '\n')
          : target.index(0) === cursor.index(0) && target.parent.content.size !== cursor.parent.content.size &&
            cursor.parent.content.cut(cursor.parentOffset).eq(target.parent.content.cut(target.parentOffset))
        if (sameSuffix) return TextSelection.create(next, head)
      }
    }
  }
  try { return selection.getBookmark().resolve(next) }
  catch { return Selection.near(next.resolve(Math.min(next.content.size, selection.head))) }
}

/** Input/selection belongs to ProseMirror; persistence and history remain in the Office file owner. */
export function createWordEditor(element: HTMLElement, inspection: WordInspection, options: WordKernelOptions) {
  let editable = true
  let pendingHtmlPaste: { error?: string } | undefined
  const tableResize = wordTableResizing({ resize: (table, widths, version) => options.resizeTableColumns?.(table, widths, version) ?? Promise.resolve(false), version: () => options.readVersion?.() ?? '', error: options.error })
  // The file editor sets view-level decorations independently when search opens or closes.
  const plugins = [wordListKeyboard(options.error), new Plugin({ props: { decorations: wordListDecorations() } }), keymap({
    'Mod-s': () => { options.save(); return true },
    'Mod-z': () => { options.history(false); return true }, 'Mod-y': () => { options.history(true); return true }, 'Shift-Mod-z': () => { options.history(true); return true },
    'Mod-b': toggleMark(wordEditorSchema.marks.bold), 'Mod-i': toggleMark(wordEditorSchema.marks.italic), 'Mod-u': toggleMark(wordEditorSchema.marks.underline),
    'Shift-Enter': splitBlock,
    'Mod-Enter': () => { if (!options.insertPageBreak) return false; options.insertPageBreak(); return true },
  }), keymap(baseKeymap), ...tableResize.plugins, tableEditing(), wordImagePlugin({ select: options.selectImage, resize: options.resizeImage, editable: () => editable }), ...(options.pagination ? [wordPagination(options.pagination)] : [])]
  const state = (document: ReturnType<typeof toWordEditorDocument>, selection?: Selection) => EditorState.create({ schema: wordEditorSchema, doc: document, selection, plugins })
  // A bookmark name only identifies a destination inside its own document.
  const clipboardOrigin = crypto.randomUUID()
  const { nodes, marks } = DOMSerializer.fromSchema(wordEditorSchema)
  const view = new EditorView(element, {
    clipboardSerializer: new DOMSerializer(nodes, { ...marks, hyperlink: (mark, inline) =>
      mark.attrs.href.startsWith('#') ? ['span', { 'data-hyperlink': mark.attrs.href, 'data-word-origin': clipboardOrigin }, 0]
        : marks.hyperlink(mark, inline) }),
    state: state(toWordEditorDocument(inspection)), editable: () => editable,
    attributes: { class: 'office-word-prosemirror', 'aria-label': 'Word 正文输入区', 'data-word-kernel': 'prosemirror' },
    transformPastedHTML(html) {
      const normalized = normalizeWordClipboardHtml(html, clipboardOrigin)
      pendingHtmlPaste = normalized
      return normalized.html
    },
    handlePaste(current, _event, slice) {
      const html = pendingHtmlPaste; pendingHtmlPaste = undefined
      if (!html) return false
      if (!editable) return true
      try {
        if (html.error) throw new Error(html.error)
        current.dispatch(wordHtmlPasteTransaction(current.state, slice))
      } catch (error) { options.error(error instanceof Error ? error.message : String(error)) }
      return true
    },
    clipboardTextParser(text, context) {
      pendingHtmlPaste = undefined
      const { style, numbering } = context.parent.attrs
      const paragraphs = text.replace(/\r\n?/g, '\n').split('\n').map(line => wordEditorSchema.nodes.paragraph.create({ style, numbering }, line ? wordEditorSchema.text(line, context.marks()) : undefined))
      return new Slice(Fragment.from(paragraphs), 1, 1)
    },
    handleDOMEvents: {
      // Leave composition confirmation to the browser, without preventDefault
      // or falling through to Enter/Tab commands when legacy IMEs report 229.
      keydown: (_current, event) => event.isComposing || event.keyCode === 229,
      compositionstart: () => { options.composition(true); return false },
      compositionend: () => { options.composition(false); return false },
      input: () => { options.input?.(true); queueMicrotask(() => options.input?.(false)); return false },
      keyup: (current, event) => {
        if (editable && current.hasFocus() && !event.isComposing && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) captureWordToolbarSelection(current)
        return false
      },
    },
    dispatchTransaction(transaction) {
      if (transaction.docChanged && !editable) return
      try {
        const edits = wordTransactionEdits(transaction)
        let next = view.state.apply(transaction)
        const indexed = next.tr
        if (next.doc !== view.state.doc) for (const paragraph of wordParagraphs(next.doc)) if (paragraph.node.attrs.index !== paragraph.index) indexed.setNodeMarkup(paragraph.pos, undefined, { ...paragraph.node.attrs, index: paragraph.index })
        if (indexed.docChanged) next = next.apply(indexed)
        view.updateState(next)
        const paste = transaction.getMeta('paste') === true
        if (edits.length) options.changed(edits, paste || transaction.getMeta(wordReplaceMeta) === true)
        options.selection(next)
        if (edits.length && (paste || edits.some(edit => edit.type === 'textStyle' || edit.type === 'paragraphStyle' || edit.type === 'replaceRange' && (edit.paragraphs.length > 1 || edit.start.paragraph !== edit.end.paragraph)))) queueMicrotask(() => { if (!view.composing) options.stage() })
      } catch (error) {
        view.updateState(view.state)
        options.error(error instanceof Error ? error.message : String(error))
      }
    },
  })
  return {
    view,
    cancelTableResize() { tableResize.cancel() },
    setEditable(value: boolean) { editable = value; view.setProps({ editable: () => editable }) },
    reset(value: WordInspection) {
      const document = toWordEditorDocument(value)
      const selection = restoredSelection(view.state, document)
      // A fresh state has no page gaps until the next measurement. Keep the
      // same caret anchor while they disappear as well as when they return.
      preserveWordCaretPosition(view, () => view.updateState(state(document, selection)))
      options.selection(view.state)
    },
    focusParagraph(index: number, offset = 0) {
      const paragraph = wordParagraphs(view.state.doc).find(paragraph => paragraph.index === index)
      if (!paragraph) return
      // ProseMirror skips scrolling while the browser selection belongs to the outline.
      view.focus()
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, paragraph.from + Math.min(offset, paragraph.node.content.size))).scrollIntoView())
    },
    focusImage(index: number) {
      const position = wordImagePosition(view.state, index)
      if (position === undefined) return
      for (const element of view.dom.querySelectorAll('.office-word-inline-image[data-selected]')) element.removeAttribute('data-selected')
      view.dom.querySelector<HTMLElement>(`[data-word-image-index="${index}"]`)?.setAttribute('data-selected', 'true')
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)).scrollIntoView()); view.focus()
    },
    destroy() { view.destroy() },
  }
}
