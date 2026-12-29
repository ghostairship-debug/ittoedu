import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import type { MediaBlobRef } from '../../shared/workbench/document'
import type { GlxDocumentScope } from '../../shared/workbench/glxDesktop'
import { trackGain } from '../../shared/html/v2/glxMediaMix'

type Props = GlxDocumentScope & {
  path: string; pageId: string; blockId?: string; project: ProjectData; media?: MediaBlobRef
  owner: boolean; playing: boolean; onError(message: string): void
}
type File = ProjectData['files'][string] | undefined
type Player = {
  path: string; source: string; mediaId: string; original: File; captions: File; global: boolean
  clock?: number
  track?: string; audible?: boolean; gain?: number; muted?: boolean
  slot?: HTMLDivElement; frame?: HTMLIFrameElement; playing: boolean
  pending?: string; onError: Props['onError']
}

export function isGlxMedia(project: ProjectData, path: string) {
  return !!project.manifest.media?.includes(path) ||
    project.files[path] instanceof Uint8Array && /^(audio|video)\//.test(fileResourceMime(path))
}

// Replacing a video with audio keeps the original placement for undo. As in
// renderMedia, use ordinary audio controls while that placement is audio.
export function glxVideoTimeline(block?: ProjectData['canvas']['blocks'][number]) {
  return block && !fileResourceMime(block.path).startsWith('audio/') ? block.media?.timeline : undefined
}

function sameFile(a: File, b: File) {
  return a === b || a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length &&
    a.every((byte, i) => byte === b[i])
}

function control(player: Player, playing: boolean, seek?: number) {
  player.playing = playing
  if (!playing) player.audible = false
  if (!player.frame) return
  player.frame.inert = !playing
  player.frame.contentWindow?.postMessage({ type: 'glx.media.control', playing, seek, gain:player.gain, muted:player.muted }, '*')
}

/** A shelf belongs to one desktop document run. Only a visible placement
 * can request a URL. A global placement moves its actual browsing context
 * between React-owned slots; it does not replay the user's play gesture. */
