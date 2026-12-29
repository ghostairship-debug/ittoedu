const media = 'img,svg,canvas,picture,video'
const action = 'button,a[href],input,[role="button"],[role="link"],[role="radio"],[role="checkbox"],[role="switch"],[aria-pressed],[onclick],[onpointerdown],[data-action],[data-act]'
type Listening = (element: Element) => boolean

function isControl(element: Element, listening?: Listening) {
  return element.matches(action) || !!(element as HTMLElement).onclick || !!listening?.(element)
}

/** A picture and the transparent hit areas placed over it share one coordinate
 * system. Move their existing local frame, leaving the DOM, event handlers and
 * media queries intact. Picture content and colour still belong to the image. */
export function interactionFrame(element: Element, listening?: Listening): Element {
  const view = element.ownerDocument.defaultView
  if (!view || !element.matches(media)) return element
  const image = element.getBoundingClientRect()
  if (!image.width || !image.height) return element
  let branch = element
  for (let frame = branch.parentElement; frame; frame = frame.parentElement) {
    if (frame.matches('html,body,main,nav,header,footer,[role="navigation"]')) break
    if (frame.localName === 'picture' || view.getComputedStyle(frame).display === 'contents') {
      branch = frame
      continue
    }
    const rect = frame.getBoundingClientRect()
    if (!rect.width || !rect.height) break
    // A non-interactive effect canvas can intentionally exceed the button
    // that supplies its pointer coordinates (for glows and particle bursts).
    if (branch === element && element.localName === 'canvas' && frame.matches(action)
      && view.getComputedStyle(element).pointerEvents === 'none' && image.left <= rect.left && image.top <= rect.top
      && image.right >= rect.right && image.bottom >= rect.bottom) return frame
    if (Math.abs(rect.left - image.left) > 1 || Math.abs(rect.top - image.top) > 1
      || Math.abs(rect.right - image.right) > 1) break
    // The container of a baseline-aligned image includes room for descenders.
    if (Math.abs(rect.bottom - image.bottom) > 1) {
      const css = view.getComputedStyle(branch)
      const gap = (rect.bottom - image.bottom) * frame.clientHeight / rect.height
      if (!css.display.startsWith('inline') || css.verticalAlign !== 'baseline'
        || gap < 0 || gap > parseFloat(view.getComputedStyle(frame).fontSize)) break
    }
    if (frame.matches(action)) return frame
    // Do not promote an ordinary card, page layout or neighbouring controls.
    if ([...frame.childNodes].some(node => node.nodeType === 3 && node.nodeValue?.trim())) break
    let hotspots = false
    for (const layer of frame.children) {
      if (layer === branch) continue
      const css = view.getComputedStyle(layer)
      if (css.display === 'none') continue
      if (css.position !== 'absolute') return element
      const control = isControl(layer, listening) || layer.querySelector(action) || css.cursor === 'pointer'
        || listening && [...layer.querySelectorAll('*')].some(listening)
      if (control) {
        const area = layer.getBoundingClientRect()
        if (area.right <= rect.left || area.left >= rect.right || area.bottom <= rect.top || area.top >= rect.bottom)
          return element
        hotspots = true
      } else if (css.pointerEvents !== 'none' && !layer.matches('[aria-hidden="true"]')) return element
    }
    if (hotspots) return frame
    branch = frame
  }
  return element
}

/** Inspect only overlays belonging to this picture, preserving the event
 * owner even when it is transparent or has nested text and decorations. */
export function pictureControls(image: Element, listening?: Listening) {
  const hits: Element[] = []
  const view = image.ownerDocument.defaultView
  if (!view || image.localName === 'video') return hits
  const bounds = image.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return hits
  const frame = interactionFrame(image, listening)
  const visit = (element: Element) => {
    if (element.matches('defs,clipPath,mask,pattern,symbol,style,script')) return
    const css = view.getComputedStyle(element)
    if (css.display === 'none') return
    if (css.visibility === 'visible' && css.pointerEvents !== 'none' &&
      (isControl(element, listening) || element.matches('svg [tabindex]')
        || css.cursor === 'pointer' && view.getComputedStyle(element.parentElement!).cursor !== 'pointer')) {
      const rect = element.getBoundingClientRect()
      if (rect.width && rect.height && rect.left < bounds.right && rect.right > bounds.left &&
        rect.top < bounds.bottom && rect.bottom > bounds.top) {
        hits.push(element)
        return
      }
    }
    for (const child of element.children) visit(child)
  }
  if (image.localName === 'svg') for (const child of image.children) visit(child)
  if (frame !== image || !image.matches(media) && view.getComputedStyle(image).backgroundImage.includes('url(')) {
    for (const layer of frame.children) {
      if (!layer.contains(image) && view.getComputedStyle(layer).position === 'absolute') visit(layer)
    }
  }
  return hits
}
