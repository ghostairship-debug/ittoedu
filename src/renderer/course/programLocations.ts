import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { ComponentInstance, ProgramBookmark } from '../../shared/contracts/component-platform/project'
import { atTextRevision } from '../../components/web/authoringDom'
import type { ComponentAuthorBinding, ComponentAuthorLocation, ComponentAuthorSpot } from '../../shared/contracts/component-platform/runtime'
import { readRuntimeAuthorSpots, runtimeAuthorWorld, useRuntimeAuthorSpots } from '../composition/runtime/runtimeLightEditCommands'
import { useEditorStore } from '../store/editorStore'
import { programSections, type ProgramChapter } from './programSections'
import { programBookmarkEdit, readProgramBookmarks } from './programBookmarks'
import { captureProgramTarget, currentPageProgram, pageLocationPrograms } from './currentPageProgram'
import type { CourseV10ViewState } from '../documents/CourseV10DocumentBridge'
import type { ProgramLocation, ProgramLocationText } from './programDiscovery'

export interface ProgramPlace {
  id: string
  title: string
  kind: 'section' | 'scene' | 'bookmark' | 'trial'
  texts: readonly string[]
  parentId?: string
  stable?: boolean
  detail?: string
  chapter?: ProgramChapter
}
interface Target extends ProgramPlace { location: ComponentAuthorLocation; scene?: ProgramLocation }
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
const address = (path?: number[]) => path?.join('.')
const bindingAddress = (binding: ComponentAuthorBinding) => {
  const body = binding.path.findIndex(s => s.tag === 'body')
  return binding.path.slice(body + 1).map(s => s.index).join('.') + ':' + (binding.textIndex ?? 0)
}
const textAddress = (field: ProgramLocationText) => address(field.elementPath) + ':' + (field.textIndex ?? 0)

function sourceOf(item?: ComponentInstance) {
  const data = item?.data
  return data && typeof data === 'object' && !Array.isArray(data) && typeof data.html === 'string' ? data.html : ''
}

export function projectLocations(raw: readonly ProgramLocation[], item: ComponentInstance): Target[] {
  // A saved dynamic field can keep its original JS literal. Join by owner, path
  // and original value, never by a global find/replace on the visible label.
  const changes = new Map<string, string>()
  const key = (address: string, text: string, context?: ComponentAuthorBinding['context']) =>
    JSON.stringify([address, text, context?.length ? context : null])
  for (const record of Object.values(item.authoring?.records ?? {})) {
    if (record.kind !== 'text' || record.overrides.text == null || record.scope?.['document:path']) continue
    changes.set(key(bindingAddress(record.binding), record.binding.baseline, record.binding.context), record.overrides.text)
  }
  // Earlier records without a context still own every matching occurrence.
  const value = (x: ProgramLocationText) => changes.get(key(textAddress(x), x.text, x.context))
    ?? changes.get(key(textAddress(x), x.text)) ?? x.text
  return raw.map(scene => {
    const own = scene.titlePath && scene.texts.find(x => x.text.trim() === scene.title && address(x.path) === address(scene.titlePath))
    const parent = scene.parentId && raw.find(r => r.id === scene.parentId)
    const titleField = own || (scene.titlePath && parent && parent.texts.find(x => address(x.path) === address(scene.titlePath)))
    const title = titleField ? value(titleField) : scene.title
    return { id: scene.id, parentId: scene.parentId, stable: scene.stable, kind: 'scene', title, detail: scene.detail,
      texts: scene.texts.map(value), location: { route: scene }, scene }
  })
}

// Without a replayable route, a saved field is a destination only while
// that exact edit is on screen. Its text and DOM position can be shared.
function visibleEdit(item: ComponentInstance, spot: ComponentAuthorSpot) {
  if (spot.instanceId !== item.id || !spot.authorKey || spot.kind !== 'text' || spot.bindingStatus !== 'bound'
    || spot.readingState === 'hidden' || spot.scope?.['document:path']) return
  const record = item.authoring?.records?.[spot.authorKey]
  if (record?.kind !== 'text' || record.scope?.['document:path']) return
  const text = atTextRevision(record, spot.binding?.baseline).overrides.text?.trim()
  if (text && norm(text) === norm(spot.displayText ?? String(spot.initialValue))) return text
}

