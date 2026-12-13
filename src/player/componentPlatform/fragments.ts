import type { TeacherControllerPort } from '../../shared/contracts/component-platform'
import { isAuthorNavigationAction } from '../../shared/html/authorNavigation'

/** Runtime state only; the source HTML and its fragment classes remain author data. */
export const componentFragmentStateKey = (instanceId: string): string => `__component.fragment.${instanceId}`

/** The isolated document receives both functions without depending on module scope. */
export const createComponentFragmentProjection = projectFragments.bind(null, isAuthorNavigationAction)
export function componentFragmentProjectionSource() {
  return `(${projectFragments.toString()}).bind(null, ${isAuthorNavigationAction.toString()})`
}

function projectFragments(acceptsAction: typeof isAuthorNavigationAction, root: HTMLElement, progress: () => unknown, flowContent: () => boolean,
  bindControl?: TeacherControllerPort['bindControl']) {
  const hiddenStyles = new WeakMap<HTMLElement, { property: 'display' | 'visibility'; value: string; priority: string }>()
  const controls = new Map<HTMLButtonElement, { action: string; sceneId?: string; release(): void }>()
  const syncControls = () => {
    if (!bindControl) return
    for (const [button, entry] of controls) {
      if (root.contains(button) && button.dataset.guolingNav === entry.action
        && (entry.action !== 'scene.go' || button.dataset.guolingPageId === entry.sceneId)) continue
      entry.release()
      controls.delete(button)
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>('button[data-guoling-nav]')) {
      const action = button.dataset.guolingNav
      if (controls.has(button)) continue
      if (acceptsAction(action))
        controls.set(button, { action, release: bindControl(button, { type: action }) })
      else if (action === 'scene.go' && button.dataset.guolingPageId) {
        const sceneId = button.dataset.guolingPageId
        controls.set(button, { action, sceneId, release: bindControl(button, { type: action, sceneId }) })
      }
    }
  }
  const restore = (element: HTMLElement) => {
    const previous = hiddenStyles.get(element)
    if (!previous) return
    if (previous.value) element.style.setProperty(previous.property, previous.value, previous.priority)
    else element.style.removeProperty(previous.property)
    hiddenStyles.delete(element)
  }
  const apply = () => {
    const value = progress(), fragments = [...root.querySelectorAll<HTMLElement>('.fragment')]
    const count = typeof value === 'number' ? value : fragments.length
    fragments.forEach((element, index) => {
      const property = flowContent() ? 'display' : 'visibility', hidden = property === 'display' ? 'none' : 'hidden'
      const previous = hiddenStyles.get(element)
      if (previous && previous.property !== property) restore(element)
      if (index < count) restore(element)
      else if (element.style.getPropertyValue(property) !== hidden || element.style.getPropertyPriority(property) !== 'important') {
        hiddenStyles.set(element, { property, value: element.style.getPropertyValue(property), priority: element.style.getPropertyPriority(property) })
        element.style.setProperty(property, hidden, 'important')
      }
    })
  }
  const Observer = root.ownerDocument.defaultView?.MutationObserver
  const refresh = () => { apply(); syncControls() }
  const observer = Observer && new Observer(refresh)
  observer?.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-guoling-nav', 'data-guoling-page-id'] })
  refresh()
  return { apply, dispose() {
    observer?.disconnect()
    for (const entry of controls.values()) entry.release()
    controls.clear()
    root.querySelectorAll<HTMLElement>('.fragment').forEach(restore)
  } }
}
