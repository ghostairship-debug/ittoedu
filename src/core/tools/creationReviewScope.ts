import type { DocumentModel } from '../../shared/workbench/document'
import { componentSurface, isComponentVisibleAtSurface } from '../../shared/contracts/component-platform/project'
import { componentBackgroundAssetIds } from '../../shared/componentBackgroundPaint'
import { createComponentReferenceCapture } from '../components/library/references'
import { componentSourceFileText } from '../components/compilation/componentCompilationInput'
import { webRuntimeExecutionFacts } from '../../components/web/moduleGraph'
import { readTeacherControllerConfig } from '../../shared/teacherControllerConfig'
import { documentEqual } from '../documents/documentEqual'
import { documentOperationDigest } from '../documents/documentDigest'

type Model = Extract<DocumentModel, { kind: 'course-v10' }>
interface Selection { instances: string[]; definitions: string[]; owners: string[]; assets: string[];
  dynamicAssets: boolean; unboundedTargetReads: boolean; workDirectory: boolean }
const selections = new WeakMap<Model, Map<string, Selection>>()
const references = new WeakMap<Model, ReturnType<typeof createComponentReferenceCapture>>()
const visibleGlobal = (model: Model, surfaceId: string) => ({
  underlay: model.project.global.underlay.filter(id => model.project.instances[id] && isComponentVisibleAtSurface(model.project.instances[id], surfaceId)),
  overlay: model.project.global.overlay.filter(id => model.project.instances[id] && isComponentVisibleAtSurface(model.project.instances[id], surfaceId)),
})

/** Reuse the existing source/resource dependency reader. Builtin runtimes stay
 * references; this never expands author files or loads standard runtime bytes. */
function selection(model: Model, surfaceId: string): Selection {
  let cached = selections.get(model)
  if (!cached) { cached = new Map(); selections.set(model, cached) }
  const known = cached.get(surfaceId)
  if (known) return known
  const project = model.project, global = visibleGlobal(model, surfaceId)
  if (!componentSurface(project, surfaceId)) throw new Error('待检页面已不存在')
  const instances = new Set<string>(), definitions = new Set<string>(), owners = new Set<string>()
  const assets = new Set(componentBackgroundAssetIds(project.background))
  Object.values(project.theme?.assets ?? {}).forEach(asset => assets.add(asset.assetId))
  Object.values(project.media?.audio?.sounds ?? {}).forEach(sound => assets.add(sound.assetId))
  let capture = references.get(model)
  if (!capture) { capture = createComponentReferenceCapture(project, model.resources); references.set(model, capture) }
  let dynamicAssets = false, unboundedTargetReads = false, workDirectory = false
  const visit = (id: string, ancestorVisible = true, nested = false) => {
    if (instances.has(id)) return
    instances.add(id)
    const instance = project.instances[id], definition = instance && project.definitions[instance.definitionId]
    if (!instance || !definition) return
    definitions.add(definition.id)
    const implementation = instance.implementationOverride ?? definition.implementation
    // Reuse Runtime's existing capability facts. Custom executable programs can
    // read arbitrary project targets; a module/asset closure cannot prove otherwise.
    if (implementation.kind === 'source') unboundedTargetReads = true
    else if (implementation.key === 'guoling.web') {
      const facts = webRuntimeExecutionFacts(instance.data)
      unboundedTargetReads ||= facts.execution || facts.unknown
    }
    const visible = ancestorVisible && isComponentVisibleAtSurface(instance, surfaceId)
    if (visible && !nested && implementation.kind === 'builtin' && implementation.key === 'guoling.navigation') {
      const data = instance.data && typeof instance.data === 'object' && !Array.isArray(instance.data) ? instance.data : {}
      const variants = data.sceneStyles, variant = variants && typeof variants === 'object' && !Array.isArray(variants) ? variants[surfaceId] : null
      if (data.enabled !== false) {
        const config = readTeacherControllerConfig({ ...data, ...(variant && typeof variant === 'object' && !Array.isArray(variant) ? variant : {}) })
        workDirectory ||= config.showSceneProgress || config.buttons.some(button => button.visible && /^(step\.|scene\.|course\.restart)/.test(button.action.type))
          || !!config.presentation && config.presentation !== 'console'
        // A directory can expose other pages' nested reading/state targets.
        unboundedTargetReads ||= !!config.presentation && config.presentation !== 'console'
          || config.buttons.some(button => button.visible && button.action.type === 'scene.open-picker')
      }
    }
    const source = capture!.sourceOwners(implementation)
    dynamicAssets ||= capture!.sourceResourceReferences(implementation).dynamic
    source.definitions.forEach(id => definitions.add(id))
    source.modules.forEach(ids => ids.forEach(id => definitions.add(id)))
    source.owners.forEach(id => owners.add(id))
    capture!.componentAssetIds(instance, definition).forEach(id => assets.add(id))
    instance.childIds?.forEach(child => visit(child, visible, nested || id !== surfaceId && !!instance.container))
  }
  ;[surfaceId, ...global.underlay, ...global.overlay].forEach(id => visit(id))
  const result = { instances: [...instances].sort(), definitions: [...definitions].sort(), owners: [...owners].sort(), assets: [...assets].sort(),
    dynamicAssets, unboundedTargetReads, workDirectory }
  cached.set(surfaceId, result)
  return result
}

