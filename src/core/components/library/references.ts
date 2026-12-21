import type { ComponentAsset, ComponentDefinition, ComponentImplementation, ComponentInstance, CourseProjectV10, JsonValue } from '../../../shared/contracts/component-platform/project'
import type { DocumentResources } from '../../../shared/workbench/document'
import { liveSourceOwners, parseSourceSyntax, type SourceSyntaxNode } from '../compilation/liveSourceReferences'
import { componentContainers, componentDefinitionBuiltinKey, componentIsLocked, embeddedSourceIds, programWorkbooks, workbookProgramLinks } from '../../../shared/contracts/component-platform/project'
import { componentInteractionDataSchema, remapComponentInteractionData } from '../../../shared/componentInteractionData'
import type { LibraryIdentityMap } from './types'
import { isWebDocumentDeclaration } from '../source/sourceDocumentDeclaration'
import { componentBackgroundAssetIds } from '../../../shared/componentBackgroundPaint'
import { storyboardArchiveMime } from '../../../shared/document/fileResourceMime'
import { feedbackDataSchema, visibilityDataSchema } from '../../../components/input/behaviors'
import { remapDesignLayerJumps } from '../../course/designLayerJumps'

type SourceResources = { assetIds: string[]; dynamic: boolean }
type ResourceSyntax = { names: string[]; dynamic: boolean }

/** Only a copied anchor can own the new link. The detached clone already has its last resolved frame. */
export function rebindCopiedFrameLink(copy: ComponentInstance, ids: ReadonlyMap<string, string>): void {
  if (!copy.frameLink) return
  const anchorId = ids.get(copy.frameLink.anchorId)
  if (anchorId === undefined) delete copy.frameLink
  else copy.frameLink.anchorId = anchorId
}

