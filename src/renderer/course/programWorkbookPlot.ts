import { inlinePlot, type PlotHit } from '../../components/web/paintHit'
import type { ComponentInstance } from '../../shared/contracts/component-platform/project'
import { projectWorkbookRuntime, workbookReadings } from '../../shared/workbench/workbookRuntime'
import type { VisibleComponentAuthorHit } from '../components/componentAuthorHit'
import type { linkedWorkbookCells } from './programCellReadings'
import { runProgramProbe } from './programDiscovery'

// The inspector can mount after selection. Keep the pick only for the source
// instance that was actually hit, never for another copy with the same id.
let hit: { instance: WeakRef<ComponentInstance>; plot: PlotHit } | undefined
export function publishProgramPick(root: HTMLElement | null, instance: ComponentInstance | undefined, pick: VisibleComponentAuthorHit | null) {
  hit = pick?.plot && instance?.authoring?.workbookProgram ? { instance: new WeakRef(instance), plot: pick.plot } : undefined
  root?.dispatchEvent(new CustomEvent('program-canvas-pick', { bubbles: true, detail: pick }))
}
export function programPlot(instance?: ComponentInstance) {
  return instance && hit?.instance.deref() === instance ? hit.plot : undefined
}
export function subscribeProgramPlot(update: () => void) {
  window.addEventListener('program-canvas-pick', update)
  return () => window.removeEventListener('program-canvas-pick', update)
}

// Run after the authored load handlers and first paint. Repeated anonymous
// rows do not have a stable address and must not suggest a cell.
function samplePlot(nonce: string, read: typeof inlinePlot) {
  window.addEventListener('load', () => requestAnimationFrame(() => requestAnimationFrame(() => {
    const result = new Map<string, string | null>()
    for (const node of document.querySelectorAll('[style]')) {
      const mark = read(node)
      if (!mark) continue
      const path = JSON.stringify(mark.path)
      result.set(path, result.has(path) ? null : JSON.stringify(mark.style))
    }
    parent.postMessage({ nonce, result }, '*')
  })), { once: true })
}

type Effects = Map<string, string[]>
const observations = new WeakMap<ComponentInstance, Effects>()
// Inspect only after a graphic was picked. The workbook projection contains
// published readings only. Copies run page startup but the inspector never
// dispatches a user action.
export async function plotReadings(instance: ComponentInstance, cells: ReturnType<typeof linkedWorkbookCells>, signal: AbortSignal): Promise<Effects> {
  const cached = observations.get(instance)
  if (cached) return cached
  const original = workbookReadings(instance.authoring)
  if (!original) return new Map()
  const sample = async (workbookSnapshot: string) => {
    const authoring = { ...instance.authoring, workbookProgram: undefined, workbookSnapshot }
    const data = projectWorkbookRuntime({ ...instance, authoring }).data as { html: string }
    return runProgramProbe<Map<string, string | null>>(nonce =>
      data.html + '<script>(' + samplePlot.toString() + ')(' + JSON.stringify(nonce) + ',(' + inlinePlot.toString() + '))</script>', signal)
  }
  const baseline = await sample(original)
  const effects: Effects = new Map()
  if (!(baseline instanceof Map) || !baseline.size) return effects
  const snapshot = JSON.parse(original)
  const sheets = [snapshot, ...snapshot.additional ?? []]
  for (const { reading, value, address } of cells) {
    if (signal.aborted) return new Map()
    if (typeof value !== 'number') continue
    const sheet = sheets.find(s => (s.originalName ?? s.name) === reading.sheet)
    if (sheet?.cells[reading.cell] !== value) continue
    sheet.cells[reading.cell] = value + 1
    const values = await sample(JSON.stringify(snapshot))
    sheet.cells[reading.cell] = value
    if (!(values instanceof Map)) return new Map()
    for (const [path, style] of baseline) {
      const current = values.get(path)
      if (!style || !current || current === style) continue
      const key = JSON.stringify({ path, style })
      const list = effects.get(key) ?? []
      list.push(address)
      effects.set(key, list)
    }
  }
  if (!signal.aborted) observations.set(instance, effects)
  return effects
}

type Cells = ReturnType<typeof linkedWorkbookCells>

// Geometry identifies the first pick. Editing a reading can move the mark:
// require that its unique path still responds to the same published field.
// Always offer the freshly resolved cell, never reopen a previous address.
export function plotCells(mark: string, effects: Effects, cells: Cells, previous?: Cells) {
  const addresses = effects.get(mark)
  if (addresses) return cells.filter(cell => addresses.includes(cell.address))
  if (!previous?.length) return []
  const { path } = JSON.parse(mark)
  for (const [key, current] of effects) {
    if (JSON.parse(key).path !== path) continue
    return cells.filter(cell => current.includes(cell.address) && previous.some(old => old.assetId === cell.assetId
      && old.reading.sheet === cell.reading.sheet && old.reading.cell === cell.reading.cell))
  }
  return []
}
