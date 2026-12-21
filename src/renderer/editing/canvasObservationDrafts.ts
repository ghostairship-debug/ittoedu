const objectTokens = new WeakMap<object, number>()
let nextObjectToken = 1

export function observationJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? { bigint: item.toString() } : item)
}

/** Identity of an actual immutable Owner draft, shared with its rendered view. */
export function authoringObservationDraftToken(draft: object | null | undefined): number {
  if (!draft) return 0
  let value = objectTokens.get(draft)
  if (value === undefined) { value = nextObjectToken++; objectTokens.set(draft, value) }
  return value
}

export interface CanvasObservationDraft {
  readonly label: string
  readonly value: string
  readonly initialValue: string
  readonly composing: boolean
  readonly bounds: { x: number; y: number; width: number; height: number }
}
const canvasDrafts = new Map<HTMLElement, { read(): CanvasObservationDraft; commit(): void }>()

/** Connects an existing local text Owner; the registry never stores draft data. */
export function registerAuthoringObservationDraft(element: HTMLElement, port: { read(): CanvasObservationDraft; commit(): void }): () => void {
  canvasDrafts.set(element, port)
  return () => { if (canvasDrafts.get(element) === port) canvasDrafts.delete(element) }
}

/** Read through the registered input Owners, including composing local controls. */
export function readAuthoringObservationDraftState(dom: Document = document): string {
  return observationJson([...canvasDrafts].filter(([element]) => element.ownerDocument === dom && visible(element))
    .flatMap(([, port]) => {
      const draft = port.read()
      return draft.composing || draft.value !== draft.initialValue
        ? [[authoringObservationDraftToken(port), draft.value, draft.initialValue, draft.composing]] : []
    }))
}

export function visible(root: HTMLElement): boolean {
  if (!root.isConnected) return false
  for (let current: HTMLElement | null = root; current; current = current.parentElement) {
    const style = getComputedStyle(current)
    if (current.hidden || style.display === 'none' || style.visibility === 'hidden') return false
  }
  const rect = root.getBoundingClientRect()
  return rect.width > 1 && rect.height > 1
}

export function currentCanvasDrafts(root: HTMLElement): CanvasObservationDraft[] {
  return [...canvasDrafts].filter(([element]) => root.contains(element) && visible(element)).map(([, port]) => port.read())
}

export function* visibleCanvasDraftOwners(dom: Document) {
  for (const [element, owner] of canvasDrafts) {
    if (element.ownerDocument === dom && visible(element)) yield owner
  }
}
