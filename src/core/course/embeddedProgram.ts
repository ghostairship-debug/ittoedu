import { nanoid } from 'nanoid'
import type { WebData } from '../../components/web/data'
import { equalComponentValue } from '../../shared/componentValue'
import { componentDefinitionBuiltinKey, hasEmbeddedDocumentView, type ComponentAuthoring, type ComponentInstance,
  type CourseProjectV10, type JsonValue } from '../../shared/contracts/component-platform/project'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { componentBackgroundAssetIds } from '../../shared/componentBackgroundPaint'
import { resourceContentSha256 } from '../../shared/resourceContent'
import type { WorkspaceProgramSource } from '../../shared/workbench/workspaceLinks'
import type { DocumentResources } from '../../shared/workbench/document'
import type { ToolTarget } from '../../shared/workbench/tools'
import { createComponentReferenceCapture } from '../components/library/references'
import { SourceLinkConflict } from './embeddedSourceLink'

type ProgramLink = NonNullable<ComponentAuthoring['programLink']>
type LinkTarget = Pick<ProgramLink, 'path' | 'mode' | 'commit'>
type ProgramTarget = { project: CourseProjectV10; resources: DocumentResources }
const encoder = new TextEncoder()
const versions = new WeakMap<Uint8Array, string>()
function digest(bytes: Uint8Array) {
  const cached = versions.get(bytes)
  if (cached) return cached
  const version = resourceContentSha256(bytes)
  versions.set(bytes, version)
  return version
}
export function isLinkableProgram(project: CourseProjectV10, instance: ComponentInstance) {
  const definition = project.definitions[instance.definitionId]
  const key = instance.implementationOverride?.kind === 'builtin' ? instance.implementationOverride.key
    : !instance.implementationOverride && definition ? componentDefinitionBuiltinKey(definition) : undefined
  return !hasEmbeddedDocumentView(instance) && (key === 'guoling.web' || key === 'guoling.html-program') &&
    !!instance.data && typeof instance.data === 'object' && !Array.isArray(instance.data) && typeof instance.data.html === 'string'
}

/** A captured field belongs to its own program even on a mixed page.
 * Never substitute the entry for a missing, linked or ambiguous selection. */
export function singleProgramInstance(project: CourseProjectV10, selection: readonly ToolTarget[] = []) {
  const ids = new Set(selection.flatMap(target => target.kind === 'course-instance' ? [target.instanceId] : []))
  if (ids.size) {
    if (ids.size !== 1) return
    const selected = project.instances[[...ids][0]!]
    if (!selected || selected.authoring?.programLink || !isLinkableProgram(project, selected)) return
    if (selected.id !== project.entry?.rootInstanceId &&
      componentDefinitionBuiltinKey(project.definitions[selected.definitionId]) !== 'guoling.html-program') return
    return selected
  }
  // A page sent from the canvas can identify one program even in a longer
  // work. Other pages remain available through the document's own grant.
  const page = selection.find(target => target.kind === 'course-surface')
  const rootId = page?.surfaceId ?? project.entry?.rootInstanceId
  if (!rootId || !project.rootIds.includes(rootId)) return
  const root = project.instances[rootId]
  if (!root) return
  if (page) {
    if (selection.length !== 1 || page.stateId || !root.container) return
  } else if (project.rootIds.length !== 1) return
  if (!root.container && root.childIds?.length) return
  const item = root.container ? root.childIds?.length === 1 && project.instances[root.childIds[0]!] : root
  if (!item || item.authoring?.programLink || !isLinkableProgram(project, item)) return
  if (root.container && componentDefinitionBuiltinKey(project.definitions[item.definitionId]) !== 'guoling.html-program') return
  return item
}

export function resolveProgramOriginal(project: CourseProjectV10, instance: ComponentInstance) {
  const view = instance.authoring?.programView
  if (!view) return instance
  const programOriginal = project.assets[view.assetId]?.programDirectory
  if (!programOriginal) throw new Error('共享网页原件已移除。')
  const { programView, ...authoring } = instance.authoring!
  return { ...instance, authoring: { ...authoring, programOriginal } }
}

