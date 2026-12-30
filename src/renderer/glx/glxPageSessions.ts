import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { Visit } from '../../shared/workbench/glxJourney'

type Page = ProjectData['deck']['pages'][number]
type View = NonNullable<Page['view']>

export const sessionKey = (page: Page) => page.view
  ? JSON.stringify([page.view.group, page.path]) : JSON.stringify([page.id])

// Retain one browsing context per *visited* document, even when a different
// page is inserted between two of its views. Keep DOM order independent of
// deck order: moving a live iframe to another sibling position reloads it.
export function usePageSessions(pages: Page[] | undefined, current: Page | undefined,
  keep: Page | undefined, presenting: string[], epoch: string | undefined, run: number) {
  const previous = useRef<{ epoch?: string; run: number; ids: string[] } | undefined>(undefined)
  const sessions = new Map<string, Page>()
  const last = previous.current
  if (pages && current) {
    const wanted = new Set([current.id, keep?.id, ...presenting])
    if (last && last.epoch === epoch && last.run === run) {
      const available = new Map(pages.map(page => [page.id, page]))
      for (const id of last.ids) {
        const p = available.get(id)
        if (p && (p.view || wanted.has(id))) sessions.set(sessionKey(p), p)
      }
    }
    for (const page of pages) if (wanted.has(page.id) && !sessions.has(sessionKey(page)))
      sessions.set(sessionKey(page), page)
    sessions.set(sessionKey(current), current)
  }
  useLayoutEffect(() => {
    previous.current = { epoch, run, ids: Array.from(sessions.values(), page => page.id) }
  })
  return Array.from(sessions.values())
}

export type PageTurn = { follow?: boolean; relative?: 1 | -1; finish?(ok: boolean): void }
export type PageVisit = PageTurn & { id: string; from?: Visit }
export type SharedPage = {
  view: View
  visit?: PageVisit
  changed(index: number, relative?: 1 | -1): void
  refused(index?: number): void
}

/** A direct menu choice follows the program. Relative turns follow the
 * authored deck order, which can include other originals and repeated views. */
export function pageFromView(pages: Page[], current: Page, index: number, relative?: 1 | -1) {
  if (!current.view || !Number.isSafeInteger(index) || index < 0) return
  const next = (relative === 1 || relative === -1) && pages[pages.indexOf(current) + relative]
  if (next && sessionKey(next) !== sessionKey(current)) return next
  const same = (p: Page) => p.view?.index === index && sessionKey(p) === sessionKey(current)
  return same(current) ? current : pages.find(same)
}

/** A visit is an explicit action, not a property of the source revision.
 * Repeated clicks get a fresh visit, while a patch, pause or focus change
 * must never re-run a setter or discard an interaction in progress. */
export function useSharedPage(frame: RefObject<HTMLIFrameElement | null>, ready: boolean, pageId: string,
  shared?: SharedPage) {
  const callbacks = useRef(shared)
  const advanced = useRef<number | undefined>(undefined)
  const [accepted, accept] = useState<{ pageId: string; address: string; visit?: PageVisit }>()
  const view = shared?.view
  const address = JSON.stringify(view)
  const visit = shared?.visit?.id === pageId ? shared.visit : undefined
  const arrived = !view || accepted?.pageId === pageId && accepted.address === address && accepted.visit === visit
  useLayoutEffect(() => { callbacks.current = shared })
  useLayoutEffect(() => {
    const host = frame.current, win = host?.contentWindow
    if (!ready || !view || !host || !win) return
    let port: MessagePort | undefined, timeout: number | undefined
    function release() {
      port?.close()
      port = undefined
      window.clearTimeout(timeout)
    }
    function ask(type: string, answer: (value: unknown) => void) {
      release()
      const channel = new MessageChannel()
      port = channel.port1
      port.onmessage = e => { release(); answer(e.data) }
      timeout = window.setTimeout(() => { release(); answer(undefined) }, 3200)
      win!.postMessage({ type, index: view!.index, key: view!.key, relative: visit?.relative }, '*', [channel.port2])
    }
    function confirm() {
      advanced.current = undefined
      accept({ pageId, address, visit })
      visit?.finish?.(true)
      host!.dataset.viewPageId = pageId
      host!.dispatchEvent(new Event('glx-view-ready', { bubbles: true }))
    }
    function changed(event: MessageEvent) {
      if (event.source !== win || event.data?.type !== 'glx.view.changed' || port) return
      const { index, relative } = event.data
      advanced.current = relative === 1 || relative === -1 ? index : undefined
      if (index === undefined) {
        delete host!.dataset.viewPageId
        if (view!.kind === 'menu') callbacks.current?.changed(0)
        return
      }
      if (Number.isSafeInteger(index) && index >= 0) callbacks.current?.changed(index, relative)
    }
    window.addEventListener('message', changed)
    win.postMessage({ type: 'glx.view.owner', pageId }, '*')
    if (!arrived) {
      delete host.dataset.viewPageId
      if (!accepted && !visit && view.index === 0) {
        // Keep the original cover, menu or restored progress on first open.
        ask('glx.view.current', index => {
          if (index === 0) confirm()
          else accept({ pageId, address })
        })
      } else if (visit?.follow && accepted) confirm()
      else {
        const show = () => ask('glx.view.show', ok => {
          if (ok === true) return confirm()
          ask('glx.view.current', index => {
            accept({ pageId, address, visit })
            visit?.finish?.(false)
            callbacks.current?.refused(typeof index === 'number' ? index : undefined)
          })
        })
        // On a relative turn a program can already have moved to this
        // view before an interposed page got the focus. Don't run it twice.
        if (accepted && visit?.from?.pageId !== pageId && (view.index > 0 || advanced.current === view.index) && view.kind !== 'menu')
          ask('glx.view.current', i => i === view.index ? confirm() : show())
        else show()
      }
    }
    return () => { release(); window.removeEventListener('message', changed) }
  }, [ready, frame, pageId, address, visit])
  // A program-reported turn has already landed in this same document.
  // Keep its active pointer and playback while React rebinds the owner.
  return arrived || !!(visit?.follow && accepted)
}
