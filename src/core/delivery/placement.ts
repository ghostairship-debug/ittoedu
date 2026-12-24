import { bindImageGesture, placementPlayer } from '../../shared/workbench/glxPlacementAction'

export const gestureEvidence = `function gestureEvidence(event, site) {
  if (!event || !(event instanceof Event) || !event.isTrusted) return
  const input = event.pointerType || (event.type.startsWith('key') || event.type === 'click' && !event.detail ? 'keyboard'
    : event.type.startsWith('touch') ? 'touch' : event instanceof MouseEvent ? 'mouse' : '')
  if (!input) return
  const owner = site?.element ?? event.target?.closest?.('[data-glx-trigger]') ?? event.currentTarget
  const origin = owner?.getAttribute?.('data-glx-trigger')
  const id = owner?.id || event.target?.id
  return { input, trigger: site?.trigger ?? event.type, branch: site?.branch, action: site?.action, dropTarget: site?.dropTarget,
    sourceSlot: origin != null ? Number(origin) : undefined, selector: id ? '#' + CSS.escape(id) : undefined }
}`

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
    if (event.defaultPrevented || event.button || !node.closest || doc.getSelection()?.isCollapsed === false) return
    // The reader page also carries data-state and data-camera. Only controls
    // inside the clicked placement can own the event instead of this action.
    const control = node.closest('a,button,input,label,select,textarea,summary,audio,[role=button],[role=link],[onclick],[contenteditable],[data-slide],[data-jump],[data-camera],[data-state]')
    if (control && surface.contains(control)) return
    const video = node.closest('video')
    if (video && (!media || event.offsetY >= video.clientHeight - 60)) return
    event.preventDefault()
    activate(event)
  })
}`

/** Preview frames report the gesture only. The host resolves the current placement. */
export function previewPlacement(media: boolean, nested: boolean) {
  return `;(() => {
    ${listen}
    ${gestureEvidence}
    const send = evidence => parent.postMessage({type:'glx.navigate',placement:true,...evidence},'*')
    listen(document,event => send(gestureEvidence(event)),${media})
    ${nested ? `addEventListener('message', event => {
      if (event.data?.type !== 'glx.office.click') return
      const frame = [...document.querySelectorAll('iframe[srcdoc]')].find(f => f.contentWindow === event.source)
      if (frame?.getClientRects().length) send(event.data.evidence)
    })` : ''}
  })();`
}

// Nested slides and sheet previews have opaque origins in the editor.
export const officeChildClick = `(${listen})(document, event => parent.postMessage({
  type:'glx.office.click',evidence:(${gestureEvidence})(event)
},'*'),false)`

export function readerPlacements(gestures: boolean) {
  return `
    const player = (${placementPlayer.toString()})()
    ${gestures ? `const bindGesture = (${bindImageGesture.toString()})` : ''}
    ${listen}
    function bindPlacement(block, root) {
      const click = JSON.parse(block.dataset.placement)
      const activate = () => player.runPlacementClick(block, click, goToTarget)
      ${gestures ? 'if (click.trigger) return bindGesture(block,click,activate)' : ''}
      listen(root, activate, root === block)
      const children = new WeakSet()
      function bindChild(child) {
        if (!child.matches?.('iframe[srcdoc]') || !child.contentDocument || children.has(child.contentDocument)) return
        children.add(child.contentDocument)
        listen(child.contentDocument, activate, false)
      }
      root.addEventListener('load', event => bindChild(event.target), true)
      for (const child of root.querySelectorAll('iframe[srcdoc]')) bindChild(child)
    }
    for (const block of document.querySelectorAll('[data-placement]')) {
      if (!block.querySelector('template[data-frame],iframe')) bindPlacement(block,block)
    }`
}
