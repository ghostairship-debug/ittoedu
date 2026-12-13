import { componentContainers, componentSurfaces } from '../../shared/contracts/component-platform/project'
import type { ComponentDefinition, ComponentEdit, ComponentInstance, ComponentFrame, JsonValue } from '../../shared/contracts/component-platform'
import type { FormulaAstNode } from '../../shared/contracts/native-v1'
import { normalizeDocumentText, type FlowInline } from '../../shared/document/content'
import { captureComponentOperation } from '../../core/drivers/courseV10Operations'
import { TEXT_DEFINITION, FORMULA_DEFINITION } from '../../components/text/adapters'
import { createFormulaComponentData, textComponentDataSchema } from '../../components/text/data'
import { IMAGE_DEFINITION, imageDataSchema } from '../../components/image'
import { SHAPE_DEFINITION, shapeDataSchema } from '../../components/shape'
import { TABLE_DEFINITION, parseTableData } from '../../components/table'
import { CHART_DEFINITION, chartDataSchema } from '../../components/chart'
import { VIDEO_DEFINITION, videoDataSchema } from '../../components/media'
import { INTERACTIONS_DEFINITION, remapComponentInteractionData } from '../interactions/componentInteractionAuthoring'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import type { DesignProductionStep } from '../authoring/productivity'
import type { PptxImportDraft, PptxGroupDraft, PptxRunLink } from '../../shared/workbench/pptxImport'
import { composeMatrices, rotationMatrix, scaleMatrix, translationMatrix } from '../../core/components/geometry'
import { pptxPageKey } from './pptxLinks'
import { withPptxCellRuns } from './pptxTableImport'
import { createImageNode, createShapeNode } from '../../core/tools/nativeNodeFactories'
import { sceneNodeToCourseLayerItem } from '../../shared/courseProjectModel'

type ParsedItem = PptxImportDraft['slides'][number]['items'][number]
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue

