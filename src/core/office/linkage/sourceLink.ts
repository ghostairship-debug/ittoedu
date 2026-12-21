import { sameWorkbookMoves } from '../../../shared/workbench/workbookStructure'
import { LinkageConflictError, replaceOriginal, type LinkageOriginalAsset, type LinkageProjectSnapshot,
  type EmbeddedWorkbookOrigin, type WorkspaceSourceLink, type OriginalChange } from './model'

/** Count placements once per original and each field/file dependency once
 * per reachable owner. An orphan cycle cannot keep its own sources live. */
export function originalReferenceCounts(project: Pick<LinkageProjectSnapshot, 'assets' | 'placements' | 'filesOf'>) {
  const counts = new Map<string, number>()
  const add = (id: string) => counts.set(id, (counts.get(id) ?? 0) + 1)
  for (const placement of Object.values(project.placements)) {
    const roots = new Set<string>()
    const primary = placement.workbook?.assetId ?? placement.programs?.[0]?.assetId ??
      placement.officeView?.assetId ?? placement.designId
    if (primary) roots.add(primary)
    for (const program of placement.programs?.slice(1) ?? []) roots.add(program.assetId)
    for (const field of Object.values(placement.fields ?? {})) roots.add(field.reference.assetId)
    for (const id of roots) add(id)
  }
  for (const id of counts.keys()) {
    for (const file of project.filesOf?.(id) ?? []) add(file.assetId)
    for (const ref of Object.values(project.assets[id]?.officeCells ?? {})) add(ref.assetId)
  }
  return counts
}

export function usedOriginalIds(project: Parameters<typeof originalReferenceCounts>[0]) {
  return new Set(originalReferenceCounts(project).keys())
}

export function requireUsedOriginal(project: Parameters<typeof originalReferenceCounts>[0], assetId: string) {
  if (!usedOriginalIds(project).has(assetId)) throw new Error('原件已无使用位置，请先插入共享视图或重新关联。')
  return assetId
}

type SourceRead = { bytes: Uint8Array; version?: string; overwrite?: boolean; confirmView?: string }
export type SourceLinkInput =
  | { action: 'unlink' }
  | { action: 'relocate'; from: string; to: string }
  | { action: 'mode'; mode: 'live' | 'manual' }
  | ({ action: 'link'; path: string; mode: WorkspaceSourceLink['mode']; commit?: string; embedded?: EmbeddedWorkbookOrigin } & SourceRead)
  | ({ action: 'refresh' } & SourceRead)
export type SourceRevision = SourceRead & { link: Omit<WorkspaceSourceLink, 'version'> }

export class SourceLinkConflict extends LinkageConflictError {
  constructor(document = '工作簿', reason = '工程内的' + document + '已单独修改。') {
    super(reason + '可保留当前稿并解除关联，或采用来源文件替换当前' + document + '。')
  }
}

export class WorkspaceViewConflict extends LinkageConflictError {
  constructor(message: string, readonly version: string) { super(message) }
}

function checkOrigin({ path, embedded }: Pick<WorkspaceSourceLink, 'path' | 'embedded'>, workbook: boolean) {
  if (!!embedded !== /\.glx$/i.test(path) || embedded && !workbook)
    throw new Error('请选择 GLX 工程中的 Excel 工作簿。')
}

function sourceIdentity({ path, mode, commit, embedded, workbookBase }: Omit<WorkspaceSourceLink, 'version'>) {
  if (mode === 'pinned' && !commit) throw new Error('请选择要固定的本地版本。')
  return { path, mode, ...(mode === 'pinned' && { commit }), ...(embedded && { embedded, ...(workbookBase && { workbookBase }) }) }
}

/** Attach a link to the new asset in the insertion itself. Only the exact
 * revision read from the workspace can become the baseline for future updates. */
