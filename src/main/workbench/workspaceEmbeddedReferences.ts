import { readGlxModel } from '../../core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { EmbeddedWorkbookOrigin } from '../../shared/workbench/workbookStructureSchema'
import { resourceContentSha256 } from '../../shared/resourceContent'
import { workspaceSourceType, type WorkspaceEmbeddedSource, type WorkspaceOfficeSource } from '../../shared/workbench/workspaceLinks'

/** Supplied by the authorized host, never deserialized from a caller's IPC
 * request. A session or a parsed .guoling/ snapshot can be used before save. */
export interface AuthorizedProjectRead { snapshot(): ProjectData }

/** Only call after resolving the workspace boundary or selecting a saved version.
 * Protected files stay locked here. An already unlocked live session is supplied
 * separately by the document host and must never satisfy a pinned read. */
export async function savedWorkspaceProject(source: string | Uint8Array): Promise<AuthorizedProjectRead> {
  const project = modelToProjectData(await readGlxModel(source))
  return { snapshot: () => project }
}

function projectSources({ deck, canvas, bindings }: ProjectData): WorkspaceEmbeddedSource[] {
  const originals = new Map<string, WorkspaceEmbeddedSource>()
  const pageTitles = new Map(deck.pages.map((page, index) => [page.id, '第 ' + (index + 1) + ' 页 · ' + page.title]))
  function original(path: string) {
    const format = workspaceSourceType(path)
    if (!format) return
    if (!originals.has(path)) originals.set(path, { id: path, name: path.split('/').at(-1)!, format, views: [], readers: [] })
    return originals.get(path)
  }
  for (const page of deck.pages) original(page.path)?.views.push({
    instanceId: page.id, location: pageTitles.get(page.id)!, detail: '页面',
  })
  for (const block of canvas.blocks) original(block.path)?.views.push({
    instanceId: block.id, location: pageTitles.get(block.pageId)!, detail: block.shared ? '共享原件' : '独立副本',
  })
  for (const { from, to } of bindings.links) {
    const target = original(to.path)
    const locations = new Set(target?.views.map(view => view.location))
    original(from.path)?.readers.push({
      id: to.path, name: target?.name ?? to.path, format: target?.format ?? 'html',
      location: [...locations].join('、') || '仅原件，暂无展示',
      fields: [(from.sheet ? from.sheet + '!' : '') + from.field + ' → ' + to.field],
      ...(from.sheet && { areas: { sheet: from.sheet, ranges: [from.field] } }),
    })
  }
  for (const { path } of [...bindings.trials ?? [], ...bindings.publicCells ?? []]) original(path)
  return [...originals.values()]
}

export function workspaceEmbeddedInventory(reader: AuthorizedProjectRead) {
  const project = reader.snapshot()
  return { projectId: project.manifest.projectId, internal: projectSources(project) }
}

/** Include workbooks used only by a binding or a public reading. */
export function workspaceEmbeddedWorkbooks(reader: AuthorizedProjectRead): EmbeddedWorkbookOrigin[] {
  return projectWorkbookChoices(reader).map(item => item.embedded)
}

export function projectWorkbookChoices(reader: AuthorizedProjectRead) {
  const project = reader.snapshot()
  return projectSources(project).filter(item => item.format === 'xlsx').map(item => ({
    embedded: { projectId: project.manifest.projectId, assetId: item.id, name: item.name },
    hint: item.views[0]?.location ?? item.readers[0]?.name,
  }))
}

/** A workspace file and a pinned revision use the same workbook identity.
 * Names are labels only. Never substitute a similarly named original. */
export function readGlxWorkbook(reader: AuthorizedProjectRead, embedded: EmbeddedWorkbookOrigin):
  Pick<WorkspaceOfficeSource, 'name' | 'version' | 'bytes' | 'workbookMoves'> {
  const project = reader.snapshot()
  if (project.manifest.projectId !== embedded.projectId) throw new Error('来源工程已变化，请重新选择工程中的工作簿。')
  const book = projectSources(project).find(item => item.format === 'xlsx' && item.id === embedded.assetId)
  if (!book) throw new Error('来源工程已移除该工作簿或不再使用它，请重新选择工作簿。')
  const original = project.files[book.id]
  if (!(original instanceof Uint8Array)) throw new Error('来源工程缺少工作簿原件，请重新保存来源工程。')
  const moves = project.bindings.workbookMoves?.find(item => item.path === book.id)
  return { bytes: new Uint8Array(original), name: book.name, version: resourceContentSha256(original),
    ...(moves && { workbookMoves: structuredClone(moves.edits) }) }
}
