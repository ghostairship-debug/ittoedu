import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { embeddedSourceIds, embeddedSourceVersion, type ComponentAsset, type CourseProjectV10, type EmbeddedWorkbookOrigin,
  type WorkspaceSourceLink } from '../../shared/contracts/component-platform/project'
import { workspaceFormatMatches, type WorkspaceSourceFormat } from '../../shared/workbench/workspaceLinks'
import { sameWorkbookMoves } from '../../shared/workbench/workbookStructure'
import { includeAssetDependencies } from '../components/library/references'

export type EmbeddedSourceAddress = string | { assetId: string }

/** A field can consume a workbook through an unplaced Word document. Start
 * from actual placements so an abandoned chain does not keep itself live. */
export function usedOriginalIds(project: CourseProjectV10): Set<string> {
  const placed = new Set<string>()
  for (const instance of Object.values(project.instances)) {
    for (const id of embeddedSourceIds(instance.authoring)) placed.add(id)
  }
  return includeAssetDependencies(placed, project.assets)
}

export function requireUsedOriginal(project: CourseProjectV10, assetId: string) {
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

export class SourceLinkConflict extends Error {
  constructor(document = '工作簿', reason = '工程内的' + document + '已单独修改。') {
    super(reason + '可保留当前稿并解除关联，或采用来源文件替换当前' + document + '。')
  }
}

export class WorkspaceViewConflict extends Error {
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
export function insertedSourceLink(options: { workspaceLink?: WorkspaceSourceLink; assetId?: string; copyOf?: string },
  version: string, format: WorkspaceSourceFormat) {
  const link = options.workspaceLink
  if (!link || options.assetId || options.copyOf) return {}
  checkOrigin(link, format === 'xlsx')
  if (!link.embedded && !workspaceFormatMatches(link.path, format)) throw new Error('请选择匹配的 .' + format + ' 来源文件。')
  if (link.version !== version) throw new Error('插入的内容与来源版本不一致，请重新选择来源文件。')
  return { workspaceLink: { ...sourceIdentity(link), version } }
}

function metadata(asset: ComponentAsset, bytes: Uint8Array, link?: WorkspaceSourceLink): { edits: ComponentEdit[] } {
  const { workspaceLink: old, ...next } = asset
  if (old?.path === link?.path && old?.mode === link?.mode && old?.version === link?.version && old?.commit === link?.commit
    && old?.embedded?.projectId === link?.embedded?.projectId && old?.embedded?.assetId === link?.embedded?.assetId
    && old?.embedded?.name === link?.embedded?.name && old?.workbookBase?.localCount === link?.workbookBase?.localCount
    && sameWorkbookMoves(old?.workbookBase?.moves, link?.workbookBase?.moves))
    return { edits: [] }
  return { edits: [{ type: 'asset.replace', asset: link ? { ...next, workspaceLink: link } : next, bytes, expectedBytes: bytes }] }
}

/** No source access is needed to disconnect or pause an existing link. */
export function planSourceLink(asset: ComponentAsset, bytes: Uint8Array, input: SourceLinkInput): { edits: ComponentEdit[] } | SourceRevision {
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
export function adoptSource(asset: ComponentAsset, bytes: Uint8Array, change: SourceRevision, version: string,
  local = embeddedSourceVersion(asset)): { link: WorkspaceSourceLink } | { link: WorkspaceSourceLink; edits: ComponentEdit[] } {
  const link = { ...change.link, version }
  if (local === version) return { link, ...metadata(asset, bytes, link) }
  if (asset.workspaceLink && asset.workspaceLink.version !== local && !change.overwrite) {
    if (asset.officeVersion && /\.pptx$/i.test(asset.path))
      throw new SourceLinkConflict('文档', '工程副本与上次采用的外件有差异，暂时无法核对共同稿。')
    throw new SourceLinkConflict(asset.officeVersion ? '文档' : asset.designVersion ? '设计稿' : asset.kind === 'image' ? '图片' : '工作簿')
  }
  return { link }
}
