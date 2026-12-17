import type { CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import type { TeacherControllerAction, TeacherControllerPort } from '../../shared/contracts/component-platform/teacherController'
import type { WebData } from './data'

export type LessonPages = NonNullable<WebData['lessonPages']>

/** The projection is opt-in. Page moves change rootIds, never the authored sequence. */
export function lessonProjection(project: CourseProjectV10) {
  for (const id of project.global.overlay) {
    const instance = project.instances[id]
    const data = instance?.data as Partial<WebData> | undefined
    if (!data?.lessonPages) continue
    const impl = instance.implementationOverride ?? project.definitions[instance.definitionId]?.implementation
    if (impl?.kind === 'builtin' && impl.key === 'guoling.html-program') return { id, ...data.lessonPages }
  }
}

export function lessonOrder(project: CourseProjectV10): string[] | undefined {
  const lesson = lessonProjection(project)
  if (!lesson) return
  const roots = new Set(project.rootIds)
  const order = lesson.pages.map(page => page.rootId).filter(id => roots.delete(id))
  if (!roots.size && order.length) return lesson.followCards ? [...project.rootIds] : order
}

type Lesson = { show(id: string): unknown; go(to: string, ...args: unknown[]): unknown }

/** Serialized into the document realm. The host never evaluates author code. */
export function connectLessonPages(mapping: LessonPages, nav: Pick<TeacherControllerPort, 'read' | 'readLocation' | 'execute' | 'subscribe' | 'bindControl'>) {
  const lesson = (window as Window & { lesson?: Lesson }).lesson
  if (typeof lesson?.go !== 'function' || typeof lesson.show !== 'function') throw Error('演示程序未提供 lesson.go / lesson.show')
  const original = lesson.go
  const root = new Map(mapping.pages.map(p => [p.pageId, p.rootId]))
  const page = new Map(mapping.pages.map(p => [p.rootId, p.pageId]))
  const named = (to: string) => to.startsWith('#') ? root.get(to.slice(1)) : undefined
  const jump = (sceneId: string) => ({ type: 'scene.go' as const, sceneId })
  let shown = mapping.entry, live = true, revision = 0
  let committed = nav.readLocation(), previous: string | null = null
  const origin = 'glx:return'
  let pending: AbortController | undefined
  let keyIntent: { event: KeyboardEvent; direction: string; step: boolean } | undefined
  let followCards = mapping.followCards === true
  const originals = new WeakMap<HTMLElement, string[]>()
  // Only a complete one-to-one page directory has unambiguous slots. Move
  // the actual controls, leaving authored listeners, highlights and dividers intact.
  function syncDirectories() {
    const cards = nav.read().scenes.map(scene => scene.id)
    if (cards.length !== page.size || cards.some(id => !page.has(id))) return
    for (const menu of document.querySelectorAll<HTMLElement>('nav, [role="navigation"]')) {
      const controls = [...menu.querySelectorAll<HTMLElement>('[data-go]')]
      if (controls.length !== cards.length || controls.some(el => el.parentElement !== menu)) continue
      const byId = new Map(controls.map(el => [named(el.dataset.go!), el]))
      if (!cards.every(id => byId.has(id))) continue
      const order = followCards ? cards : originals.get(menu)
      if (!order) continue
      const sorted = order.map(id => byId.get(id)!)
      if (sorted.every((el, i) => el === controls[i])) continue
      if (!originals.has(menu)) originals.set(menu, controls.map(el => named(el.dataset.go!)!))
      // A separate, consecutive number in every slot can follow its position.
      // Other text, including numbers in titles, belongs to the author.
      const numbers = controls.map(el => el.firstElementChild)
      const values = numbers.map(el => el?.textContent ?? '')
      if (numbers.every((el, i) => el?.childElementCount === 0 && /^\d+$/.test(values[i]) && Number(values[i]) === i + 1)) {
        sorted.forEach((el, i) => { if (el !== controls[i]) el.firstElementChild!.textContent = values[i] })
      }
      const slots = controls.map((el, i) => {
        if (el === sorted[i]) return
        const slot = document.createComment('')
        el.replaceWith(slot)
        return slot
      })
      slots.forEach((slot, i) => slot?.replaceWith(sorted[i]))
    }
  }
  const display = (id: string | null) => {
    const key = id && page.get(id)
    if (!live || !id || !key) return
    lesson.show(key)
    shown = id
  }
  const sync = () => {
    const id = nav.readLocation()
    if (id !== committed) {
      previous = nav.read().interactive === false ? null : committed
      committed = id
      refresh()
    }
    if (!pending && id !== shown) {
      // Direct teacher selection supersedes any unresolved student intent.
      revision++
      display(id)
    }
    if (followCards) syncDirectories()
  }
  const bindings = new Map<HTMLElement, { to: string; off(): void }>()
  const unsubscribe = nav.subscribe(sync)
  sync()

  // Each real student action runs the authored function exactly once. A host
  // request asks the same function *before* selection, unless already shown.
  const move = (to: string, ...args: unknown[]) => {
    let target = to === 'reset' ? mapping.entry : named(to)
    if (to === origin) {
      if (!previous || !page.has(previous)) return false
      target = previous
      to = '#' + page.get(target)
    }
    if (to === 'next' || to === 'prev') {
      // Some documents consume the key and synchronously call go themselves.
      // Use the host's original key intent during that dispatch only.
      const key = keyIntent && keyIntent.event.eventPhase !== Event.NONE && keyIntent.direction === to ? keyIntent : undefined
      key?.event.preventDefault()
      const state = nav.read()
      const order = key?.step && state.lessonOrder || state.scenes.map(s => s.id)
      const index = order.indexOf(shown)
      target = order[index + (to === 'next' ? 1 : -1)]
      if (index < 0 || !target || !page.has(target)) return false
      to = '#' + page.get(target)
    }
    const attempt = ++revision
    const finish = (result: unknown) => {
      if (!live || result === false || !target || !page.has(target)) return result
      if (attempt !== revision) { display(shown); return false }
      if (to === 'reset') { previous = null; committed = target; refresh() }
      shown = target
      // Rapidly returning to the last committed card must also supersede an
      // in-flight request to leave it, even if the host still reports it.
      if (pending || nav.readLocation() !== target) {
        pending?.abort()
        const request = pending = new AbortController()
        const settle = (ok: boolean) => {
          if (pending !== request) return
          pending = undefined
          if (!ok) display(nav.readLocation())
        }
        void nav.execute(jump(target), request.signal).then(settle, () => settle(false))
      }
      return result
    }
    const result = original.call(lesson, to, ...args)
    return result && typeof (result as PromiseLike<unknown>).then === 'function' ? Promise.resolve(result).then(finish) : finish(result)
  }
  lesson.go = move
  function refresh() {
    if (followCards) syncDirectories()
    for (const el of document.querySelectorAll<HTMLElement>('[data-go]')) {
      if (!(el instanceof HTMLElement)) continue
      const to = el.dataset.go === origin && previous ? '#' + page.get(previous) : el.dataset.go!, old = bindings.get(el)
      if (old?.to === to) continue
      const id = named(to)
      const action: TeacherControllerAction | undefined = id ? jump(id)
        : to === 'next' ? { type: 'scene.next' } : to === 'prev' ? { type: 'scene.previous' }
        : to === 'reset' ? { type: 'course.restart' } : undefined
      if (action && nav.bindControl) bindings.set(el, { to, off: nav.bindControl(el, action, 'authored') })
      else bindings.delete(el)
      old?.off()
    }
    for (const [el, record] of bindings) if (!el.isConnected || !el.hasAttribute('data-go')) {
      record.off()
      bindings.delete(el)
    }
  }
  refresh()
  const observer = new MutationObserver(refresh)
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-go'] })
  return {
    setFollowCards(value: boolean) {
      if (!live || followCards === value) return
      followCards = value
      syncDirectories()
    },
    observeKey(event: KeyboardEvent, command: { kind: string; direction?: string }) {
      if (command.direction) keyIntent = { event, direction: command.direction === 'previous' ? 'prev' : 'next', step: command.kind === 'step' }
    },
    async beforeSelect(id: string) {
      const key = page.get(id)
      if (!key || shown === id) return true
      if (pending) return false
      const attempt = ++revision
      const accepted = await original.call(lesson, '#' + key)
      if (!live || attempt !== revision) { display(shown); return false }
      if (accepted === false) return false
      shown = id
      return true
    },
    restore(id: string) { if (!pending && shown === id) display(nav.readLocation()) },
    dispose() {
      live = false
      pending?.abort()
      observer.disconnect()
      unsubscribe()
      if (lesson.go === move) lesson.go = original
      for (const record of bindings.values()) record.off()
      bindings.clear()
    },
  }
}