export function insertedSourceLink<F extends string>(options: { workspaceLink?: WorkspaceSourceLink; assetId?: string; copyOf?: string },
  version: string, format: F, matches: (path: string, format: F) => boolean) {
  const link = options.workspaceLink
  if (!link || options.assetId || options.copyOf) return {}
  checkOrigin(link, format === 'xlsx')
  if (!link.embedded && !matches(link.path, format)) throw new Error('请选择匹配的 .' + format + ' 来源文件。')
  if (link.version !== version) throw new Error('插入的内容与来源版本不一致，请重新选择来源文件。')
  return { workspaceLink: { ...sourceIdentity(link), version } }
}

/** Standalone link helpers only know the original. Project plans also know its consumers. */
export function sourceEdits(model: LinkageProjectSnapshot, edits: OriginalChange[]) {
  return edits.map(edit => edit.kind === 'replace' ? replaceOriginal(model, edit.asset, edit.bytes) : edit)
}

function metadata(asset: LinkageOriginalAsset, bytes: Uint8Array, link?: WorkspaceSourceLink): { edits: OriginalChange[] } {
  const { workspaceLink: old, ...next } = asset
  if (old?.path === link?.path && old?.mode === link?.mode && old?.version === link?.version && old?.commit === link?.commit
    && old?.embedded?.projectId === link?.embedded?.projectId && old?.embedded?.assetId === link?.embedded?.assetId
    && old?.embedded?.name === link?.embedded?.name && old?.workbookBase?.localCount === link?.workbookBase?.localCount
    && sameWorkbookMoves(old?.workbookBase?.moves, link?.workbookBase?.moves))
    return { edits: [] }
  return { edits: [{ kind: 'replace', asset: link ? { ...next, workspaceLink: link } : next,
    expectedAsset: asset, bytes, expectedBytes: bytes }] }
}

/** No source access is needed to disconnect or pause an existing link. */
export function planSourceLink(asset: LinkageOriginalAsset, bytes: Uint8Array, input: SourceLinkInput): { edits: OriginalChange[] } | SourceRevision {
  const old = asset.workspaceLink
  if (input.action === 'unlink') return metadata(asset, bytes)
  if (input.action !== 'link') {
    if (!old) throw new Error('文件关联已解除。')
    if (input.action === 'mode') return metadata(asset, bytes, { ...sourceIdentity({ ...old, mode: input.mode }), version: old.version })
    if (old.mode === 'pinned') throw new Error('已固定历史版本，请先切换为实时或手动关联。')
    if (input.action === 'relocate') {
      if (old.path !== input.from) throw new Error('当前来源已改变，请重新核对位置。')
      const moved = { ...old, path: input.to }
      checkOrigin(moved, !!asset.workbookVersion)
      return metadata(asset, bytes, moved)
    }
  }
  const link = sourceIdentity(input.action === 'link' ? input : old!)
  checkOrigin(link, !!asset.workbookVersion)
  return { ...input, link }
}

/** Only the professional reader can supply a revision for a validated source.
 * Reconnecting to the current bytes never overwrites local changes. */
export function adoptSource(asset: LinkageOriginalAsset, bytes: Uint8Array, change: SourceRevision, version: string,
  local = asset.workbookVersion ?? asset.officeVersion ?? asset.designVersion): { link: WorkspaceSourceLink } | { link: WorkspaceSourceLink; edits: OriginalChange[] } {
  const link = { ...change.link, version }
  if (local === version) return { link, ...metadata(asset, bytes, link) }
  if (asset.workspaceLink && asset.workspaceLink.version !== local && !change.overwrite) {
    if (asset.officeVersion && /\.pptx$/i.test(asset.path))
      throw new SourceLinkConflict('文档', '工程副本与上次采用的外件有差异，暂时无法核对共同稿。')
    throw new SourceLinkConflict(asset.officeVersion ? '文档' : asset.designVersion ? '设计稿' : asset.kind === 'image' ? '图片' : '工作簿')
  }
  return { link }
}
