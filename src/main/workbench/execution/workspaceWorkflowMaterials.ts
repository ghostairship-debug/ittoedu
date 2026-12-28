import path from 'node:path'
import type { AgentFileContext } from '../../../core/tools/AgentFileTools'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { EmbeddedWorkbookResult } from '../../../shared/workbench/embeddedWorkbook'
import type { ExecutionFileContext } from '../../../shared/workbench/fileContext'
import { visiblePoint } from '../../../shared/workbench/officeCellValue'
import type { WorkflowComposition } from '../../../shared/workbench/workflowComposition'
import type { WorkflowLibraryItem } from '../../../shared/workbench/workflowLibrary'
import { workflowDigest, type WorkflowFields, type WorkflowMaterialLookup } from '../../../shared/workbench/workflowDiscovery'
import { projectEmbeddedWorkbookOffThread } from '../office/officeContentWorker'
import type { AgentFileService } from './AgentFileService'

export type WorkspaceWorkflowContext = AgentFileContext & {
  workspaceId: string; signal: AbortSignal; fileContext?: ExecutionFileContext; items: WorkflowLibraryItem[]
}

/** The catalog is for discovery. Only an actual choice or an exact workflow
 * label supplied by the coordinator can request material preparation.
 * Keep the original catalog intact for composition and version checks. */
export function selectedWorkflowItems(items: readonly WorkflowLibraryItem[], goals: WorkflowComposition['goals'],
  choices?: readonly { use: string }[], matched?: readonly { use: string }[]) {
  const catalog = items.filter(item => item.enabled)
  const selected = new Set<WorkflowLibraryItem>()
  const byVersion = (use: string) => catalog.find(item => item.id + '@' + item.revision === use)
  if (choices) {
    for (const { use } of [...(matched ?? []), ...choices]) {
      const item = byVersion(use)
      if (item) selected.add(item)
    }
  } else for (const { use, recipe, goal, kind } of goals) {
    if (use) {
      const item = byVersion(use)
      if (item) selected.add(item)
      continue
    }
    const label = recipe ?? goal
    const exact = catalog.filter(item => {
      const outputs = item.plan.nodes.filter(n => item.outputs.includes(n.id) && (!kind || n.kind === kind))
      return outputs.length && (item.plan.name === label || item.aliases.includes(label) || outputs.some(n => n.label === label))
    })
    if (exact.length === 1) selected.add(exact[0]!)
  }
  for (const item of selected) for (const { source } of item.inputs) {
    if (!source) continue
    const parent = byVersion(source.id + '@' + source.revision)
    if (parent) selected.add(parent)
  }
  return [...selected]
}

// A library recipe can narrow this set. It cannot declare a workbook column public.
const publicColumns = new Set(['场次', '日期', '容量', '已报', '余位', '时间', '地点', '名称', '编号', '主题', '候补规则'])
const excelErrors = new Set(['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A'])
function publicSheets({ snapshot }: EmbeddedWorkbookResult) {
  const rawSheetNames = new Set<string>()
  const sheets = snapshot.inspection.sheets.flatMap(sheet => {
    rawSheetNames.add(sheet.name)
    if (sheet.state) return []
    const columns = new Map<number, string>()
    const cells = sheet.cells.flatMap(cell => {
      const point = visiblePoint(sheet, cell.cell)
      return point ? [{ ...point, cell }] : []
    }).sort((a, b) => a.row - b.row)
    const header = cells.find(({ cell }) => publicColumns.has(String(cell.value).trim()) || (cell.formula && cell.value == null))?.row
    if (!header) return []
    for (const { row, column, cell } of cells) {
      const name = String(cell.value).trim()
      if (row === header && !cell.formula && publicColumns.has(name)) columns.set(column, name)
    }
    if (!columns.size) return []
    const names = [...columns.values()]
    if (names.length !== new Set(names).size) return []
    const records: WorkflowFields[] = []
    const hidden = new Set(sheet.hiddenRows ?? [])
    let lastDataRow = header
    for (const { row, column, cell } of cells) {
      // Only a visible row without public data separates stacked tables.
      let gap = false
      for (let r = lastDataRow + 1; r < row; r++) if (!hidden.has(r)) { gap = true; break }
      if (gap) break
      const field = columns.get(column)
      if (row <= header || !field) continue
      const value = String(cell.value ?? '').trim()
      if (!value) continue
      if (row !== lastDataRow) records.push({})
      lastDataRow = row
      if (excelErrors.has(value)) continue
      records.at(-1)![field] = cell.dateSystem && cell.display ? cell.display : cell.value
    }
    if (!names.includes('余位')) for (const row of records) {
      if (typeof row.容量 === 'number' && typeof row.已报 === 'number') row.余位 = row.容量 - row.已报
    }
    return records.length ? [{ name: sheet.name, names, records }] : []
  })
  return { rawSheetNames, sheets }
}