export function boundAssets(instance: ComponentInstance, assets: Record<string, Uint8Array>) {
  const data = instance.data as WebData
  const ids = new Set([...Object.values(data.resourceBindings ?? {}), ...Object.values(instance.authoring?.resourceBindings ?? {})])
  return Object.fromEntries([...ids].flatMap(id => assets[id] ? [[id, digest(assets[id])]] : []))
}

// The source being followed is the HTML and its modules and resources.
// Local frame, authored field overrides and trial data have separate owners.
export function programContentVersion(data: ComponentInstance['data'], assetVersions: Record<string, string>) {
  const { html, modules, resourceBindings } = data as WebData
  const sorted = (map: Record<string, string> = {}) => Object.keys(map).sort().map(key => [key, map[key]])
  const bound = sorted(resourceBindings).map(([key, id]) => [key, assetVersions[id] ?? id])
  return resourceContentSha256(encoder.encode(JSON.stringify([html, sorted(modules), bound])))
}
export function localProgramVersion(instance: ComponentInstance, assets: Record<string, Uint8Array>) {
  return programContentVersion(instance.data, boundAssets(instance, assets))
}

/** A legacy detached copy can recover its baseline from its own captured files. */
export function programAdoptedVersion(instance: ComponentInstance, originalAdopted?: string) {
  const { programLink, programOriginal } = instance.authoring ?? {}
  return programLink?.adopted ?? (programOriginal && (programOriginal.adopted ?? originalAdopted))
}

export function preparedProgramVersion(source: Pick<WorkspaceProgramSource, 'data' | 'edits'>,
  assetVersions: Record<string, string>) {
  if (!source.data || !source.edits) throw new Error('未能准备网页，已保留上次采用的内容。')
  const hashes = { ...assetVersions }
  for (const edit of source.edits) if (edit.type === 'asset.add') hashes[edit.asset.id] = digest(edit.bytes)
  return programContentVersion(source.data, hashes)
}

/** Preserve the accepted baseline even if the current code has since been edited. */
export function detachProgramLink(authoring: ComponentAuthoring): ComponentAuthoring {
  const { programLink, ...rest } = authoring
  if (programLink && rest.programOriginal) rest.programOriginal = { ...rest.programOriginal, adopted: programLink.adopted }
  return rest
}

// Only an asset created by this link and still bound to its original content
// belongs to the link. A reused library image or a legacy binding is not ours.
function managedBindings(instance: ComponentInstance, assets: Record<string, Uint8Array>) {
  const bindings = (instance.data as WebData).resourceBindings
  return (instance.authoring?.programLink?.managedAssetIds ?? []).filter(id =>
    assets[id] && bindings?.['cw-resource:' + digest(assets[id])] === id)
}

export function acceptedProgramLink(instance: ComponentInstance, assets: Record<string, Uint8Array>, input: LinkTarget,
  source: WorkspaceProgramSource): ProgramLink {
  if (source.unavailable) throw new Error(source.unavailable)
  if (!source.data || !source.edits) throw new Error('未能准备网页，已保留上次采用的内容。')
  const adopted = preparedProgramVersion(source, boundAssets(instance, assets))
  const managed = new Set(managedBindings(instance, assets))
  for (const edit of source.edits) if (edit.type === 'asset.add') managed.add(edit.asset.id)
  const bound = new Set(Object.values((source.data as WebData).resourceBindings ?? {}))
  const managedAssetIds = [...managed].filter(id => bound.has(id))
  return { path: input.path, mode: input.mode, ...(input.mode === 'pinned' && { commit: input.commit }),
    version: source.version, paths: source.paths, adopted,
    ...(managedAssetIds.length && { managedAssetIds }) }
}

