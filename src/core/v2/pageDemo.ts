import { inspectProgramRoutes, type ProgramRoutes } from '../../shared/html/programRoutes'
import type { ProjectData } from './guolingProject'

type Page = ProjectData['deck']['pages'][number]
export type PageDemo = { seconds: number; count: number; states?: string[]; setter?: string; selector?: string }

export function canPresentPages(routes?: ProgramRoutes) {
  return !!routes?.previewFunction && !routes.previewBinding && routes.pages.length > 1 && !routes.conditions.length
}

/** Resolve the order from the current source on each deliberate start or
 * export. No imported program, tab click or old list of offsets is replayed. */
export function pageDemo(project: ProjectData, page: Page, program?: ProgramRoutes): PageDemo | undefined {
  if (!page.demo) return
  const { seconds, mode } = page.demo
  if (mode === 'states') {
    const states = project.canvas.states.filter(s => s.pageId === page.id && !s.skipDemo).map(s => s.id)
    if (states.length > 1) return { states, count: states.length, seconds }
  } else {
    const source = project.files[page.path]
    if (typeof source !== 'string' || !/\.html?$/i.test(page.path)) return
    const routes = program ?? inspectProgramRoutes(source)
    if (routes && canPresentPages(routes)) return { count: routes.pages.length, seconds,
      setter: routes.previewFunction, selector: routes.previewSelector }
  }
}

/** Also serialized into offline HTML. Respect one completion per request.
 * Interaction, leaving this page or a refused step all cancel the timer. */
export function playPageDemo(button: HTMLElement, demo: PageDemo, visit: (index: number) => boolean | Promise<boolean>,
  done: (failed: boolean) => void, documents: Document[] = [document]) {
  let active = true, timer = 0
  const events = ['pointerdown', 'keydown', 'wheel', 'visibilitychange']
  function stop(failed = false) {
    if (!active) return
    active = false
    clearTimeout(timer)
    for (const doc of documents) for (const name of events) doc.removeEventListener(name, interrupt, true)
    done(failed)
  }
  function interrupt(event: Event) {
    if (event.type === 'pointerdown' && button.contains(event.target as Node)) return
    if (event.type === 'keydown' && button.contains(event.target as Node) &&
      [' ', 'Enter'].includes((event as KeyboardEvent).key)) return
    stop()
  }
  for (const doc of documents) for (const name of events) doc.addEventListener(name, interrupt, { capture: true, passive: true })
  async function turn(index: number) {
    if (!active) return
    try {
      if (!await visit(index)) return stop(true)
      if (!active) return
      if (index + 1 === demo.count) return stop()
      timer = window.setTimeout(() => void turn(index + 1), demo.seconds * 1000)
    } catch { stop(true) }
  }
  queueMicrotask(() => void turn(0))
  return stop
}
