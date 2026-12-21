export function isEditorTextInputTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    Boolean(target.isContentEditable)
  )
}

export function isEditorInteractiveControlTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(
    target.closest('button, [role="button"], [role="menuitem"], [role="option"]'),
  )
}

/** Shadow DOM retargets window events to the host, not the focused control. */
function editorEventHasInputOwner(event: Event, ownsInput: (target: EventTarget | null) => boolean): boolean {
  if (ownsInput(event.target)
    || event.composedPath().some(ownsInput)) return true
  const ownerDocument = event.target instanceof Node ? event.target.ownerDocument : null
  let active: Element | null | undefined = (ownerDocument ?? document).activeElement
  while (active) {
    if (ownsInput(active)) return true
    active = active.shadowRoot?.activeElement
  }
  return false
}

export function isEditorTextInputEvent(event: Event): boolean {
  return editorEventHasInputOwner(event, isEditorTextInputTarget)
}

/** Non-text range/checkbox controls keep their input keys, not native text undo. */
export function isEditorNativeHistoryEvent(event: KeyboardEvent): boolean {
  return editorEventHasInputOwner(event, target => isEditorTextInputTarget(target)
    && !(target instanceof HTMLInputElement && (target.type === 'range' || target.type === 'checkbox')))
}

export function isEditorInteractiveControlEvent(event: KeyboardEvent): boolean {
  return isEditorInteractiveControlTarget(event.target)
    || event.composedPath().some(isEditorInteractiveControlTarget)
}
