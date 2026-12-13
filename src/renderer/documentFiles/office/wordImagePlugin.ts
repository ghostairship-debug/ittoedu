import { Plugin, PluginKey, TextSelection, type EditorState } from 'prosemirror-state'
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view'
import type { DocxInlineImage } from '../../../shared/workbench/docxAdvancedEditing'
import { wordParagraphs } from './wordEditorModel'

type ImagePosition = { pos: number; image: DocxInlineImage }
type ImageState = { images: ImagePosition[]; decorations: DecorationSet; selected: number | null }
const key = new PluginKey<ImageState>('word-inline-images')
const dragCleanup = new WeakMap<Node, () => void>()
export type WordImageActions = { select?(index: number): void; resize?(image: number, width: number, height: number): Promise<boolean>; editable?(): boolean }
export function wordImagePosition(state: EditorState, image: number) { return key.getState(state)?.images.find(item => item.image.index === image)?.pos }
export function wordSelectedImage(state: EditorState) {
  const images = key.getState(state)
  if (!images || images.selected === null) return undefined
  return images.images.find(item => item.image.index === images.selected)
}
export function selectWordImage(view: EditorView, image: number) {
  const position = wordImagePosition(view.state, image)
  if (position === undefined) return false
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)).setMeta(key, { selected: image }).scrollIntoView())
  view.focus(); return true
}
export function clearWordImageSelection(view: EditorView) {
  if (wordSelectedImage(view.state)) view.dispatch(view.state.tr.setMeta(key, { selected: null }))
}

function imageWidget(view: EditorView, getPos: () => number | undefined, image: DocxInlineImage, actions: WordImageActions) {
  const wrapper = document.createElement('span'), picture = document.createElement('img'), handle = document.createElement('button')
  wrapper.className = 'office-word-inline-image'; wrapper.contentEditable = 'false'; wrapper.dataset.wordImageIndex = String(image.index)
  picture.src = image.dataUrl; picture.alt = image.alt ?? image.name; picture.draggable = false; picture.style.width = `${image.width}mm`; picture.style.height = `${image.height}mm`
  handle.type = 'button'; handle.className = 'office-word-image-resize-handle'; handle.setAttribute('aria-label', `拖动调整图片大小：${image.name}`); handle.title = '拖动角点等比例调整图片大小'
  handle.style.touchAction = 'none'
  wrapper.append(picture, handle)
  const select = () => {
    // Publish the image context in the same transaction as its text anchor.
    // A subsequent paragraph selection callback must not overwrite the image.
    if (getPos() !== undefined && selectWordImage(view, image.index)) actions.select?.(image.index)
  }
  picture.addEventListener('mousedown', event => { event.preventDefault(); select() })
  handle.addEventListener('pointerdown', event => {
    const win = view.dom.ownerDocument.defaultView
    if (!win || event.button !== 0 || event.isPrimary === false || actions.editable?.() === false || !actions.resize) return
    event.preventDefault(); event.stopPropagation(); select()
    if (wordSelectedImage(view.state)?.image.index !== image.index) return
    dragCleanup.get(wrapper)?.()
    const rectangle = picture.getBoundingClientRect(), startX = event.clientX, startY = event.clientY, pointerId = event.pointerId
    let width = image.width, height = image.height
    const restore = () => { picture.style.width = `${image.width}mm`; picture.style.height = `${image.height}mm` }
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return
      const dx = next.clientX - startX, dy = next.clientY - startY
      if (!dx && !dy) { width = image.width; height = image.height; restore(); return }
      const scale = Math.max(1 / Math.min(image.width, image.height), Math.min(558.8 / Math.max(image.width, image.height), 1 + (Math.abs(dx) >= Math.abs(dy) ? dx / Math.max(1, rectangle.width) : dy / Math.max(1, rectangle.height))))
      width = Math.round(image.width * scale * 100) / 100; height = Math.round(image.height * scale * 100) / 100
      picture.style.width = `${width}mm`; picture.style.height = `${height}mm`
    }
    const cleanup = () => {
      win.removeEventListener('pointermove', move); win.removeEventListener('pointerup', finish)
      win.removeEventListener('pointercancel', cancelPointer); win.removeEventListener('blur', cancel)
      dragCleanup.delete(wrapper)
    }
    const finish = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return
      move(next)
      cleanup()
      if (width === image.width && height === image.height) { restore(); return }
      void actions.resize!(image.index, width, height).then(applied => { if (!applied) restore() }, restore)
    }
    const cancel = () => { cleanup(); restore() }
    const cancelPointer = (next: PointerEvent) => { if (next.pointerId === pointerId) cancel() }
    dragCleanup.set(wrapper, cancel)
    win.addEventListener('pointermove', move); win.addEventListener('pointerup', finish)
    win.addEventListener('pointercancel', cancelPointer); win.addEventListener('blur', cancel)
  })
  return wrapper
}

