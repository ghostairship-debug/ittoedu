/** The visible artwork may be a window onto a much larger sprite. Moving the
 * sheet inside that window changes the crop. Keep the crop and its contents
 * together. Serialized in the HTML and GLX preview realms. */
export function imageFrame(el: Element): { frame: HTMLElement; kind: '图片' | '背景图片' | 'CSS 图形' } | undefined {
  const view = el.ownerDocument.defaultView
  if (!view || !(el instanceof view.HTMLElement)) return
  const box = /^(div|span|i|b|figure|picture|em|strong|section|aside|li)$/
  const item = el.childElementCount === 1 ? el.firstElementChild : el
  if (!(item instanceof view.HTMLElement)) return
  let kind: '图片' | '背景图片' | 'CSS 图形' = '图片'
  if (item.localName !== 'img') {
    if (!box.test(item.localName) || item.childElementCount || item.textContent?.trim()) return
    const css = view.getComputedStyle(item)
    if ((!css.backgroundImage || css.backgroundImage === 'none') && (!css.backgroundColor || css.backgroundColor === 'transparent' ||
      /^rgba\(.*?,\s*0\)$/.test(css.backgroundColor))) return
    kind = css.backgroundImage?.includes('url(') ? '背景图片' : 'CSS 图形'
  }
  const parent = item.parentElement
  if (parent && box.test(parent.localName) && parent.childElementCount === 1 && !parent.textContent?.trim()) {
    const css = view.getComputedStyle(parent)
    const clipX = ['hidden', 'clip'].includes(css.overflowX), clipY = ['hidden', 'clip'].includes(css.overflowY)
    if (clipX || clipY) {
      const image = item.getBoundingClientRect(), frame = parent.getBoundingClientRect()
      if (clipX && image.width > frame.width || clipY && image.height > frame.height) return { frame: parent, kind }
    }
  }
  if (item === el) return { frame: el, kind }
}
