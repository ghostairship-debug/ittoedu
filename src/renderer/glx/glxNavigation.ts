import { entryPage, type ProjectData } from '../../core/v2/guolingProject'

type NavigationCommand = {
  pageId?: string; step?: number; when?: unknown; stateId?: string; cameraId?: string; restart?: boolean; outlet?: string
}

/** Authored jumps and relative navigation are identical in preview and observation. */
export function resolveGlxNavigation(project: ProjectData, pageId: string,
  stateId: string | null | undefined, command: NavigationCommand, blockId?: string) {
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
    const source = blockId === undefined ? deck.pages[index] : canvas.blocks.find(b => b.pageId === pageId && b.id === blockId)
    const target = source?.outlets?.find(o => o.id === outlet)
    if (!target) return
    command = target.cameraId ? { cameraId: target.cameraId } : { pageId: target.pageId }
  }
  if (command.restart === true) return { pageId: entryPage(project).id, reset: true, restart: true }
  const next = command.step === -1 || command.step === 1 ? deck.pages[index + command.step]
    : deck.pages.find(page => page.id === command.pageId)
  const state = canvas.states.find(s => s.id === command.stateId)
  const camera = canvas.cameras.find(c => c.id === command.cameraId)
  if (outlet !== undefined && camera?.blockId) {
    const visible = stateFor(camera.pageId)?.visibleBlockIds
    if (visible && !visible.includes(camera.blockId)) return
  }
  const id = next?.id ?? state?.pageId ?? camera?.pageId
  if (!id) return
  return { pageId: id, reset: !!next || id !== pageId, stateId: state?.pageId === id ? state.id : undefined,
    cameraId: camera?.pageId === id ? camera.id : undefined }
}
