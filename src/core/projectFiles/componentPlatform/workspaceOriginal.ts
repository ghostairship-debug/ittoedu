import { z } from 'zod'
import { embeddedSourceVersion, type ComponentInstance, type EmbeddedWorkbookOrigin } from '../../../shared/contracts/component-platform/project'
import { documentRelativePathSchema } from '../../../shared/document/resources'
import { resourceContentSha256Async } from '../../../shared/resourceContent'
import { priorProgramFiles, workspaceFormatMatches, type WorkspaceOfficeSource, type WorkspaceProgramSource } from '../../../shared/workbench/workspaceLinks'
import { boundAssets, isLinkableProgram, localProgramVersion, planProgramLink } from '../../course/embeddedProgram'
import { planDesignLink } from '../../course/embeddedDesign'
import { planOfficeLink } from '../../course/embeddedOffice'
import { planWorkbookLink } from '../../course/embeddedWorkbook'
import { planSourceLink, type SourceLinkInput } from '../../course/embeddedSourceLink'
import { designRevision } from './designOriginal'
import type { ComponentProjectFileHost, ComponentProjectSnapshot } from './coordinator'
import type { ComponentProjectFile } from './projection'

export const projectWorkspaceLink = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('link'), path: documentRelativePathSchema, mode: z.enum(['live', 'manual']),
    workbook: z.string().min(1).optional() }),
  z.strictObject({ action: z.literal('refresh') }),
  z.strictObject({ action: z.literal('pause') }),
  z.strictObject({ action: z.literal('unlink') }),
])
type Choice = z.infer<typeof projectWorkspaceLink>
type Model = ComponentProjectSnapshot['model']
export type SavedWorkspaceRead = { action: 'read'; path: string; workbookFrom?: string[]; embedded?: EmbeddedWorkbookOrigin | string }
  | { action: 'program'; path: string; instance: ComponentInstance; assetVersions: Record<string, string>; priorFiles?: Record<string, Uint8Array> }
export type SavedWorkspaceReader = (input: SavedWorkspaceRead) => Promise<WorkspaceOfficeSource | WorkspaceProgramSource>

/** A copied field's source may have no placement of its own. Keep the
 * placement check for visible sources and the reader check for indirect ones. */
export function originalTarget(model: Model, file: ComponentProjectFile) {
  if (!file.original || file.binding?.kind !== 'asset') return
  const { assetId } = file.binding, { instanceId, kind } = file.original
  const readPaths = [['assets', assetId]]
  if (instanceId) {
    const anchor = kind === 'office' ? 'officeView' : kind === 'design' ? 'designView'
      : model.project.instances[instanceId]?.authoring?.workbook ? 'workbook' : 'workbookProgram'
    readPaths.push(['instances', instanceId, 'authoring', anchor])
    // An instance alone identifies only its primary workbook. Keep the observed
    // program as the edit anchor, and resolve the requested XLSX by its own id.
    return { address: anchor === 'workbookProgram' ? { assetId } : instanceId, readPaths }
  }
  if (!file.original.viaField) return
  readPaths.push(['@sourceReaders', assetId])
  return { address: { assetId }, readPaths }
}

function programTarget(model: Model, file: ComponentProjectFile) {
  if (file.kind !== 'html' || file.target?.kind !== 'instance' || !file.path.endsWith('.content.html')
    || file.projection || file.contentEditUnavailable) return
  const instance = model.project.instances[file.target.instanceId]
  return instance && isLinkableProgram(model.project, instance) ? instance : undefined
}

/** This observation describes the adopted copy only. It never reads the source from disk. */
export async function workspaceLinkInfo(model: Model, file: ComponentProjectFile, wholeDocument: boolean) {
  const asset = file.binding?.kind === 'asset' ? model.project.assets[file.binding.assetId] : undefined
  const program = programTarget(model, file)
  const link = program?.authoring?.programLink ?? asset?.workspaceLink
  const linkable = wholeDocument && (originalTarget(model, file) || program)
  if (!link && !linkable) return {}
  const usage = linkable ? '同一路径用 project.apply 顶层参数 workspaceLink 单独提交 {"action":"link","path":"工作空间相对路径","mode":"manual"} 采用已保存文件。live 实时跟随，manual 手动刷新。' +
    (file.original?.kind === 'workbook' ? '来源也可为另一份 .glx，用 workbook 选择其中一本表的名称或标识，只有一本时可省略。' : '') +
    (!link ? '' : link.mode === 'pinned' ? '已固定历史版本，可用 {"action":"unlink"} 解除并保留内容。'
      : '仅传 action 可 refresh 刷新、pause 暂停跟随或 unlink 解除并保留内容。') : ''
  if (!link) return { linkNote: usage }
  const { path, mode, commit } = link
  const current = program ? localProgramVersion(program, model.resources.assets)
    : embeddedSourceVersion(asset) ?? (file.bytes && await resourceContentSha256Async(file.bytes))
  const adopted = program?.authoring?.programLink?.adopted ?? link.version
  return { workspaceLink: { path, mode, ...(link.embedded && { workbook: link.embedded.name, workbookId: link.embedded.assetId }),
    ...(commit && { commit }), ...(current && { locallyEdited: current !== adopted }) },
    linkNote: '编辑 GLX 内原件不会写回外部文件。locallyEdited 表示工程内原件与上次采用的版本不同。' + usage }
}