/** Resource names are syntax facts; each source owner resolves its own bindings. */
function sourceResourceSyntax(ast: SourceSyntaxNode | undefined): ResourceSyntax {
  const names = new Set<string>()
  let dynamic = !ast
  type Node = { type: string; [key: string]: unknown }
  const isNode = (value: unknown): value is Node => !!value && typeof value === 'object' && typeof (value as Node).type === 'string'
  const member = (node: Node, key: string) => node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression'
    ? isNode(node.property) && (node.computed ? node.property.value === key : node.property.name === key) : false
  const resourceObject = (node: Node) => node.type === 'Identifier' && node.name === 'resources' || member(node, 'resources')
  const visit = (node: Node, parent?: Node) => {
    // The explicit document consumer may resolve HTML assets through the host,
    // even when the author's mount never calls resources.url itself.
    if (isWebDocumentDeclaration(node)) dynamic = true
    if (['ObjectProperty', 'Property'].includes(node.type) && isNode(node.key)
      && (node.key.name === 'resources' || node.key.value === 'resources')
      && (!isNode(node.value) || node.value.type !== 'Identifier' || node.value.name !== 'resources')) dynamic = true
    if (member(node, 'url') && isNode(node.object) && resourceObject(node.object)
      && !(parent && ['CallExpression', 'OptionalCallExpression'].includes(parent.type) && parent.callee === node)) dynamic = true
    if ((node.type === 'CallExpression' || node.type === 'OptionalCallExpression') && isNode(node.callee)
      && member(node.callee, 'url') && isNode(node.callee.object) && resourceObject(node.callee.object)) {
      const argument = (node.arguments as unknown[])[0]
      const name = isNode(argument) && (argument.type === 'StringLiteral' || argument.type === 'Literal') && typeof argument.value === 'string' ? argument.value
        : isNode(argument) && argument.type === 'TemplateLiteral' && !(argument.expressions as unknown[]).length
          ? ((argument.quasis as Node[])[0]?.value as { cooked?: string })?.cooked : undefined
      if (name === undefined) dynamic = true
      else names.add(name)
    }
    if (member(node, 'resources') && !(parent && member(parent, 'url') && parent.object === node)) dynamic = true
    // An aliased or destructured resources capability cannot be closed by literal-call inspection.
    if (node.type === 'Identifier' && node.name === 'resources' && parent
      && !(member(parent, 'url') && parent.object === node) && !(member(parent, 'resources') && parent.property === node)
      && !['ObjectProperty', 'Property', 'FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(parent.type)) dynamic = true
    for (const value of Object.values(node)) {
      if (isNode(value)) visit(value, node)
      else if (Array.isArray(value)) for (const child of value) if (isNode(child)) visit(child, node)
    }
  }
  if (isNode(ast)) visit(ast)
  return { names: [...names], dynamic }
}

export interface ComponentReferenceCapture {
  sourceOwners(implementation: ComponentImplementation, project?: CourseProjectV10): ReturnType<typeof liveSourceOwners>
  sourceResourceReferences(implementation: ComponentImplementation, project?: CourseProjectV10): SourceResources
  componentAssetIds(instance: ComponentInstance, definition: ComponentDefinition, project?: CourseProjectV10): string[]
}

/** A Word or PPT field consumes the workbook even if no table is on canvas.
 * The source of truth is the original's explicit bindings, never displayed text. */
export function includeAssetDependencies(ids: Set<string>, assets: CourseProjectV10['assets']) {
  for (const id of ids) {
    for (const file of assets[id]?.programDirectory?.files ?? []) ids.add(file.assetId)
    const cells = assets[id]?.officeCells
    if (cells) for (const cell of Object.values(cells)) ids.add(cell.assetId)
  }
  return ids
}

/** IDs inside OOXML identify fields, not assets. Keep the field IDs unchanged. */
export function rebindCopiedAsset(original: ComponentAsset, ids: ReadonlyMap<string, string>): ComponentAsset {
  const asset = structuredClone(original)
  for (const file of asset.programDirectory?.files ?? []) file.assetId = ids.get(file.assetId) ?? file.assetId
  if (asset.officeCells) for (const cell of Object.values(asset.officeCells)) cell.assetId = ids.get(cell.assetId) ?? cell.assetId
  return asset
}

/** The editor must check the same locked readers as asset.replace, including
 * presentation states and indirect source dependencies. New instances in
 * the current operation have no pre-existing lock to protect. */
export function lockedAssetReader(project: CourseProjectV10, assetId: string, references: ComponentReferenceCapture,
  before = project): ComponentInstance | undefined {
  for (const instance of Object.values(project.instances)) {
    if (!before.instances[instance.id] || !componentIsLocked(project, instance.id)) continue
    const versions = [instance, ...componentContainers(project).flatMap(surface => surface.presentation?.states.flatMap(state => {
      const override = state.overrides[instance.id]
      return override ? [{ ...instance, ...(override.data !== undefined ? { data: override.data } : {}),
        ...(override.authoring !== undefined ? { authoring: override.authoring } : {}) }] : []
    }) ?? [])]
    if (versions.some(value => references.componentAssetIds(value, project.definitions[instance.definitionId]).includes(assetId))) return instance
  }
}

/** Fixed project/resources preparation only. Recreate after edits or resource changes.
 * Presentation snapshots share syntax, while each project and source keeps its own identities. */
export function createComponentReferenceCapture(project: CourseProjectV10, resources?: DocumentResources): ComponentReferenceCapture {
  const syntax = new Map<string, SourceSyntaxNode | undefined>()
  const imports = new Map<string, string[] | undefined>()
  const resourceSyntax = new Map<string, ResourceSyntax>()
  const projects = new Map<CourseProjectV10['definitions'], {
    owners: Map<ComponentImplementation, ReturnType<typeof liveSourceOwners>>
    resources: Map<CourseProjectV10['assets'], Map<ComponentImplementation, SourceResources>>
  }>()
  const capture = (current: CourseProjectV10) => {
    let value = projects.get(current.definitions)
    if (!value) { value = { owners: new Map(), resources: new Map() }; projects.set(current.definitions, value) }
    let references = value.resources.get(current.assets)
    if (!references) { references = new Map(); value.resources.set(current.assets, references) }
    return { owners: value.owners, resources: references }
  }
  const readSyntax = (text: string) => {
    if (!syntax.has(text)) syntax.set(text, parseSourceSyntax(text))
    return syntax.get(text)
  }
  const sourceOwners: ComponentReferenceCapture['sourceOwners'] = (implementation, current = project) => {
    const values = capture(current).owners
    let owners = values.get(implementation)
    if (!owners) { owners = liveSourceOwners(current, implementation, resources, imports, readSyntax); values.set(implementation, owners) }
    return owners
  }
  const resourceReferences: ComponentReferenceCapture['sourceResourceReferences'] = (implementation, current = project) => {
    const values = capture(current).resources
    let result = values.get(implementation)
    if (result) return result
    if (implementation.kind !== 'source') result = { assetIds: [], dynamic: false }
    else {
      const ids = new Set<string>(), owners = sourceOwners(implementation, current)
      let dynamic = !owners.sources.has(implementation)
      for (const [owner, texts] of owners.sources) {
        Object.values(owner.resourceBindings ?? {}).forEach(id => ids.add(id))
        for (const text of texts) {
          let analyzed = resourceSyntax.get(text)
          if (!analyzed) { analyzed = sourceResourceSyntax(readSyntax(text)); resourceSyntax.set(text, analyzed) }
          for (const name of analyzed.names) ids.add(owner.resourceBindings?.[name] ?? name)
          dynamic ||= analyzed.dynamic
        }
      }
      if (dynamic) for (const asset of Object.values(current.assets)) {
        if (!asset.programFileVersion && asset.mimeType !== storyboardArchiveMime) ids.add(asset.id)
      }
      result = { assetIds: [...ids], dynamic }
    }
    values.set(implementation, result)
    return result
  }
  return { sourceOwners, sourceResourceReferences: resourceReferences,
    componentAssetIds(instance, definition, current = project) {
      const implementation = instance.implementationOverride ?? definition.implementation
      const dependencies = [...sourceOwners(implementation, current).definitions].flatMap(id => Object.hasOwn(current.definitions, id)
        ? sourceAssetIds(current.definitions[id].implementation) : [])
      const overrides = (instance.container?.presentation?.states ?? []).flatMap(state => Object.entries(state.overrides).flatMap(([id, override]) => {
        const target = current.instances[id], targetDefinition = target && current.definitions[target.definitionId]
        return target && targetDefinition ? componentAssetIds({ ...target, ...override, frame: target.frame }, targetDefinition) : []
      }))
      const ids = new Set([...componentAssetIds(instance, definition), ...dependencies, ...resourceReferences(implementation, current).assetIds, ...overrides])
      return [...includeAssetDependencies(ids, current.assets)]
    },
  }
}

/** Literal resource lookups are closed; computed/aliased API access keeps its existing fallback range. */
export function sourceResourceReferences(implementation: ComponentImplementation, project: CourseProjectV10, resources?: DocumentResources): SourceResources {
  return createComponentReferenceCapture(project, resources).sourceResourceReferences(implementation)
}

function isWebInstance(instance: ComponentInstance, definition: ComponentDefinition): boolean {
  const implementation = instance.implementationOverride ?? definition.implementation
  // A Web-derived source still consumes its formal Web data bindings. Its
  // professional identity does not replace the effective custom renderer.
  const key = implementation.kind === 'builtin' ? implementation.key : componentDefinitionBuiltinKey(definition)
  return key === 'guoling.web' || key === 'guoling.html-program'
}

/** Author records keep tokens; only the author's declared binding values are identities. */
export function authoringAssetIds(authoring: ComponentInstance['authoring']): string[] {
  const ids = Object.values(authoring?.resourceBindings ?? {})
  ids.push(...embeddedSourceIds(authoring))
  if (authoring?.programView) ids.push(authoring.programView.assetId)
  if (authoring?.programOriginal) for (const file of authoring.programOriginal.files) ids.push(file.assetId)
  return ids
}

/** Local stops follow their owner. Only a copied peer gets a new destination. */
export function rebindProgramBookmarks(authoring: NonNullable<ComponentInstance['authoring']>, ids: ReadonlyMap<string, string>) {
  if (!authoring.programBookmarks?.some(mark => mark.instanceId && ids.has(mark.instanceId))) return authoring
  return { ...authoring, programBookmarks: authoring.programBookmarks.map(mark =>
    mark.instanceId ? { ...mark, instanceId: ids.get(mark.instanceId) ?? mark.instanceId } : mark) }
}

export function rebindAuthoringAssets(authoring: ComponentInstance['authoring'], identities: LibraryIdentityMap): ComponentInstance['authoring'] {
  if (!authoring) return authoring
  const result = { ...rebindProgramBookmarks(authoring, identities.instances) }
  if (authoring.resourceBindings) result.resourceBindings = Object.fromEntries(Object.entries(authoring.resourceBindings)
    .map(([token, id]) => [token, identities.assets.get(id) ?? id]))
  const rebind = <T extends { assetId: string }>(link: T) => ({ ...link, assetId: identities.assets.get(link.assetId) ?? link.assetId })
  if (authoring.records && Object.values(authoring.records).some(record => record.workbookField))
    result.records = Object.fromEntries(Object.entries(authoring.records).map(([key, record]) =>
      [key, record.workbookField ? { ...record, workbookField: rebind(record.workbookField) } : record]))
  if (authoring.workbook) result.workbook = rebind(authoring.workbook)
  if (authoring.workbookProgram) result.workbookProgram = workbookProgramLinks(programWorkbooks(authoring).map(rebind))
  if (authoring.officeView) result.officeView = rebind(authoring.officeView)
  if (authoring.designView) result.designView = rebind(authoring.designView)
  if (authoring.programView) result.programView = rebind(authoring.programView)
  if (authoring.programOriginal) result.programOriginal = { ...authoring.programOriginal,
    files: authoring.programOriginal.files.map(rebind) }
  if (authoring.programLink?.managedAssetIds) result.programLink = { ...authoring.programLink,
    managedAssetIds: authoring.programLink.managedAssetIds.flatMap(id => identities.assets.get(id) ?? []) }
  return result
}

export function webAssetIds(instance: ComponentInstance, definition: ComponentDefinition): string[] {
  if (!isWebInstance(instance, definition)) return []
  const data = instance.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  const bindings = data.resourceBindings
  return bindings && typeof bindings === 'object' && !Array.isArray(bindings)
    ? Object.values(bindings).filter((value): value is string => typeof value === 'string') : []
}

/** The existing parameter editor treats these explicit schema formats as asset IDs. Ordinary business strings stay content. */
function mapSchemaAssets(value: JsonValue, schema: JsonValue | undefined, resolve: (assetId: string) => string): JsonValue {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return value
  if ((schema.format === 'image' || schema.format === 'image-asset') && typeof value === 'string') return value ? resolve(value) : value
  if (Array.isArray(value)) return value.map(item => mapSchemaAssets(item, schema.items, resolve))
  if (!value || typeof value !== 'object' || !schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) return value
  const properties = schema.properties
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, mapSchemaAssets(item, properties[name], resolve)]))
}