export function wordImagePlugin(actions: WordImageActions) {
  const imageKeys = new WeakMap<DocxInlineImage, string>()
  const imageKey = (image: DocxInlineImage) => {
    const cached = imageKeys.get(image)
    if (cached) return cached
    let first = 0x811c9dc5, second = 0x9e3779b9
    for (let index = 0; index < image.dataUrl.length; index++) {
      const value = image.dataUrl.charCodeAt(index)
      first = Math.imul(first ^ value, 0x01000193); second = Math.imul(second ^ value, 0x85ebca6b)
    }
    const key = JSON.stringify([image.index, image.part, image.name, image.alt, image.width, image.height, image.dataUrl.length, first >>> 0, second >>> 0])
    imageKeys.set(image, key); return key
  }
  const build = (doc: Parameters<typeof wordParagraphs>[0], images: ImagePosition[]): ImageState => ({ images, selected: null,
    decorations: DecorationSet.create(doc, images.map(({ pos, image }) => Decoration.widget(pos, (view, getPos) => imageWidget(view, getPos, image, actions), {
      side: -1, key: imageKey(image), ignoreSelection: true,
      destroy: node => dragCleanup.get(node)?.(),
      stopEvent: event => event.type.startsWith('pointer') || event.type === 'mousedown' || event.type === 'click',
    }))),
  })
  return new Plugin<ImageState>({ key,
    state: {
      init: (_, state) => build(state.doc, wordParagraphs(state.doc).flatMap(paragraph => (paragraph.node.attrs.images as DocxInlineImage[]).map(image => ({ image, pos: paragraph.from + Math.min(image.offset, paragraph.node.content.size) })))),
      // Text deletion leaves the original drawing in place. Keep its widget at the
      // mapped boundary instead of dropping it with deleted text decorations.
      apply: (transaction, previous) => {
        if (!transaction.docChanged) {
          const request = transaction.getMeta(key) as { selected: number | null } | undefined
          const selected = request ? request.selected : transaction.selectionSet ? null : previous.selected
          const image = selected === null ? undefined : previous.images.find(item => item.image.index === selected)
          return { ...previous, selected: image && transaction.selection.empty && transaction.selection.from === image.pos ? selected : null }
        }
        return build(transaction.doc, previous.images.map(item => {
          let pos = item.pos
          for (const map of transaction.mapping.maps) {
            let atStart = false
            map.forEach(start => { if (pos === start) atStart = true })
            // OOXML insertion at a drawing's text offset comes after that drawing;
            // replacement starting before it leaves the drawing after inserted text.
            pos = map.map(pos, atStart ? -1 : 1)
          }
          return { ...item, pos: Math.min(transaction.doc.content.size, pos) }
        }))
      },
    },
    props: { decorations: state => key.getState(state)?.decorations,
      handleDOMEvents: {
        mousedown(view, event) {
          const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null
          // Clicking text at the image's exact offset may not change PM's text
          // selection; explicitly leave image context on that native action.
          if (!target?.closest('.office-word-inline-image')) clearWordImageSelection(view)
          return false
        },
        keydown(view, event) {
          if (!event.isComposing && event.keyCode !== 229 && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', 'Backspace', 'Delete', 'Escape'].includes(event.key)) clearWordImageSelection(view)
          return false
        },
      },
    },
    view(view) {
      const update = () => {
        const selected = wordSelectedImage(view.state)?.image.index
        for (const element of view.dom.querySelectorAll<HTMLElement>('.office-word-inline-image')) {
          const active = selected !== undefined && element.dataset.wordImageIndex === String(selected)
          if (!active || !view.editable) dragCleanup.get(element)?.()
          if (active) element.dataset.selected = 'true'
          else element.removeAttribute('data-selected')
        }
      }
      update(); return { update }
    },
  })
}
