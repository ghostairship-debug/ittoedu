import type { Editor } from '@web-ppt/edit-core'

// SDK edit IDs aren't OOXML IDs. Resolve only shapes that belong to this slide.
const views = new WeakMap<HTMLElement, (id: string) => string | undefined>()
export function registerRegionShapes(surface: HTMLElement | null, editor: () => Editor | undefined, slide: () => string | undefined) {
  if (!surface) return
  const resolve = (id: string) => {
    const doc = editor()?.doc, page = slide()
    if (!page || !doc) return
    const meta = doc.elements[id]?.meta, part = doc.slides[page]?.origin?.part
    if (part && meta?.origin?.part === part && !meta.inherited && meta.origin.spid != null) return String(meta.origin.spid)
  }
  views.set(surface, resolve)
  return () => { if (views.get(surface) === resolve) views.delete(surface) }
}

export function regionShapeId(element: Element, id: string) {
  const surface = element.closest<HTMLElement>('.pptx-editor__surface')
  return surface ? views.get(surface)?.(id) : undefined
}