function schemaAssetIds(instance: ComponentInstance, definition: ComponentDefinition): string[] {
  const ids = new Set<string>()
  mapSchemaAssets(instance.data, definition.dataSchema, id => { ids.add(id); return id })
  return [...ids]
}

/** The reference token stays in HTML/CSS. Only the formal binding value is an asset identity. */
export function rebindWebAssets(instance: ComponentInstance, definition: ComponentDefinition, identities: LibraryIdentityMap): ComponentInstance {
  instance = remapDesignLayerJumps(instance, id => identities.surfaces.get(id) ?? id)
  if (instance.authoring) instance = { ...instance, authoring: rebindAuthoringAssets(instance.authoring, identities) }
  if (definition.dataSchema) instance = { ...instance, data: mapSchemaAssets(instance.data, definition.dataSchema, id => identities.assets.get(id) ?? id) }
  if (!isWebInstance(instance, definition)) return instance
  const data = instance.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) return instance
  const bindings = data.resourceBindings
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return instance
  return { ...instance, data: { ...data, resourceBindings: Object.fromEntries(Object.entries(bindings)
    .map(([token, id]) => [token, typeof id === 'string' ? identities.assets.get(id) ?? id : id])) } }
}

/** Formal declarations remain references even when their resource bytes are unavailable. */
export function sourceAssetIds(implementation: ComponentImplementation): string[] {
  return implementation.kind === 'source' ? Object.values(implementation.resourceBindings ?? {}) : []
}

