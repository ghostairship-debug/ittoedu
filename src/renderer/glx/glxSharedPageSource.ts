import { useCallback, useSyncExternalStore } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { sharedPageSource, type SharedPageSource } from '../../core/v2/sharedPageSource'
import { analyzeSharedPages } from '../editing/pageAnalysis'

type Files = ProjectData['files']
type Index = Omit<SharedPageSource, 'update'>
type Waiting = { controller: AbortController; listeners: Set<() => void> }
type Entry = { source: string; plan?: Index; waiting?: Waiting }

// The rail and its lazily mounted cards read the same program. Keep the
// analysis with the owning files rather than retaining a closed document.
const plans = new WeakMap<Files, Map<string, Entry>>()
// A layout-only revision creates a fresh files object. Reuse the current
// source's completed analysis without cloning its embedded media again.
let recent: WeakRef<Entry> | undefined
function plansFor(files: Files, path: string, source: string) {
  let cache = plans.get(files)
  if (!cache) plans.set(files, cache = new Map())
  if (!cache.has(path)) {
    const previous = recent?.deref()
    if (previous?.source === source) cache.set(path, previous)
  }
  return cache
}

function complete(cache: Map<string, Entry>, path: string, entry: Entry) {
  cache.set(path, entry)
  recent = new WeakRef(entry)
}

export function glxSharedPageSource(files: Files, path: string) {
  const source = files[path]
  if (typeof source !== 'string') return
  const cache = plansFor(files, path, source)
  const hit = cache.get(path)
  if (hit?.source === source && !hit.waiting) return hit.plan
  // An explicit structural action can race the first analysis. Resolve it
  // against this source now, never against a thumbnail's previous revision.
  const plan = sharedPageSource(source)
  complete(cache, path, { source, plan })
  return plan
}

// The active selection and visible thumbnails share one worker request.
// Leaving the page or typing again releases it with the last subscriber.
export function useGlxPageIndex(files: Files, path?: string) {
  const source = path && files[path]
  const needed = !!path && typeof source === 'string' && typeof Worker !== 'undefined'
  const ready = useCallback(() => {
    if (!needed) return true
    const entry = plans.get(files)?.get(path)
    return entry?.source === source && !entry.waiting
  }, [files, path, source, needed])
  const subscribe = useCallback((notify: () => void) => {
    if (!needed || ready()) return () => {}
    const cache = plansFor(files, path, source)
    let entry = cache.get(path)
    if (entry?.source !== source) {
      const controller = new AbortController()
      const listeners = new Set<() => void>()
      entry = { source, waiting: { controller, listeners } }
      cache.set(path, entry)
      const finish = (plan: Index | undefined) => {
        if (cache.get(path) === entry) complete(cache, path, { source, plan })
        for (const update of listeners) update()
      }
      void analyzeSharedPages(source, controller.signal).then(finish, () => {
        // Worker transport failure already falls back to the same parser in
        // the caller. A parser error still leaves the original page usable.
        if (!controller.signal.aborted) finish(undefined)
      })
    }
    if (!entry.waiting) return () => {}
    const { listeners, controller } = entry.waiting
    listeners.add(notify)
    return () => {
      listeners.delete(notify)
      if (!listeners.size && cache.get(path) === entry) {
        cache.delete(path)
        controller.abort()
      }
    }
  }, [files, path, source, needed, ready])
  return useSyncExternalStore(subscribe, ready, ready)
}