/** The parsed professional AST becomes the formula component's one editable source. */
function formulaSource(ast: FormulaAstNode): string {
  const text = (value: string) => value.replaceAll('\\', '\\backslash ').replaceAll('{', '\\{').replaceAll('}', '\\}')
  switch (ast.type) {
    case 'row': return ast.children.map(formulaSource).join(' ')
    case 'token': return /^[\p{L}\p{N}.]+$/u.test(ast.value) ? ast.value : `\\text{${text(ast.value)}}`
    case 'operator': return ast.value
    case 'fraction': return `\\frac{${formulaSource(ast.numerator)}}{${formulaSource(ast.denominator)}}`
    case 'root': return `\\sqrt${ast.index ? `[${formulaSource(ast.index)}]` : ''}{${formulaSource(ast.radicand)}}`
    case 'script': return `{${formulaSource(ast.base)}}${ast.subscript ? `_{${formulaSource(ast.subscript)}}` : ''}${ast.superscript ? `^{${formulaSource(ast.superscript)}}` : ''}`
    case 'fenced': return `\\left${ast.open === '{' ? '\\{' : ast.open || '.'}${formulaSource(ast.body)}\\right${ast.close === '}' ? '\\}' : ast.close || '.'}`
  }
}
function importedFrame(item: ParsedItem): ComponentFrame {
  const { x, y, width, height } = item.frame
  const radians = item.rotation * Math.PI / 180, c = Math.cos(radians), s = Math.sin(radians)
  // PPT placement rotates about the centre; V10 stores its exact parent transform.
  return { width, height, transform: [c, s, -s, c, x + width / 2 - c * width / 2 + s * height / 2,
    y + height / 2 - s * width / 2 - c * height / 2] }
}
function importedData(item: ParsedItem, links: PptxRunLink[] = []): { definition: ComponentDefinition; data: JsonValue } {
  if (item.kind !== 'native') throw new Error('对象没有可编辑的专业内容')
  const content = item.content
  switch (content.nativeType) {
    case 'text': {
      const { text, runs, style, flipX, flipY } = content.data
      const chars = Array.from(text)
      const cuts = [...new Set([0, chars.length, ...runs.flatMap(run => [run.start, run.end]), ...links.flatMap(link => [link.start, link.end])])].sort((a, b) => a - b)
      // DrawingML runs arrive in source order. Advance through them once, keeping
      // only currently overlapping overrides, even in heavily formatted decks.
      let cursor = 0, linkCursor = 0, active: typeof runs = []
      const inlines: FlowInline[] = cuts.slice(0, -1).map((from, index) => {
        const to = cuts[index + 1]!
        active = active.filter(run => run.end > from)
        while (cursor < runs.length && runs[cursor]!.start <= from) active.push(runs[cursor++]!)
        while (linkCursor < links.length && links[linkCursor]!.end <= from) linkCursor++
        const link = links[linkCursor]
        return { type: 'text', text: chars.slice(from, to).join(''),
          ...(active.length ? { style: Object.assign({}, ...active.map(run => run.style)) } : {}),
          ...(link && link.start <= from && link.end >= to ? { link: { href: link.href, ...(link.title ? { title: link.title } : {}) } } : {}) }
      })
      const { overflow, ...appearance } = style
      return { definition: TEXT_DEFINITION, data: json(textComponentDataSchema.parse({
        content: normalizeDocumentText({ inlines }), appearance: { ...appearance, flipX: flipX ?? false, flipY: flipY ?? false },
        sizing: { mode: overflow === 'auto-height' ? 'grow-height' : overflow === 'shrink' ? 'shrink-text' : 'fixed', minHeight: item.frame.height, overflow: 'visible' },
      })) }
    }
    case 'formula': {
      const data = createFormulaComponentData(crypto.randomUUID(), formulaSource(content.data.ast))
      data.appearance = { ...data.appearance, ...content.data.style }
      data.sizing = { mode: 'fixed', minHeight: item.frame.height, overflow: 'visible' }
      return { definition: FORMULA_DEFINITION, data: json(data) }
    }
    case 'image': {
      const data = content.data
      return { definition: IMAGE_DEFINITION, data: json(imageDataSchema.parse({ ...data, originalAssetId: data.assetId, alt: item.label })) }
    }
    case 'shape': return { definition: SHAPE_DEFINITION, data: json(shapeDataSchema.parse(content.data)) }
    case 'table': return { definition: TABLE_DEFINITION, data: json(parseTableData(withPptxCellRuns(content.data))) }
    case 'chart': return { definition: CHART_DEFINITION, data: json(chartDataSchema.parse(content.data)) }
    case 'video': return { definition: VIDEO_DEFINITION, data: json(videoDataSchema.parse({ ...content.data, title: item.label })) }
    default: throw new Error('此专业对象尚未提供导入适配')
  }
}
/** Stage one captured V10 batch; the caller commits through the existing Session. */
export function planPptxImportTransaction(target: CapturedCourseTarget, draft: PptxImportDraft, title: string,
  options: { canvas?: { width: number; height: number }; source?: { bytes: Uint8Array; filename: string } } = {}): DesignProductionStep {
  if (!draft.slides.length) throw new Error('没有可导入的页面')
  const { project } = target, edits: ComponentEdit[] = [], definitions = new Map<string, ComponentDefinition>(), ids = new Map<string, string>()
  const surfaces = draft.slides.map(() => crypto.randomUUID())
  const canvas = options.canvas ?? componentContainers(project).find(surface => surface.id === target.surfaceId)?.designSize ?? { width: 1280, height: 720 }
  const addDefinition = (definition: ComponentDefinition) => {
    const existing = project.definitions[definition.id]
    if (existing && (existing.implementation.kind !== 'builtin' || definition.implementation.kind !== 'builtin' || existing.implementation.key !== definition.implementation.key)) throw new Error(`专业组件身份已由另一实现占用：${definition.id}`)
    if (!existing) definitions.set(definition.id, definition)
  }
  const convert = (item: ParsedItem, page?: number): ComponentInstance | null => {
    try {
      const { definition, data } = importedData(item, draft.textLinks?.[item.layerItemId]); addDefinition(definition)
      const id = crypto.randomUUID(); ids.set(item.layerItemId, id)
      return { id, definitionId: definition.id, name: item.label, data, frame: importedFrame(item), style: { opacity: item.opacity },
        visible: item.visible, locked: item.locked, playbackInitialVisibility: item.playbackInitialVisibility }
    } catch (error) {
      draft.issues.push({ ...(page === undefined ? {} : { page }), type: '专业内容', message: `${item.label}：${error instanceof Error ? error.message : String(error)}；原件保留` })
      return null
    }
  }
  const groupDefinition = Object.values(project.definitions).find(def => def.implementation.kind === 'builtin' && def.implementation.key === 'guoling.group')
    ?? { id: project.definitions['guoling.group'] ? crypto.randomUUID() : 'guoling.group', title: '组合', role: 'content' as const,
      implementation: { kind: 'builtin' as const, key: 'guoling.group' } }
  function assemble(items: ParsedItem[], page?: number, visibility?: ReadonlyMap<string, string[]>) {
    const instances: ComponentInstance[] = [], rootIds: string[] = []
    const groups = new Map<string, ComponentInstance>()
    for (const item of items) {
      const instance = convert(item, page)
      if (!instance) continue
      const surfaceIds = visibility?.get(item.layerItemId)
      const scope = surfaceIds ? { visibility: { mode: 'include' as const, surfaceIds } } : {}
      let owner = rootIds, parent: PptxGroupDraft | undefined
      for (const group of draft.groupPaths?.[item.layerItemId] ?? []) {
        let node = groups.get(group.id)
        if (!node) {
          addDefinition(groupDefinition)
          const { width, height } = group
          const transform = composeMatrices(
            translationMatrix(group.x - (parent?.x ?? 0) + width / 2, group.y - (parent?.y ?? 0) + height / 2),
            rotationMatrix(group.rotation * Math.PI / 180), scaleMatrix(group.flipX ? -1 : 1, group.flipY ? -1 : 1),
            translationMatrix(-width / 2, -height / 2))
          node = { id: crypto.randomUUID(), name: group.name, definitionId: groupDefinition.id, data: {}, childIds: [],
            visible: group.visible, frame: { width, height, transform: [...transform] }, ...(parent ? {} : scope) }
          instances.push(node); owner.push(node.id); groups.set(group.id, node)
        }
        owner = node.childIds!
        parent = group
      }
      if (parent && instance.frame) {
        instance.frame.transform[4] -= parent.x
        instance.frame.transform[5] -= parent.y
      } else Object.assign(instance, scope)
      instances.push(instance); owner.push(instance.id)
    }
    return { instances, rootIds }
  }
  const sharedItems: ParsedItem[] = [], visibility = new Map<string, string[]>()
  const sharedPages = new Map<string, string[]>()
  const surfaceMap = new Map<string, string>()
  // A surface's own paint covers the global underlay. For slides with master
  // art put their backing layer *before* the art, scoped to the same pages.
  const backings = new Map<string, ParsedItem>()
  const layered = new Set<number>()
  draft.slides.forEach((slide, index) => {
    surfaceMap.set(pptxPageKey(slide.sourcePage ?? index + 1), surfaces[index]!)
    for (const key of new Set(slide.sharedKeys)) {
      if (!sharedPages.has(key)) sharedPages.set(key, [])
      sharedPages.get(key)!.push(surfaces[index]!)
    }
    if (!slide.sharedKeys?.length) return
    layered.add(index)
    const addBacking = (key: string, create: () => ParsedItem) => {
      let item = backings.get(key)
      if (!item) {
        item = create()
        backings.set(key, item)
        sharedItems.push(item)
        visibility.set(item.layerItemId, [])
      }
      visibility.get(item.layerItemId)!.push(surfaces[index]!)
    }
    const geometry = { x: 0, y: 0, ...canvas }
    if (project.global.underlay.length || project.background?.assetId || project.background?.paint
        || (project.background?.color ?? '#ffffff').toLowerCase() !== slide.backgroundColor.toLowerCase()) {
      addBacking('color:' + slide.backgroundColor, () => sceneNodeToCourseLayerItem(createShapeNode('rectangle', {
        ...geometry, name: '母版底色', style: { fillColor: slide.backgroundColor, fillOpacity: 1, borderOpacity: 0 },
      }), 0))
    }
    if (slide.backgroundAssetId) addBacking('image:' + slide.backgroundColor + ':' + slide.backgroundAssetId, () =>
      sceneNodeToCourseLayerItem(createImageNode({ ...geometry, name: '母版背景', assetId: slide.backgroundAssetId!, fit: 'stretch' }), 0))
  })
  for (const group of draft.shared ?? []) {
    const surfaceIds = sharedPages.get(group.key)
    if (!surfaceIds) continue
    for (const item of group.items) {
      sharedItems.push(item); visibility.set(item.layerItemId, surfaceIds)
    }
  }
  const shared = assemble(sharedItems.sort((a, b) => a.order - b.order), undefined, visibility)
  const pageInstances = draft.slides.map(slide => assemble([...slide.items].sort((a, b) => a.order - b.order), slide.sourcePage))
  // Page order, titles and backgrounds remain useful even when an empty page has
  // no objects, or a local professional object could not be carried across.
  for (const imported of draft.assets) edits.push({ type: 'asset.add', asset: structuredClone(imported.meta), bytes: imported.bytes })
  if (options.source) {
    const id = crypto.randomUUID()
    edits.push({ type: 'asset.add', asset: { id, path: `assets/${id}.pptx`, filename: options.source.filename,
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', byteLength: options.source.bytes.byteLength }, bytes: options.source.bytes })
  }
  const firstIndex = componentSurfaces(project).length
  for (const [index, slide] of draft.slides.entries()) {
    const surfaceId = surfaces[index]!, { instances, rootIds } = pageInstances[index]!
    const rules = (slide.interactions ?? []).filter(rule => {
      const valid = !('nodeId' in rule.trigger) || ids.has(rule.trigger.nodeId)
      if (!valid) draft.issues.push({ page: slide.sourcePage, type: '互动', message: `“${rule.name}”的触发对象无法导入，规则未附到其他对象` })
      return valid
    }).map(rule => ({ ...rule, actions: rule.actions.filter(({ action }) => {
      if (action.type === 'scene.go' && !surfaceMap.has(action.sceneId)) {
        draft.issues.push({ page: slide.sourcePage, type: '超链接', message: `“${rule.name}”的目标页未导入，已省略该跳转` })
        return false
      }
      return !('nodeId' in action) || ids.has(action.nodeId)
    }) })).filter(rule => rule.actions.length)
    if (rules.length) {
      addDefinition(INTERACTIONS_DEFINITION)
      const id = crypto.randomUUID()
      rootIds.push(id)
      instances.push({ id, definitionId: INTERACTIONS_DEFINITION.id, name: '导入互动',
        data: remapComponentInteractionData(json({ rules }), { instances: ids, surfaces: surfaceMap }),
        attachments: [{ instanceId: id, target: { kind: 'surface', surfaceId } }] })
    }
    edits.push({ type: 'surface.insert', index: firstIndex + index,
      surface: { id: surfaceId, kind: 'slide', title: slide.title || `${title} ${index + 1}`, childIds: [], designSize: canvas, background: layered.has(index) ? { mode: 'inherit' } : { mode: 'own', color: slide.backgroundColor,
        ...(slide.backgroundAssetId ? { assetId: slide.backgroundAssetId, fit: 'fill' } : {}) } } },
      { type: 'instance.insert', container: { kind: 'surface', surfaceId }, index: 0, instances, rootIds })
  }
  if (shared.instances.length) edits.push({ type: 'instance.insert', container: { kind: 'global', plane: 'underlay' }, index: project.global.underlay.length, ...shared })
  if (Object.keys(draft.sounds ?? {}).length) {
    const audio = project.media?.audio ?? { defaultMuted: false, masterVolume: 1, channelVolumes: { music: 1, narration: 1, sfx: 1, ui: 1, video: 1 }, sounds: {}, narrationDucking: { enabled: false, musicVolume: .25, fadeMs: 300 } }
    edits.push({ type: 'project.media.set', media: { audio: { ...audio, sounds: { ...audio.sounds, ...draft.sounds } } } })
  }
  edits.unshift(...[...definitions.values()].map(definition => ({ type: 'definition.set' as const, definition })))
  return { ...captureComponentOperation(project, edits), documentId: target.documentId, epoch: target.epoch, createdSurfaceId: surfaces[0], originSurfaceId: target.surfaceId }
}