export async function prepareWorkspaceLink(model: Model, file: ComponentProjectFile, choice: Choice,
  read: SavedWorkspaceReader, host: ComponentProjectFileHost) {
  const program = programTarget(model, file)
  const asset = file.binding?.kind === 'asset' ? model.project.assets[file.binding.assetId] : undefined
  const previous = program?.authoring?.programLink ?? asset?.workspaceLink
  if (choice.action === 'refresh' || choice.action === 'pause') {
    if (!previous) throw new Error('该原件没有关联工作空间文件。')
    if (previous.mode === 'pinned') throw new Error('已固定历史版本。请明确重新关联已保存的文件或解除关联。')
  }
  const selected = choice.action === 'link' ? choice : previous
  const anotherProject = file.original?.kind === 'workbook' && selected && /\.glx$/i.test(selected.path)
  if (choice.action === 'link' && choice.workbook && !anotherProject) throw new Error('workbook 仅用于选择其他 GLX 中的工作簿。')
  const diagnostics: Array<{ level: 'warning'; code: string; message: string }> = []
  const notice = (message: string) => diagnostics.push({ level: 'warning', code: 'workspace-link', message })
  if (program) {
    const id = program.id
    const readPaths = ['data', 'authoring', 'implementationOverride'].map(key => ['instances', id, key])
    if (choice.action === 'pause' || choice.action === 'unlink')
      return { edits: planProgramLink(model, id, choice), readPaths }
    if (!selected || !workspaceFormatMatches(selected.path, 'html')) throw new Error('请选择工作空间中的 HTML 文件。')
    const { path, mode } = selected
    const assetVersions = boundAssets(program, model.resources.assets)
    for (const assetId of Object.keys(assetVersions)) readPaths.push(['assets', assetId])
    const prior = priorProgramFiles(program, model.resources.assets)
    for (const assetId of Object.keys(prior.priorFiles ?? {})) readPaths.push(['assets', assetId])
    const source = await read({ action: 'program', path, instance: program, assetVersions, ...prior })
    if (!('notices' in source)) throw new Error('请重新读取网页来源。')
    if (source.unavailable) throw new Error(source.unavailable)
    source.notices.forEach(notice)
    return { edits: planProgramLink(model, id, { action: 'adopt', input: { path, mode }, source }), readPaths, diagnostics }
  }
  const target = originalTarget(model, file)
  if (!asset || !file.original || !target)
    throw new Error('请选择工程中正在使用的内嵌原件或单个网页程序的 .content.html 路径。')
  const { kind } = file.original, { address, readPaths } = target
  if (choice.action === 'pause' || choice.action === 'unlink') {
    const change = planSourceLink(asset, model.resources.assets[asset.id],
      choice.action === 'pause' ? { action: 'mode', mode: 'manual' } : choice)
    if ('edits' in change) return { edits: change.edits, readPaths }
    throw new Error('请重新读取原件。')
  }
  const format = kind === 'workbook' ? 'xlsx' : kind === 'design' ? 'design.json' : /\.pptx$/i.test(asset.path) ? 'pptx' : 'docx'
  if (!selected || !anotherProject && !workspaceFormatMatches(selected.path, format)) throw new Error('请选择同格式的 .' + format + ' 文件。')
  const workbook = kind === 'workbook' && asset.workspaceLink
  const source = await read({ action: 'read', path: selected.path,
    ...(anotherProject && { embedded: choice.action === 'link' ? choice.workbook ?? '' : previous?.embedded }),
    ...(workbook && workbook.mode !== 'pinned' && workbook.path === selected.path && { workbookFrom: [workbook.version] }) })
  if (!('bytes' in source)) throw new Error('请重新读取原件来源。')
  const input: SourceLinkInput = { ...choice, bytes: source.bytes, version: source.version,
    ...(source.embedded && { embedded: source.embedded }) }
  if (kind === 'design' && typeof address === 'string') return { readPaths, edits: await planDesignLink(model, address, input,
    (bytes, version) => designRevision(bytes, host, version)) }
  if (kind === 'workbook' && host.embeddedWorkbook)
    return { readPaths, edits: await planWorkbookLink(model, address, { ...input, workbookChanges: source.workbookChanges,
      workbookMoves: source.workbookMoves }, host.embeddedWorkbook, host) }
  if (kind === 'office' && host.embeddedOffice && host.renderOffice)
    return { readPaths, edits: await planOfficeLink(model, address, input, host.embeddedOffice, host.renderOffice, notice), diagnostics }
  throw new Error('当前宿主无法更新此原件。')
}