// Original files belong to the author. Runtime bindings can be edited or
// optimized independently, even when the archive stores identical bytes once.
export function adoptOriginal(target: ProgramTarget, previous: ComponentAuthoring['programOriginal'],
  { original, version }: Pick<WorkspaceProgramSource, 'original' | 'version'>, edits: ComponentEdit[], adopted?: string): ComponentAuthoring['programOriginal'] {
  if (!original && previous && previous.version !== version) throw new Error('未能读取新版本的网页原件，已保留上次采用的内容。')
  // The version covers only the active closure. A file kept for later edits
  // can change even if the entry no longer imports it.
  const prior = original && previous?.version === version && previous.entry === original.entry
    && previous.files.length === original.files.length
    ? new Map(previous.files.map(({ path, assetId }) => [path, target.project.assets[assetId]?.programFileVersion])) : undefined
  if (!original || prior && original.files.every(({ path, bytes }) => prior.get(path) === digest(bytes))) {
    if (!previous || previous.adopted === adopted) return previous
    const { adopted: _old, ...folder } = previous
    return adopted ? { ...folder, adopted } : folder
  }
  const originals = new Map<string, string>()
  for (const asset of Object.values(target.project.assets)) {
    if (asset.programFileVersion && target.resources.assets[asset.id]) originals.set(asset.programFileVersion, asset.id)
  }
  const files = original.files.map(({ path, bytes }) => {
    const programFileVersion = digest(bytes)
    let assetId = originals.get(programFileVersion)
    if (!assetId) {
      assetId = 'program_file_' + nanoid()
      originals.set(programFileVersion, assetId)
      edits.push({ type: 'asset.add', bytes, asset: { id: assetId, path: 'program-sources/' + assetId + '.bin',
        programFileVersion, byteLength: bytes.byteLength, mimeType: 'application/octet-stream' } })
    }
    return { path, assetId }
  })
  return { entry: original.entry, version, files, ...(adopted && { adopted }) }
}

function retiredBindings({ project, resources }: ProgramTarget, instance: ComponentInstance, updated: ComponentInstance) {
  const retired = new Set(managedBindings(instance, resources.assets))
  for (const id of Object.values((updated.data as WebData).resourceBindings ?? {})) retired.delete(id)
  for (const { assetId } of instance.authoring?.programOriginal?.files ?? []) {
    if (project.assets[assetId]?.programFileVersion) retired.add(assetId)
  }
  for (const file of updated.authoring?.programOriginal?.files ?? []) retired.delete(file.assetId)
  if (!retired.size) return retired

  // Inspect the post-refresh readers. The normal component capture includes
  // local author bindings, presentation states and dynamic Source lookups.
  const next = { ...project, instances: { ...project.instances, [instance.id]: updated } }
  const refs = createComponentReferenceCapture(next, resources)
  for (const reader of Object.values(next.instances)) {
    for (const id of refs.componentAssetIds(reader, next.definitions[reader.definitionId])) retired.delete(id)
    if (!retired.size) return retired
  }
  for (const definition of Object.values(next.definitions)) {
    if (definition.implementation.kind !== 'source') continue
    for (const id of refs.sourceResourceReferences(definition.implementation).assetIds) retired.delete(id)
  }
  for (const id of componentBackgroundAssetIds(next.background)) retired.delete(id)
  for (const entry of Object.values(next.theme?.assets ?? {})) retired.delete(entry.assetId)
  for (const sound of Object.values(next.media?.audio.sounds ?? {})) retired.delete(sound.assetId)
  for (const id of retired) {
    const asset = next.assets[id]
    if (!asset || asset.workspaceLink || asset.remote || asset.source) retired.delete(id)
  }
  return retired
}

export type ProgramLinkChoice = { action: 'unlink' } | { action: 'pause' }
  | { action: 'relocate'; to: string; paths: string[] }
  | { action: 'adopt'; input: LinkTarget; source: WorkspaceProgramSource; overwrite?: boolean }

/** Insertion installs the resulting instance with its asset additions, omitting
 * input for a standalone copy. Refresh submits all edits as one operation. */
