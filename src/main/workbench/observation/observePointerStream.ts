import type { PreviewPointerTrace } from '../../../shared/workbench/htmlPreview'
import { sameHtmlPreviewDocumentUrl } from './HtmlActionPageScript'

// Runs in the trial's isolated world until its document closes. Only the latest
// primary touch is kept. The generated click can have isPrimary=false.
function listen() {
  let pointerId: number | undefined, released: EventTarget | undefined
  let last: PreviewPointerTrace | undefined
  const onPointer = (event: Event) => {
    if (!(event instanceof PointerEvent) || !event.isTrusted) return
    const target = event.composedPath()[0]
    const on = () => target instanceof Element ? target.localName + (target.id ? '#' + target.id.slice(0, 64) : '') : ''
    const at = (): [number, number] => [Math.round(event.clientX), Math.round(event.clientY)]
    if (event.type === 'pointerdown') {
      if (event.pointerType !== 'touch' || !event.isPrimary) return
      pointerId = event.pointerId
      last = { down: { on: on(), at: at() }, moves: 0 }
      released = undefined
      return
    }
    if (!last || last.cancelled || event.pointerId !== pointerId) return
    if (last.up) {
      if (event.type === 'click' && released !== target) last.clickOnOtherTarget = on()
      return
    }
    if (event.type === 'pointermove') last.moves++
    if (event.type === 'pointerup' && target) {
      last.up = { on: on(), at: at() }
      released = target
    }
    if (event.type === 'pointercancel') last.cancelled = true
  }
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click'])
    window.addEventListener(type, onPointer, { capture: true, passive: true })
  return () => last
}

export async function observePointerStream(transport: Electron.Debugger, url: string) {
  const { frameTree } = await transport.sendCommand('Page.getFrameTree')
  if (!sameHtmlPreviewDocumentUrl(frameTree.frame.url, url)) return
  const { executionContextId } = await transport.sendCommand('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id, worldName: 'workbench-pointer-observation',
  })
  const { result: { objectId } } = await transport.sendCommand('Runtime.evaluate', {
    expression: '(' + listen.toString() + ')()', contextId: executionContextId,
  })
  if (!objectId) return
  return async (): Promise<PreviewPointerTrace | undefined> => {
    const { result } = await transport.sendCommand('Runtime.callFunctionOn', {
      objectId, functionDeclaration: 'function () { return this() }', returnByValue: true,
    })
    return result.value
  }
}