export function visibleProgramEdits(item: ComponentInstance, spots: readonly ComponentAuthorSpot[]): Target[] {
  if (!item.authoring?.records) return []
  return spots.flatMap<Target>(spot => {
    const title = visibleEdit(item, spot)
    return title ? [{ id: 'field:' + spot.authorKey, kind: 'section', title, texts: [], stable: false,
      location: { authorKey: spot.authorKey } }] : []
  })
}

// One observed directory for the tree, filmstrip and canvas. It is a view,
// not author data. Closing the last consumer releases the program and probes.
function directory() {
  const listeners = new Set<() => void>()
  let snapshot = { html: '', busy: false, currentId: null as string | null,
    sections: [] as Target[], scenes: [] as ProgramLocation[] }
  let controller: AbortController | undefined
  const change = (patch: Partial<typeof snapshot>) => {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listeners) listener()
  }
  return {
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    get: () => snapshot,
    select(id: string | null) { if (id !== snapshot.currentId) change({ currentId: id }) },
    dispose() { controller?.abort() },
    hasReaders: () => listeners.size > 0,
    load(html: string, active: boolean) {
      if (snapshot.html !== html) {
        controller?.abort()
        controller = undefined
        const sections = programSections(html)
        // A positional id names one revision only.
        const keep = sections.some(p => p.id === snapshot.currentId && p.stable !== false)
        change({ html, sections, scenes: [], busy: false, currentId: keep ? snapshot.currentId : null })
      }
      // The whole tree can read headings. Only a visited program gets a probe.
      if (!active || controller || !/<script\b/i.test(html) || !/<button\b|textContent/i.test(html)) return
      const signal = (controller = new AbortController()).signal
      change({ busy: true })
      void import('./programDiscovery').then(m => m.discoverProgramLocations(html, signal))
        .then(scenes => { if (!signal.aborted) change({ busy: false, scenes }) })
        .catch(() => { if (!signal.aborted) change({ busy: false }) })
    },
  }
}
const directories = new Map<string, ReturnType<typeof directory>>()
function shared(key: string) {
  let entry = directories.get(key)
  if (!entry) { entry = directory(); directories.set(key, entry) }
  return entry
}

export function scrollToProgramSpot(documentId: string, spot: ComponentAuthorSpot) {
  const world = runtimeAuthorWorld(documentId)
  if (!spot.authorKey || !world) return
  void world.revealAuthorLocation(spot.instanceId, { authorKey: spot.authorKey }).catch(() => false).then(ok => {
    if (!ok && runtimeAuthorWorld(documentId) === world) useEditorStore.getState().setError('画面已变化，未能滚动到该字段。')
  })
}

export function observedScene(places: Target[], spots: readonly Pick<ComponentAuthorSpot, 'kind' | 'binding' | 'scope'>[]) {
  const current = new Set(spots.flatMap(spot => spot.kind === 'text' && spot.binding && !spot.scope?.['document:path']
    ? [bindingAddress(spot.binding) + ':' + spot.binding.baseline] : []))
  let best: Target | undefined, score = 0
  for (const place of places) {
    const scene = place.scene
    if (!scene) continue
    const count = scene.texts.filter(t => current.has(textAddress(t) + ':' + t.text)).length
    // Completion contains only newly visible content. The final visited
    // card may remain completely visible underneath it.
    if (scene.completion && count) return place
    // A shared readout alone cannot distinguish two cards. Fewer other
    // fields on a card is not evidence that it is the one being displayed.
    if (count > score) { best = place; score = count }
    else if (count === score) best = undefined
  }
  return best
}

function activeProgram(view: CourseV10ViewState, id: string) {
  return !!view.editingProject && !!view.rootInstanceId && pageLocationPrograms(view.editingProject, view.surfaceId ?? view.rootInstanceId).includes(id)
}

function indexedPlaces(item: ComponentInstance | undefined, cache: ReturnType<ReturnType<typeof directory>['get']>) {
  return !item || sourceOf(item) !== cache.html ? [] : [...cache.sections, ...projectLocations(cache.scenes, item)]
}