export function planProgramAdoption(target: ProgramTarget, instance: ComponentInstance,
  { input, source, overwrite }: { input?: LinkTarget; source: WorkspaceProgramSource; overwrite?: boolean }) {
  if (source.unavailable) throw new Error(source.unavailable)
  if (instance.authoring?.programView) throw new Error('请从工程原件编辑共享源码，或复制独立网页后再关联。')
  if (input?.mode === 'pinned' && !input.commit) throw new Error('请选择网页所在的本地版本。')
  const previous = instance.authoring?.programLink, priorOriginal = instance.authoring?.programOriginal
  const edits: ComponentEdit[] = []
  let data = instance.data, link: ProgramLink | undefined
  const authoring: ComponentAuthoring = { ...instance.authoring }
  if (input && previous?.version === source.version && !overwrite) {
    // A legacy GLX can gain its missing files without rewriting local HTML.
    link = { path: input.path, mode: input.mode, version: source.version, paths: source.paths, adopted: previous.adopted,
      ...(input.mode === 'pinned' && { commit: input.commit }),
      ...(previous.managedAssetIds && { managedAssetIds: previous.managedAssetIds }) }
  } else {
    const baseline = programAdoptedVersion(instance, source.originalAdopted)
    if (!overwrite && (previous || priorOriginal) && baseline !== localProgramVersion(instance, target.resources.assets)) {
      const error = new SourceLinkConflict('网页程序')
      if (!previous) error.message = (baseline ? '工程内的网页程序已单独修改。' : '无法核对采用时的网页程序。') +
        '请查看差异，确认后再用来源替换工程内的修改。'
      throw error
    }
    if (!source.data || !source.edits) throw new Error('未能准备网页，已保留上次采用的内容。')
    data = source.data
    edits.push(...source.edits)
    if (input) link = acceptedProgramLink(instance, target.resources.assets, input, source)
    for (const edit of source.edits) if (edit.type === 'authoring.set' && edit.path[0] === 'records')
      authoring.records = edit.value as unknown as ComponentAuthoring['records']
  }
  const independent = !input && source.original ? preparedProgramVersion(source, boundAssets(instance, target.resources.assets)) : undefined
  const original = adoptOriginal(target, priorOriginal, source, edits, independent)
  if (original && original !== priorOriginal) {
    authoring.programOriginal = original
    edits.push({ type: 'authoring.set', instanceId: instance.id, path: ['programOriginal'], value: original })
  }
  if (link) {
    authoring.programLink = link
    if (!equalComponentValue(previous, link)) edits.push({ type: 'authoring.set', instanceId: instance.id, path: ['programLink'], value: link })
  }
  const updated = { ...instance, data, authoring }
  if (data !== instance.data || original !== priorOriginal) {
    for (const assetId of retiredBindings(target, instance, updated)) edits.push({ type: 'asset.remove', assetId })
  }
  return { instance: updated, edits }
}

export function planProgramLink(target: ProgramTarget,
  id: string, choice: ProgramLinkChoice): ComponentEdit[] {
  const instance = target.project.instances[id]
  if (!instance || !isLinkableProgram(target.project, instance)) throw new Error('当前网页程序已移除。')
  if (choice.action === 'adopt') return planProgramAdoption(target, instance, choice).edits
  const previous = instance.authoring?.programLink
  let next = previous
  const edits: ComponentEdit[] = []
  if (!previous) return []
  else if (choice.action === 'unlink') next = undefined
  else if (choice.action === 'pause') {
    if (previous.mode === 'pinned') throw new Error('固定版本不能暂停跟随。')
    next = { ...previous, mode: 'manual' }
  }
  else {
    if (previous.mode === 'pinned') throw new Error('固定版本不能重连到磁盘新位置。')
    next = { ...previous, path: choice.to, paths: choice.paths }
  }
  if (!equalComponentValue(previous, next)) {
    if (next) edits.push({ type: 'authoring.set', instanceId: id, path: ['programLink'], value: next })
    else {
      const rest = detachProgramLink(instance.authoring!)
      edits.push({ type: 'authoring.set', instanceId: id, path: [], value: rest as unknown as JsonValue })
    }
  }
  return edits
}
