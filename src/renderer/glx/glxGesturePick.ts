import { blankHit, canWriteFrame, inlinePlacement, requestInlineHit } from './glxInlineTarget'
import type { EditorHit } from './glxSourceEditing'

// This is an editor pick, not a product click. The target frame must belong
// to the same placement as the source. A second copy can have a different DOM.
export function pickGestureTarget(frame: HTMLIFrameElement | null | undefined, revision: number | undefined,
  accept: (hit: EditorHit) => void, onError: (message: string) => void) {
  const viewport = frame?.closest<HTMLElement>('.glx-surface-viewport')
  if (!frame || !viewport || !canWriteFrame(frame) || revision === undefined)
    throw new Error('当前原件还在刷新，请稍后再选。')
  const picker = new AbortController(), { signal } = picker
  const block = frame.closest<HTMLElement>('[data-block-id]')?.dataset.blockId
  viewport.classList.add('glx-picking-gesture')
  signal.addEventListener('abort', () => viewport.classList.remove('glx-picking-gesture'), { once: true })
  let waiting = false
  viewport.addEventListener('pointerdown', event => {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (waiting || event.button !== 0 || !(event.target instanceof Element)) return
    const id = event.target.closest<HTMLElement>('[data-block-id]')?.dataset.blockId
    const owner = block === id && inlinePlacement(viewport, id, event, frame.title, '', revision)
    if (!owner || owner.frame !== frame || !canWriteFrame(frame)) {
      onError('请在同一原件内选择目标。跨页或跨放置可改选页面、镜头或出口。')
      return
    }
    waiting = true
    void requestInlineHit(owner, signal, undefined, true).then(hit => {
      if (signal.aborted) return
      if (!hit || blankHit(frame, hit)) { onError('未选到对象，请直接点文字、图片或控件。'); return }
      accept(hit)
    }).catch(error => {
      if (!signal.aborted) onError(error instanceof Error ? error.message : '画面已改变，请重新选择。')
    }).finally(() => { waiting = false })
  }, { capture: true, signal })
  return () => picker.abort()
}

export function pickGesturePage(frame: HTMLElement | null | undefined, accept:(pageId:string)=>void) {
  const rail = frame?.closest('.glx-workspace')?.querySelector<HTMLElement>('.glx-pages-slot:not([hidden])')
  if (!rail?.querySelector('.glx-rail-page[data-page-id]')) throw new Error('请展开页带，或从列表选择目标页。')
  const picker = new AbortController()
  rail.classList.add('glx-picking-gesture')
  rail.addEventListener('click', event => {
    const id = event.target instanceof Element && event.target.closest<HTMLElement>('.glx-rail-page')?.dataset.pageId
    if (!id) return
    event.preventDefault()
    event.stopImmediatePropagation()
    accept(id)
  }, { capture:true, signal:picker.signal })
  return () => { picker.abort(); rail.classList.remove('glx-picking-gesture') }
}