/** Shared by library/clipboard closure and the Driver's live resource consumer. */
export function componentAssetIds(instance: ComponentInstance, definition: ComponentDefinition,project?:CourseProjectV10,resources?:DocumentResources): string[] {
  if (project) return createComponentReferenceCapture(project, resources).componentAssetIds(instance, definition)
  const implementation=instance.implementationOverride ?? definition.implementation,key=componentDefinitionBuiltinKey(definition)
  return [...new Set([...(key ? professionalAssetIds(instance.data,key):[]), ...schemaAssetIds(instance, definition), ...webAssetIds(instance, definition), ...authoringAssetIds(instance.authoring),
    ...sourceAssetIds(implementation), ...componentBackgroundAssetIds(instance.container?.background),
    ...(instance.container?.presentation?.states ?? []).flatMap(state => [...componentBackgroundAssetIds(state.background),
      ...Object.values(state.overrides).flatMap(override => authoringAssetIds(override.authoring))])])]
}

/** Declared native interaction fields use the professional rule parser, never string substitution. */
export function interactionReferenceTargets(instance: ComponentInstance, definition: ComponentDefinition): ReturnType<typeof declaredTargets> {
  const jumps = instance.authoring?.designView?.layerJumps
  if (jumps) return [...new Set(Object.values(jumps))].map(surfaceId => ({ kind: 'surface', surfaceId }))
  const key = componentDefinitionBuiltinKey(definition)
  if (key === 'guoling.feedback' || key === 'guoling.visibility') {
    const data = (key === 'guoling.feedback' ? feedbackDataSchema : visibilityDataSchema).parse(instance.data)
    return data.target.kind === 'project' ? [] : [data.target]
  }
  if (key !== 'guoling.interactions') return []
  const targets: ReturnType<typeof declaredTargets> = []
  for (const rule of componentInteractionDataSchema.parse(instance.data).rules) {
    if ('nodeId' in rule.trigger) targets.push({ kind: 'instance', instanceId: rule.trigger.nodeId })
    for (const condition of rule.conditions) if (condition.type === 'scene.in') {
      targets.push(...condition.sceneIds.map(surfaceId => ({ kind: 'surface' as const, surfaceId })))
    }
    for (const { action } of rule.actions) {
      if ('nodeId' in action) targets.push({ kind: 'instance', instanceId: action.nodeId })
      if (action.type === 'scene.go') targets.push({ kind: 'surface', surfaceId: action.sceneId })
      if (action.type === 'location.go') targets.push({ kind: 'surface', surfaceId: action.locationId })
    }
  }
  return targets
}