function createShelf() {
  const players = new Map<string, Player>()
  let mix: ProjectData['deck']['mix']
  function balance() {
    const speaking = [...players.values()].some(p => p.track === 'voice' && p.playing && p.audible)
    for (const p of players.values()) {
      const gain = trackGain(mix ?? {}, p.track === 'background', speaking)
      const muted = !!mix?.muted
      if (p.gain === gain && p.muted === muted) continue
      p.gain = gain
      p.muted = muted
      p.frame?.contentWindow?.postMessage({ type:'glx.media.mix', gain, muted }, '*')
    }
  }
  const parking = { current: null as HTMLDivElement | null }
  function discard(id: string) {
    players.get(id)?.frame?.remove()
    players.delete(id)
    balance()
  }
  function leave(id: string, slot: HTMLDivElement, unmount: boolean) {
    const player = players.get(id)
    if (player?.slot !== slot) return
    if (!player.global) {
      if (unmount) discard(id)
      else if (player.playing) { control(player, false); balance() }
      return
    }
    player.slot = undefined
    player.pending = undefined
    if (player.frame && parking.current?.isConnected) parking.current.moveBefore(player.frame, null)
    // A neighbouring eligible page takes ownership in this same commit.
    queueMicrotask(() => {
      if (!player.slot && players.get(id) === player && player.playing) { control(player, false); balance() }
    })
  }
  function show(id: string, slot: HTMLDivElement, props: Props) {
    const { documentId, epoch, baseRevision, pageId, blockId, path, project, playing, media, onError } = props
    if (!props.owner) return leave(id, slot, false)
    const block = blockId ? project.canvas.blocks.find(b => b.id === blockId) : undefined
    const original = media ? undefined : project.files[path]
    const captions = block?.captions ? project.files[block.captions] : undefined
    const mediaId = JSON.stringify([media?.storageRef, media?.digest, media?.size, media?.mime])
    const source = JSON.stringify([block?.clip, block?.media, !!block?.onClick && !block.onClick.disabled && !block.onClick.trigger])
    let player = players.get(id)
    const sameOriginal = player && player.path === path && player.mediaId === mediaId && sameFile(original, player.original)
    if (!player || !sameOriginal || player.source !== source || !sameFile(captions, player.captions)) {
      // Replaying a saved seek on a poster would immediately hide it.
      const prior = sameOriginal && !block?.media?.poster ? player?.clock : undefined
      const ranges = glxVideoTimeline(block)?.segments ?? [block?.clip]
      const clock = prior !== undefined && ranges.some(part => prior >= (part?.start ?? 0) && prior < (part?.end ?? Infinity))
        ? prior : undefined
      discard(id)
      player = { path, source, mediaId, clock, original, captions, global: false, playing, onError, track:block?.media?.track }
      players.set(id, player)
      mix = project.deck?.mix
      balance()
    }
    player.slot = slot
    player.global = !!block?.global
    player.onError = onError
    if (player.frame) {
      if (player.frame.parentElement !== slot) slot.moveBefore(player.frame, null)
      if (player.playing !== playing) { control(player, playing); balance() }
      return
    }
    player.playing = playing
    const request = JSON.stringify([pageId, baseRevision])
    if (player.pending === request) return
    player.pending = request
    const current = player
    const resume = current.clock
    const accepted = () => players.get(id) === current && current.slot === slot &&
      current.pending === request && slot.isConnected
    void window.desktopAPI!.glx!({ type: 'preview', documentId, epoch, baseRevision, pageId, blockId, path, editing: false })
      .then(url => {
        if (!accepted()) return
        const frame = document.createElement('iframe')
        current.frame = frame
        frame.title = path
        frame.className = 'glx-frame'
        frame.setAttribute('sandbox', 'allow-scripts')
        frame.allow = 'autoplay'
        frame.inert = !current.playing
        frame.onload = () => control(current, current.playing, resume)
        frame.src = url
        slot.replaceChildren(frame)
      }, error => {
        if (accepted()) slot.textContent = error instanceof Error ? error.message : String(error)
      })
  }
  function prune(project: ProjectData) {
    mix = project.deck?.mix
    balance()
    for (const [id, player] of players) {
      if (player.slot) continue
      const block = project.canvas.blocks.find(b => b.id === id)
      if (!block?.global || block.path !== player.path) discard(id)
    }
  }
  function notify(event: MessageEvent) {
    const type = event.data?.type
    if (type !== 'glx.edit.mediaBlocked' && type !== 'glx.media.metadata') return
    for (const player of players.values()) {
      if (!player.frame || player.frame.contentWindow !== event.source) continue
      if (type === 'glx.media.metadata' && Number.isFinite(event.data.currentTime)) player.clock = event.data.currentTime
      if (type === 'glx.media.metadata' && player.track === 'voice' && player.audible !== !!event.data.audible) {
        player.audible = !!event.data.audible
        balance()
      }
      if (type === 'glx.edit.mediaBlocked' && player.playing)
        player.onError('媒体未能自动继续，请在画面中手动播放。')
    }
  }
  return { parking, show, leave, prune, notify }
}

const Shelf = createContext<ReturnType<typeof createShelf> | null>(null)

export function GlxMediaShelf({ project, children }: { project: ProjectData; children: ReactNode }) {
  const [shelf] = useState(createShelf)
  useLayoutEffect(() => { shelf.prune(project) }, [shelf, project])
  useLayoutEffect(() => {
    window.addEventListener('message', shelf.notify)
    return () => window.removeEventListener('message', shelf.notify)
  }, [shelf])
  return <Shelf.Provider value={shelf}>
    <div ref={shelf.parking} hidden />
    {children}
  </Shelf.Provider>
}

export function GlxMediaSlot(props: Props) {
  const shelf = useContext(Shelf)!
  const slot = useRef<HTMLDivElement>(null)
  const id = props.blockId ?? 'page/' + props.pageId
  useLayoutEffect(() => {
    const node = slot.current!
    return () => shelf.leave(id, node, true)
  }, [shelf, id])
  useLayoutEffect(() => { shelf.show(id, slot.current!, props) })
  return <div ref={slot} className="glx-media-slot" style={{ width: '100%', height: '100%' }} />
}
