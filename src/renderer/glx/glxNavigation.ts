import type { ProjectData } from '../../core/v2/guolingProject'

/** Authored jumps and relative navigation are identical in preview and observation. */
export function resolveGlxNavigation({ manifest, deck, canvas }: ProjectData, pageId: string,
  stateId: string | null | undefined, command: { pageId?: string; step?: number; when?: unknown; stateId?: string; cameraId?: string; restart?: boolean }) {
  const index = deck.pages.findIndex(page => page.id === pageId)
  if (index < 0) return
  if (command.when !== undefined) {
    const current = canvas.states.find(s => s.pageId === pageId && (stateId === undefined ? s.initial : s.id === stateId))
    if (!current || !Array.isArray(command.when) || !command.when.includes(current.id)) return
  }
  if (command.restart === true) {
    const entry = deck.pages.find(page => page.path === manifest.entry) ?? deck.pages[0]
    return { pageId: entry.id, reset: true, restart: true }
  }
  const next = command.step === -1 || command.step === 1 ? deck.pages[index + command.step]
    : deck.pages.find(page => page.id === command.pageId)
  const state = canvas.states.find(s => s.id === command.stateId)
  const camera = canvas.cameras.find(c => c.id === command.cameraId)
  const id = next?.id ?? state?.pageId ?? camera?.pageId
  if (!id) return
  return { pageId: id, reset: !!next || id !== pageId, stateId: state?.pageId === id ? state.id : undefined,
    cameraId: camera?.pageId === id ? camera.id : undefined }
}