export function rebindInteractionReferences(instance: ComponentInstance, definition: ComponentDefinition,
  instanceTarget: (id: string) => string, surfaceTarget: (id: string) => string,
  ruleIdentities?: { rules?: ReadonlyMap<string, string>; actions?: ReadonlyMap<string, string>; stateKeys?: ReadonlyMap<string, string> }): ComponentInstance {
  if (instance.authoring?.designView?.layerJumps) return remapDesignLayerJumps(instance, surfaceTarget)
  const key = componentDefinitionBuiltinKey(definition)
  if (key === 'guoling.feedback' || key === 'guoling.visibility') {
    const data = (key === 'guoling.feedback' ? feedbackDataSchema : visibilityDataSchema).parse(instance.data)
    const target = data.target.kind === 'instance' ? { ...data.target, instanceId: instanceTarget(data.target.instanceId) }
      : data.target.kind === 'surface' ? { ...data.target, surfaceId: surfaceTarget(data.target.surfaceId) } : data.target
    return { ...instance, data: { ...data, target, stateKey: ruleIdentities?.stateKeys?.get(data.stateKey) ?? data.stateKey } }
  }
  if (key !== 'guoling.interactions') return instance
  const references = interactionReferenceTargets(instance, definition)
  const instances = new Map(references.filter(target => target.kind === 'instance').map(target => [target.instanceId, instanceTarget(target.instanceId)]))
  const surfaces = new Map(references.filter(target => target.kind === 'surface').map(target => [target.surfaceId, surfaceTarget(target.surfaceId)]))
  return { ...instance, data: remapComponentInteractionData(instance.data, { instances, surfaces, ...ruleIdentities }) }
}

