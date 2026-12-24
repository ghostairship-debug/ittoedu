import { blockOnPage, blockVisibleForReader, entryPage, initialCamera, type ProjectData } from '../../core/v2/guolingProject'
import { glxJourney } from '../../shared/workbench/glxJourney'
import { glxVariables } from '../../shared/workbench/glxVariables'

type NavigationCommand = {
  pageId?: string; step?: number; when?: unknown; stateId?: string; cameraId?: string; restart?: boolean; outlet?: string; back?: boolean
}
type Destination = { pageId: string; reset: boolean; stateId?: string; cameraId?: string; restart?: boolean }

/** Authored jumps and relative navigation are identical in preview and observation. */
export function resolveGlxNavigation(project: ProjectData, pageId: string,
  stateId: string | null | undefined, command: NavigationCommand, blockId?: string,
  returnTo?: () => Destination | undefined): Destination | undefined {
  const { deck, canvas } = project
  const index = deck.pages.findIndex(page => page.id === pageId)
  if (index < 0) return
  const stateFor = (id: string) => canvas.states.find(s => s.pageId === id &&
    (id === pageId && stateId !== undefined ? s.id === stateId : s.initial))
  if (command.when !== undefined) {
    const current = stateFor(pageId)
    if (!current || !Array.isArray(command.when) || !command.when.includes(current.id)) return
  }
  const outlet = command.outlet
  if (outlet !== undefined) {
    // The sender's placement comes from the hosting frame, never the authored message.
    const source = blockId === undefined ? deck.pages[index] : canvas.blocks.find(b => b.id === blockId && blockOnPage(b, pageId))
    const target = source?.outlets?.find(o => o.id === outlet)
    if (!target || target.disabled) return
    command = target.back ? { back: true } : target.cameraId ? { cameraId: target.cameraId }
      : target.stateId ? { stateId: target.stateId } : { pageId: target.pageId }
  }
  if (command.back === true) return returnTo?.()
  if (command.restart === true) return { pageId: entryPage(project).id, reset: true, restart: true }
  const next = command.step === -1 || command.step === 1 ? deck.pages[index + command.step]
    : deck.pages.find(page => page.id === command.pageId)
  const state = canvas.states.find(s => s.id === command.stateId)
  const camera = canvas.cameras.find(c => c.id === command.cameraId)
  if (camera?.blockId) {
    const target = canvas.blocks.find(b => b.id === camera.blockId && blockOnPage(b, camera.pageId))
    if (!target || !blockVisibleForReader(target, stateFor(camera.pageId))) return
  }
  const id = next?.id ?? state?.pageId ?? camera?.pageId
  if (!id) return
  const cameraId = camera?.pageId === id ? camera.id : undefined
  // A placement names both the page and the camera. Focusing the current page
  // must keep its live state, just like reader.camera() and a named outlet.
  return { pageId: id, reset: id !== pageId || !!next && !cameraId && !state, stateId: state?.pageId === id ? state.id : undefined, cameraId }
}

/** One journey per trial, independent of page order and manual editor navigation. */
export function createGlxHistory(defaults?: ProjectData['deck']['variables']) {
  const variables = glxVariables(defaults)
  const history = glxJourney(variables)
  function variable(event: MessageEvent) {
    const port = event.ports[0]
    if (!port) return
    const { method, args } = event.data
    const api = variables.api
    if (typeof method === 'string' && Object.hasOwn(api,method) && Array.isArray(args))
      port.postMessage(Reflect.apply(api[method as keyof typeof api], null, args))
    else port.postMessage(false)
    port.close()
  }
  // A manual turn checks the same conditions as an authored jump. It must
  // not push a history entry before the destination program accepts it.
  function leaving(project: ProjectData, pageId: string, stateId: string | null | undefined) {
    const state = project.canvas.states.find(s => s.pageId === pageId && (stateId === undefined ? s.initial : s.id === stateId))
    if (state) history.visited.add(state.id)
    function blocked(id:string) {
      return id === pageId ? undefined : history.blocked(project.deck.pages.find(p => p.id === id)?.requires,pageId)
    }
    return { state, blocked }
  }
  function resolve(project: ProjectData, pageId: string, stateId: string | null | undefined, cameraId: string | undefined,
    command: NavigationCommand, blockId?: string, report?: (message: string) => void,
    defer?: (finish: (ok: boolean) => void) => void): Destination | undefined {
    const { canvas, deck } = project
    const { state, blocked } = leaving(project, pageId, stateId)
    const current = { pageId, cameraId: cameraId ?? initialCamera(project, pageId, state ?? null)?.id ?? '', stateId: state?.id }
    let returning = false
    const target = resolveGlxNavigation(project, pageId, stateId, command, blockId, () => {
      returning = true
      let reason:string | undefined
      const prior = history.back(current, visit => deck.pages.some(p => p.id === visit.pageId), visit => {
        reason = blocked(visit.pageId)
        return !reason
      })
      if (!prior) {
        report?.(reason ?? '没有可返回的来处。请从作品的实际入口试走一次。')
        return
      }
      defer?.(ok => { if (!ok) history.move(prior, current) })
      const scene = canvas.states.find(s => s.pageId === prior.pageId && s.id === prior.stateId)
      const camera = canvas.cameras.find(c => c.pageId === prior.pageId && c.id === prior.cameraId)
      const block = camera?.blockId && canvas.blocks.find(b => b.id === camera.blockId)
      return { pageId: prior.pageId, reset: true, stateId: scene?.id,
        cameraId: camera && (!block || blockVisibleForReader(block, scene)) ? camera.id : '' }
    })
    if (!target || returning) return target
    if (target.restart) history.clear()
    else {
      const message = blocked(target.pageId)
      if (message) { report?.(message); return }
      const nextState = target.stateId ? canvas.states.find(s => s.id === target.stateId) : undefined
      const nextCamera = target.cameraId ?? (target.reset ? initialCamera(project, target.pageId, nextState)?.id ?? '' : current.cameraId)
      const next = { pageId: target.pageId, cameraId: nextCamera }
      if (defer) defer(ok => { if (ok) history.move(current, next) })
      else history.move(current, next)
    }
    return target
  }
  return { resolve, clear: history.clear, variable, leaving }
}