// The run's signal owns the cache lifetime. Re-read the authorized working version
// on a supplement, retaining only the public rows of each version between calls.
const projections = new WeakMap<AbortSignal, Map<string, Promise<ReturnType<typeof publicSheets>>>>()
type Files = Pick<AgentFileService, 'execute' | 'readCurrentMaterial'>
const kindOf = (file: string) => /\.xlsx$/i.test(file) ? 'fields' : /\.(?:png|jpe?g|webp)$/i.test(file) ? 'image' : undefined

/** Use the same identity at selection and settlement, including relative chat pins. */
export function workflowMaterialPin(root: string | null | undefined, context: ExecutionFileContext | undefined, source: string) {
  const key = (file: string) => normalizeWorkspacePath(root ? path.resolve(root, file) : file)
  const target = key(source)
  return context?.references.find(ref => ref.scope === 'file' && key(ref.path) === target)
}

function collectMaterialPaths(root: string, files: readonly string[], paths = new Map<string, string>()) {
  for (const file of files) {
    if (!kindOf(file) || path.basename(file).startsWith('~$')) continue
    const absolute = path.resolve(root, file)
    paths.set(normalizeWorkspacePath(absolute), absolute)
  }
  return paths
}

async function inventory(files: Files, context: WorkspaceWorkflowContext) {
  const paths = collectMaterialPaths(context.workspaceRoot, context.boundPaths ?? [])
  let cursor: string | undefined
  do {
    context.signal.throwIfAborted()
    const result = await files.execute(context, 'file.list', { path: '.', query: '.', limit: 2000, cursor }, 'workflow-materials')
    const page = result.data as { matches: string[]; nextCursor?: string }
    collectMaterialPaths(context.workspaceRoot, page.matches, paths)
    cursor = page.nextCursor
  } while (cursor)
  return [...paths.values()]
}

/** Resolve declared slots only. Prefer explicit references and never pick an
 * arbitrary file by directory order. AgentFileService still checks each read. */
export async function prepareWorkflowMaterials(files: Files, context: WorkspaceWorkflowContext): Promise<WorkflowMaterialLookup> {
  const { items, signal, workspaceId, workspaceRoot, runId, fileContext } = context
  const key = (id: string, revision: number, node: string, slot: string) => JSON.stringify([id, revision, node, slot])
  const requests = items.flatMap(item => item.plan.nodes.flatMap(node =>
    node.materials?.map(request => ({ request, name: key(item.id, item.revision, node.id, request.slot) })) ?? []))
  if (!requests.length) return () => undefined
  const references = [...collectMaterialPaths(workspaceRoot, fileContext?.references.map(ref => ref.path) ?? []).values()]
  const paths = requests.every(({ request }) => references.some(file => kindOf(file) === request.kind))
    ? [] : await inventory(files, context)
  const cache = projections.get(signal) ?? new Map<string, Promise<ReturnType<typeof publicSheets>>>()
  projections.set(signal, cache)
  const snapshots = new Map<string, ReturnType<WorkflowMaterialLookup>>()
  const reads = new Map<string, ReturnType<Files['readCurrentMaterial']>>()
  for (const { request, name } of requests) {
    const { kind, slot } = request
    const explicit = references.filter(file => kindOf(file) === kind)
    const candidates = explicit.length ? explicit : paths.filter(file => kindOf(file) === kind)
    const named = candidates.filter(file => [path.basename(file), path.parse(file).name].some(
      value => value.toLowerCase() === slot.toLowerCase()))
    const selected = named.length ? named : candidates
    if (selected.length !== 1) continue
    const file = selected[0]
    try {
      if (!reads.has(file)) {
        const pin = kind === 'image' ? workflowMaterialPin(workspaceRoot, fileContext, file) : undefined
        reads.set(file, files.readCurrentMaterial(context, file, pin))
      }
      const { path: source, version: sourceVersion, bytes } = await reads.get(file)!
      signal.throwIfAborted()
      if (!bytes.byteLength) continue
      const authorizationId = workflowDigest([workspaceId, runId, source])
      if (kind === 'image') {
        snapshots.set(name, { kind, id: workflowDigest(source), sourceVersion, authorizationId, source })
        continue
      }
      const version = JSON.stringify([source, sourceVersion])
      if (!cache.has(version)) cache.set(version, projectEmbeddedWorkbookOffThread({ id: source, bytes }, signal).then(publicSheets))
      const { rawSheetNames, sheets } = await cache.get(version)!
      const options = rawSheetNames.has(slot) ? sheets.filter(sheet => sheet.name === slot) : sheets
      if (options.length !== 1) continue
      const sheet = options[0]
      const keyColumn = request.keyColumn ?? ['场次', '编号', '名称', '主题', '日期'].find(key => sheet.names.includes(key))
      if (!keyColumn || !sheet.names.includes(keyColumn)) continue
      snapshots.set(name, { kind: 'fields', id: workflowDigest([source, sheet.name]), sourceVersion, authorizationId,
        workbook: source, keyColumn, records: sheet.records })
    } catch {
      // A missing grant or unreadable package is a gap for this method only.
      // Never forward parser diagnostics containing cells to the model.
      signal.throwIfAborted()
    }
  }
  return (origin, slot) => snapshots.get(key(origin.id, origin.revision, origin.node, slot))
}
