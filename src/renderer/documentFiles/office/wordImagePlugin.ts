import { Plugin, PluginKey, TextSelection, type EditorState } from 'prosemirror-state'
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view'
import type { DocxInlineImage } from '../../../shared/workbench/docxAdvancedEditing'
import { wordParagraphs } from './wordEditorModel'

type ImagePosition = { pos: number; image: DocxInlineImage }
type ImageState = { images: ImagePosition[]; decorations: DecorationSet }
const key = new PluginKey<ImageState>('word-inline-images')
const dragCleanup = new WeakMap<Node, () => void>()
export type WordImageActions = { select?(index: number): void; resize?(image: number, width: number, height: number): Promise<boolean>; editable?(): boolean }
export function wordImagePosition(state: EditorState, image: number) { return key.getState(state)?.images.find(item => item.image.index === image)?.pos }

function imageWidget(view: EditorView, getPos: () => number | undefined, image: DocxInlineImage, actions: WordImageActions) {
  const wrapper = document.createElement('span'), picture = document.createElement('img'), handle = document.createElement('button')
  wrapper.className = 'office-word-inline-image'; wrapper.contentEditable = 'false'; wrapper.dataset.wordImageIndex = String(image.index)
  picture.src = image.dataUrl; picture.alt = image.alt ?? image.name; picture.draggable = false; picture.style.width = `${image.width}mm`; picture.style.height = `${image.height}mm`
  handle.type = 'button'; handle.className = 'office-word-image-resize-handle'; handle.setAttribute('aria-label', `拖动调整图片大小：${image.name}`); handle.title = '拖动角点等比例调整图片大小'
  wrapper.append(picture, handle)
  const select = () => {
    for (const element of view.dom.querySelectorAll('.office-word-inline-image[data-selected]')) element.removeAttribute('data-selected')
    wrapper.dataset.selected = 'true'; actions.select?.(image.index)
    const position = getPos()
    if (position !== undefined) { view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position))); view.focus() }
  }
  picture.addEventListener('mousedown', event => { event.preventDefault(); select() })
  handle.addEventListener('pointerdown', event => {
    if (actions.editable?.() === false || !actions.resize) return
    event.preventDefault(); event.stopPropagation(); select()
    const rectangle = picture.getBoundingClientRect(), startX = event.clientX, startY = event.clientY, pointerId = event.pointerId
    let width = image.width, height = image.height
    const restore = () => { picture.style.width = `${image.width}mm`; picture.style.height = `${image.height}mm` }
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return
      const dx = next.clientX - startX, dy = next.clientY - startY
      const scale = Math.max(1 / Math.min(image.width, image.height), Math.min(558.8 / Math.max(image.width, image.height), 1 + (Math.abs(dx) >= Math.abs(dy) ? dx / Math.max(1, rectangle.width) : dy / Math.max(1, rectangle.height))))
      width = Math.round(image.width * scale * 100) / 100; height = Math.round(image.height * scale * 100) / 100
      picture.style.width = `${width}mm`; picture.style.height = `${height}mm`
    }
    const cleanup = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', finish); window.removeEventListener('pointercancel', cancel); dragCleanup.delete(wrapper) }
    const finish = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return
      cleanup()
      if (width === image.width && height === image.height) { restore(); return }
      void actions.resize!(image.index, width, height).then(applied => { if (!applied) restore() }, restore)
    }
    const cancel = (next: PointerEvent) => { if (next.pointerId === pointerId) { cleanup(); restore() } }
    dragCleanup.set(wrapper, () => { cleanup(); restore() })
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', finish); window.addEventListener('pointercancel', cancel)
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
    const key = `${image.index}:${image.width}:${image.height}:${image.dataUrl.length}:${(first >>> 0).toString(36)}:${(second >>> 0).toString(36)}`
    imageKeys.set(image, key); return key
  }
  const build = (doc: Parameters<typeof wordParagraphs>[0], images: ImagePosition[]): ImageState => ({ images,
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
      apply: (transaction, previous) => transaction.docChanged ? build(transaction.doc, previous.images.map(item => {
        let pos = item.pos
        for (const map of transaction.mapping.maps) {
          let atStart = false
          map.forEach(start => { if (pos === start) atStart = true })
          // OOXML insertion at a drawing's text offset comes after that drawing;
          // replacement starting before it leaves the drawing after inserted text.
          pos = map.map(pos, atStart ? -1 : 1)
        }
        return { ...item, pos: Math.min(transaction.doc.content.size, pos) }
      })) : previous,
    },
    props: { decorations: state => key.getState(state)?.decorations },
  })
}