function value(model: Model, surfaceId: string, selected = selection(model, surfaceId)) {
  const project = model.project
  const pick = <T>(source: Record<string, T>, ids: string[]) => ids.map(id => [id, source[id]])
  return { surfaceId, present: project.rootIds.includes(surfaceId),
    theme: project.theme, designTokens: project.designTokens, background: project.background,
    logic: project.logic, entry: project.entry, playback: project.playback, media: project.media,
    global: visibleGlobal(model, surfaceId), instances: pick(project.instances, selected.instances),
    ...(selected.unboundedTargetReads ? { authorProject: project } : selected.workDirectory ? {
      workDirectory: project.rootIds.map(id => { const instance = project.instances[id]
        return { id, title: instance?.name ?? (instance && project.definitions[instance.definitionId]?.title) ?? id } }),
    } : {}),
    ...(selected.dynamicAssets ? { assetIds: Object.keys(project.assets).sort() } : {}),
    definitions: pick(project.definitions, selected.definitions), assets: pick(project.assets, selected.assets),
    assetBytes: pick(model.resources.assets, selected.assets), components: pick(model.resources.components, selected.owners) }
}

export function formalCreationScopeVersion(model: Model, surfaceId: string): string {
  return 'sha256:' + documentOperationDigest(value(model, surfaceId)).slice('op-v2:'.length)
}

/** Called inside the original Session serial commit. Compare only the frozen
 * page and shared inputs it actually uses; unrelated pages/new sources stay writable. */
export function formalCreationScopeChanged(before: DocumentModel, after: DocumentModel, surfaceId: string): boolean {
  if (before.kind !== 'course-v10' || after.kind !== 'course-v10') return true
  try {
    const selected = selection(before, surfaceId)
    const changed = !documentEqual(value(before, surfaceId, selected), value(after, surfaceId, selected))
    if (!changed) {
      let cached = selections.get(after)
      if (!cached) { cached = new Map(); selections.set(after, cached) }
      cached.set(surfaceId, selected)
    }
    return changed
  } catch { return true }
}

/** Optional content review gets authored fields and custom source, never bundled runtimes. */
export function formalCreationReviewContent(model: Model, surfaceId: string) {
  const selected = selection(model, surfaceId)
  const decoded = new Map<Uint8Array, string | null>()
  const workspaceSources = selected.owners.map(ownerId => ({ ownerId,
    files: Object.entries(model.resources.components[ownerId] ?? {}).map(([path, bytes]) => {
      if (!decoded.has(bytes)) decoded.set(bytes, componentSourceFileText(bytes))
      const text = decoded.get(bytes)!
      return text === null ? { path, binary: true, byteLength: bytes.byteLength } : { path, text }
    }) }))
  return { instances: selected.instances.map(id => model.project.instances[id]),
    definitions: selected.definitions.map(id => model.project.definitions[id]).filter(Boolean),
    workspaceSources, theme: model.project.theme, designTokens: model.project.designTokens,
    background: model.project.background, playback: model.project.playback, media: model.project.media, logic: model.project.logic }
}
