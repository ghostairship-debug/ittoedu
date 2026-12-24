import type { ProjectData } from '../v2/guolingProject'
import { panelTurns } from '../../shared/html/v2/htmlPanelNavigation'
import { pageDemo, playPageDemo, type PageDemo } from '../v2/pageDemo'

export function readerPageDemo(project: ProjectData) {
  const plans = project.deck.pages.map(page => pageDemo(project, page))
  if (!plans.some(Boolean)) return
  return {
    control: '<button id="pageDemo" hidden>开始演示</button>',
    script: `const pageDemo = (${mountPageDemo.toString()})(byId('pageDemo'),${JSON.stringify(plans).replace(/</g, '\\u003c')},
      ${playPageDemo.toString()},reader, () => active,${plans.some(plan => plan?.selector) ? panelTurns.toString() : 'undefined'})`,
  }
}

function mountPageDemo(button: HTMLButtonElement, plans: (PageDemo | null)[], play: typeof playPageDemo,
  reader: { ready(): Promise<boolean>; state(id: string): false | void }, current: () => HTMLElement,
  panels?: typeof panelTurns) {
  let cancel: (() => void) | undefined, plan: PageDemo | null = null
  button.onclick = async () => {
    if (cancel) return cancel()
    const demo = plan, page = current()
    if (!demo) return
    button.disabled = true
    const ready = await reader.ready()
    button.disabled = false
    if (!ready || current() !== page) return
    const frames = Array.from(page.querySelectorAll<HTMLIFrameElement>('iframe[data-view]'))
    const docs = [document, ...frames.flatMap(f => f.contentDocument ? [f.contentDocument] : [])]
    const frame = page.querySelector<HTMLIFrameElement>(':scope > iframe[data-view]')
    button.textContent = '停止演示'
    cancel = play(button, demo, async index => {
      if (current() !== page) return false
      if (demo.states) {
        if (page.dataset.state === demo.states[index]) return true
        if (reader.state(demo.states[index]) === false) return false
        return await reader.ready() && page.dataset.state === demo.states[index]
      }
      const view = frame?.contentWindow
      if (!view || !demo.setter) return false
      const show = Reflect.get(view, demo.setter)
      if (typeof show !== 'function') return false
      return demo.selector && panels ? panels(view.document).turn(demo.selector, index, demo.count, show)
        : await show(index) !== false
    }, failed => {
      cancel = undefined
      button.textContent = failed ? '演示中断，重新开始' : '开始演示'
    }, docs)
  }
  return (index: number, pageChanged: boolean) => {
    if (pageChanged) cancel?.()
    plan = plans[index]
    button.hidden = !plan
    if (pageChanged) button.textContent = '开始演示'
  }
}
