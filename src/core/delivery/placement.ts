import { placementPlayer } from '../../shared/workbench/glxPlacementAction'

// Office preserves internal links, slide controls, selection and editing.
// A media placement keeps its native control strip, including in scaled views.
const listen = `function listen(root, activate, media) {
  const doc = root.ownerDocument || root
  const surface = root === doc ? doc.documentElement : root
  surface.style.cursor = 'pointer'
  if (media) {
    const audio = root.querySelector('audio')
    if (audio) {
      audio.style.height = 'min(54px,100%)'
      audio.style.position = 'absolute'
      audio.style.bottom = '0'
      audio.style.cursor = 'auto'
    }
  }
  root.addEventListener('click', event => {
    const node = event.target
    if (event.defaultPrevented || event.button || !node.closest ||
        node.closest('a,button,input,label,select,textarea,summary,audio,[role=button],[role=link],[onclick],[contenteditable],[data-slide],[data-jump],[data-camera],[data-state]') ||
        doc.getSelection()?.isCollapsed === false) return
    const video = node.closest('video')
    if (video && (!media || event.offsetY >= video.clientHeight - 60)) return
    event.preventDefault()
    activate()
  })
}`

/** Preview frames report the gesture only. The host resolves the current placement. */
export function previewPlacement(media: boolean, nested: boolean) {
  const send = `() => parent.postMessage({type:'glx.navigate',placement:true},'*')`
  return `;(() => {
    ${listen}
    const send = ${send}
    listen(document,send,${media})
    ${nested ? `addEventListener('message', event => {
      if (event.data?.type !== 'glx.office.click') return
      const frame = [...document.querySelectorAll('iframe[srcdoc]')].find(f => f.contentWindow === event.source)
      if (frame?.getClientRects().length) send()
    })` : ''}
  })();`
}

// Nested slides and sheet previews have opaque origins in the editor.
export const officeChildClick = `(${listen})(document, () => parent.postMessage({type:'glx.office.click'},'*'),false)`

export function readerPlacements() {
  return `
    const player = (${placementPlayer.toString()})()
    ${listen}
    function bindPlacement(block, root) {
      const click = JSON.parse(block.dataset.placement)
      const activate = () => player.runPlacementClick(block, click, goToTarget)
      listen(root, activate, root === block)
      for (const child of root.querySelectorAll('iframe[srcdoc]')) {
        if (child.contentDocument) listen(child.contentDocument, activate, false)
      }
    }
    for (const block of document.querySelectorAll('[data-placement]')) {
      if (!block.querySelector('iframe')) bindPlacement(block,block)
    }`
}