/** Declared professional asset fields only; ordinary strings are never identity references. */
export function professionalAssetIds(value: JsonValue,builtinKey?:string): string[] {
  const ids = new Set<string>()
  const visit = (current: JsonValue) => {
    if (Array.isArray(current)) { current.forEach(visit); return }
    if (!current || typeof current !== 'object') return
    for (const [key, item] of Object.entries(current)) {
      if ((key === 'assetId' || key === 'originalAssetId' || builtinKey==='guoling.navigation' && key==='backgroundAssetId') && typeof item === 'string' && item.length > 0) ids.add(item)
      else visit(item)
    }
  }
  visit(value)
  return [...ids]
}

export function rebindProfessionalAssets(value: JsonValue, identities: LibraryIdentityMap,builtinKey?:string): JsonValue {
  if (Array.isArray(value)) return value.map(item => rebindProfessionalAssets(item, identities,builtinKey))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    (key === 'assetId' || key === 'originalAssetId' || builtinKey==='guoling.navigation' && key==='backgroundAssetId') && typeof item === 'string'
      ? identities.assets.get(item) ?? item : rebindProfessionalAssets(item, identities,builtinKey)]))
}

export function declaredTargets(value: JsonValue): Array<{ kind: 'instance'; instanceId: string } | { kind: 'surface'; surfaceId: string }> {
  if (Array.isArray(value)) return value.flatMap(declaredTargets)
  if (!value || typeof value !== 'object') return []
  if (value.kind === 'instance' && typeof value.instanceId === 'string') return [{ kind: 'instance', instanceId: value.instanceId }]
  if (value.kind === 'surface' && typeof value.surfaceId === 'string') return [{ kind: 'surface', surfaceId: value.surfaceId }]
  return Object.values(value).flatMap(declaredTargets)
}

export function rebindDeclaredTargets(value: JsonValue, instanceId: (id: string) => string, surfaceId: (id: string) => string): JsonValue {
  if (Array.isArray(value)) return value.map(item => rebindDeclaredTargets(item, instanceId, surfaceId))
  if (!value || typeof value !== 'object') return value
  if (value.kind === 'instance' && typeof value.instanceId === 'string') return { ...value, instanceId: instanceId(value.instanceId) }
  if (value.kind === 'surface' && typeof value.surfaceId === 'string') return { ...value, surfaceId: surfaceId(value.surfaceId) }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rebindDeclaredTargets(item, instanceId, surfaceId)]))
}

export function sourceDependencyIds(instance: ComponentInstance): string[] {
  return instance.implementationOverride?.kind === 'source'
    ? Object.values(sourceModuleBindings(instance.implementationOverride)) : []
}

/** Author specifiers are scoped to this source owner; only values are software identities. */
export function sourceModuleBindings(implementation: Extract<ComponentImplementation, { kind: 'source' }>): Record<string, string> {
  return implementation.moduleBindings ?? Object.fromEntries((implementation.dependencies ?? []).map(id => [id, id]))
}