export function siblingProgramLocation(documentId: string | null, instanceId: string, id: string) {
  const v = useEditorStore.getState().courseView
  const entry = directories.get(JSON.stringify([documentId, instanceId]))
  if (!entry || v.activeDocumentId !== documentId || !activeProgram(v, instanceId)) return
  const item = v.editingProject?.instances[instanceId]
  const place = indexedPlaces(item, entry.get()).find(p => p.id === id && p.stable !== false)
  if (place && item) return { entry, item, place }
}

export function useProgramLocations(documentId: string | null, rootInstanceId: string | null, otherPageId?: string,
  routeOwner = rootInstanceId) {
  const root = rootInstanceId ?? ''
  const item = useEditorStore(s => {
    const v = s.courseView
    return documentId && v.activeDocumentId === documentId && (otherPageId || activeProgram(v, root)) ? v.editingProject?.instances[root] : undefined
  })
  const key = JSON.stringify([documentId, root])
  const entry = useMemo(() => shared(key), [key])
  const cache = useSyncExternalStore(entry.subscribe, entry.get)
  const editing = useEditorStore(s => s.canvasMode === 'edit')
  const live = useRuntimeAuthorSpots(otherPageId ? null : documentId, root)
  const html = sourceOf(item)
  useEffect(() => {
    if (html) entry.load(html, !otherPageId)
    return () => queueMicrotask(() => {
      if (!entry.hasReaders() && directories.get(key) === entry) { entry.dispose(); directories.delete(key) }
    })
  }, [entry, html, key, otherPageId])
  const indexed = useMemo(() => indexedPlaces(item, cache), [item, cache.sections, cache.scenes, cache.html])
  const places = useMemo(() => {
    if (!editing || !item || html !== cache.html || cache.busy || cache.scenes.length) return indexed
    const edits = visibleProgramEdits(item, live)
    return edits.length ? [...indexed, ...edits] : indexed
  }, [editing, item, html, cache, indexed, live])
  const observed = useMemo(() => observedScene(places, live), [places, live])
  const current = places.find(p => p.id === cache.currentId)
  // Each program remembers its own location, but only the focused one is current on this page.
  const focused = useEditorStore(s => {
    if (!editing || otherPageId || (!current && !observed)) return false
    const v = s.courseView, owner = v.surfaceId ?? v.rootInstanceId
    return !!owner && !!v.editingProject && currentPageProgram(v.editingProject, owner, v.selectedInstanceId) === root
  })
  const currentId = !focused ? null : current?.kind === 'scene' || !current ? observed?.id ?? current?.id ?? null : current.id
  const owner = routeOwner ?? root
  const routeItem = useEditorStore(s => owner === root ? item : s.courseView.editingProject?.instances[owner])
  const marks = routeItem ? readProgramBookmarks(routeItem) : []
  const setMarks = async (next: readonly ProgramBookmark[]) => {
    const state = useEditorStore.getState()
    await state.navigateCourseView(async doc => {
      const v = state.courseBridge.read(), instance = v.editingProject?.instances[owner]
      if (doc !== documentId || !activeProgram(v, root) || !activeProgram(v, owner) || !instance || !item ||
        JSON.stringify(readProgramBookmarks(instance)) !== JSON.stringify(marks)) throw new Error('讲解路线已变化，请重新打开。')
      const target = captureProgramTarget(state.courseBridge, doc, owner)
      await state.courseBridge.editCaptured(state.courseBridge.capture([programBookmarkEdit(instance, next)], target))
    })
  }
  const activate = async (id: string, query?: string, instanceId = root) => {
    const target = instanceId === root ? { entry, item, place: places.find(p => p.id === id) } :
      siblingProgramLocation(documentId, instanceId, id)
    if (!target?.place || !target.item || !documentId || target.entry.get().busy) return
    return reveal(instanceId, target.item, target.entry, target.place, query)
  }
  const reveal = async (root: string, item: ComponentInstance, entry: ReturnType<typeof directory>, place: Target, query?: string) => {
    const html = sourceOf(item), id = place.id
    const state = useEditorStore.getState()
    const initial = state.courseBridge.read()
    await state.navigateCourseView(async doc => {
      const world = runtimeAuthorWorld(doc)
      const sameSource = (view: CourseV10ViewState) => view.activeDocumentId === documentId && view.snapshot?.epoch === initial.snapshot?.epoch
        && runtimeAuthorWorld(doc) === world && useEditorStore.getState().canvasMode === 'edit'
        && sourceOf(view.editingProject?.instances[root]) === html
      const before = state.courseBridge.read()
      if (!world || doc !== documentId || !sameSource(before) || before.selectedInstanceId !== initial.selectedInstanceId) return
      if (otherPageId) {
        const project = before.editingProject
        if (!project?.rootIds.includes(otherPageId) || !pageLocationPrograms(project, otherPageId).includes(root)) return
        state.courseBridge.selectSurface(doc, otherPageId)
        state.setEditingScope('scene')
      }
      const target = state.courseBridge.read()
      const active = () => {
        const view = state.courseBridge.read()
        return sameSource(view) && activeProgram(view, root) && view.rootInstanceId === target.rootInstanceId
          && view.interactionSelection === target.interactionSelection && view.surfaceId === target.surfaceId
          && view.activeStateId === target.activeStateId
      }
      // Let the new workspace commit its projection. The host then awaits the live mount.
      if (otherPageId) await new Promise<number>(resolve => requestAnimationFrame(resolve))
      if (!active()) return
      const reached = await world.revealAuthorLocation(root, place.location)
      if (!active()) return
      if (!reached) throw new Error('当前画面无法直接到达该位置，请在试运行中查看。')
      const fields = readRuntimeAuthorSpots(doc, root)
      if (place.location.authorKey) {
        const field = fields.find(spot => spot.authorKey === place.location.authorKey && visibleEdit(item, spot) === place.title)
        if (!field) throw new Error('画面已变化，未能定位该字段。')
        entry.select(id)
        state.courseBridge.selectAuthorSpot(doc, field)
        return
      }
      entry.select(id)
      const needle = norm(query || place.title)
      const trial = place.kind === 'trial'
      const spots = fields.filter(spot => {
        if (spot.kind !== 'text') return false
        if (trial) return !!spot.scope?.['document:path']
        if (!place.scene) return true
        const binding = spot.binding
        return binding && !spot.scope?.['document:path'] && place.scene.texts.some(field =>
          textAddress(field) === bindingAddress(binding) && field.text === binding.baseline)
      })
      const value = (spot: ComponentAuthorSpot) => norm(spot.displayText ?? String(spot.initialValue))
      const matches = spots.filter(x => value(x).includes(needle))
      const exact = matches.filter(x => value(x) === needle)
      // A trial's single readout may span several table cells. Prefer the
      // matching readout. Never grab an unrelated column header as a proxy.
      const rows = trial && query ? place.texts.map(norm).filter(row => row.includes(needle)) : []
      const readings = matches.filter(x => rows.some(row => row.endsWith(value(x)) && value(x) !== needle))
      const field = matches.length === 1 ? matches[0] : readings.length === 1 ? readings[0] :
        exact.length === 1 ? exact[0] : undefined
      if (field) {
        state.courseBridge.selectAuthorSpot(doc, field)
        if (query && place.kind !== 'trial') scrollToProgramSpot(doc, field)
      } else state.courseBridge.selectInstances(doc, place.kind === 'trial' || state.courseBridge.read().rootInstanceId !== root ? [root] : [])
    })
  }
  const sharedPlaces = (spot: ComponentAuthorSpot | undefined | null) => {
    if (!observed || !spot?.binding || spot.instanceId !== root || spot.kind !== 'text') return []
    const binding = spot.binding, key = bindingAddress(binding)
    const text = observed?.scene?.texts.find(f => textAddress(f) === key && f.text === binding.baseline)
    if (!text) return []
    if (text.context && !binding.context?.length)
      return places.filter(p => p.scene?.texts.some(f => textAddress(f) === key && f.text === binding.baseline))
    return places.filter(place => place.id === observed.id || text.sharedWith.includes(place.id))
  }
  return { places: places as readonly ProgramPlace[], currentId, busy: cache.busy, activate, marks, setMarks, sharedPlaces }
}
