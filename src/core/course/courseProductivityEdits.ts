import { componentContainers, componentContainerForInstance, componentSurface } from '../../shared/contracts/component-platform/project'
import { documentTextContentSchema, normalizeDocumentText, type FlowInline, type FlowTextContent } from '../../shared/document/content'
import type { ComponentInstance, ComponentSurface, CourseProjectV10, JsonValue } from '../../shared/contracts/component-platform/project'
import { componentIsLocked, componentDefinitionBuiltinKey } from '../../shared/contracts/component-platform/project'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { equalComponentValue } from '../../shared/componentValue'
import { duplicateSurfaceEdits, type CourseSurfaceCopyOptions } from './courseSurfaceStructure'
import { courseWebText } from './courseWebText'
import { applyTextRunEdits, planTextRunRemap } from '../../shared/textRuns'
import type { TextRun } from '../../shared/contracts/native-v1/types'
import { disclosureDataSchema } from '../../components/disclosure'
import { popoverDataSchema } from '../../components/popover'
import { inputDataSchema } from '../../components/input/data'
import { feedbackDataSchema } from '../../components/input/behaviors'
import type { ZodType } from 'zod'

export type ProductivityScope = 'page' | 'surface' | 'course'
export type ColorProperty = 'text' | 'fill' | 'stroke' | 'background' | 'all'
export type ProductivityRequest = { kind: 'text'; scope: ProductivityScope; find: string; replacement: string } | { kind: 'color'; scope: ProductivityScope; tokenId: string; property: ColorProperty }
export interface ProductivityPreviewItem { id: string; target: string; owner: string; property: string; oldValue: string; newValue: string }
export interface CourseProductivityPreview { projectId: string; revision: number; surfaceId: string | null; request: ProductivityRequest; items: ProductivityPreviewItem[]; unsupported: string[] }
type Field = ProductivityPreviewItem & {
  color?: ColorProperty; segmentAttributes?: FlowInline; surfaceId?: string; instanceId?: string; stateTitle?: string
  wholeText?: FlowTextContent; dataPath?: string[]
  write(value: string, replacement?: { find: string; replacement: string }): void
}
const colors: Record<string, ColorProperty> = { color: 'text', textColor: 'text', fill: 'fill', fillColor: 'fill', borderColor: 'stroke', stroke: 'stroke', strokeColor: 'stroke', backgroundColor: 'background', highlightColor: 'background' }
const textKeys = new Set(['text', 'title', 'label', 'name', 'placeholder', 'altText', 'caption', 'citation', 'body', 'header'])
// These controls render strings whose names also occur in non-text author data.
// Read the component's declared default when an older GLX omitted the property.
const interactionTemplateText: Readonly<Record<string, Record<string, ZodType<string>>>> = {
  'guoling.disclosure': { content: disclosureDataSchema.shape.content },
  'guoling.popover': { content: popoverDataSchema.shape.content, closeLabel: popoverDataSchema.shape.closeLabel },
  'guoling.input': { submitLabel: inputDataSchema.shape.submitLabel },
  'guoling.feedback': { pending: feedbackDataSchema.shape.pending, correct: feedbackDataSchema.shape.correct,
    incorrect: feedbackDataSchema.shape.incorrect, neutral: feedbackDataSchema.shape.neutral },
}

function sameTextAttributes(left: FlowInline, right: FlowInline) {
  return equalComponentValue({ ...left, text: '' }, { ...right, text: '' })
}

function isTextContent(value: object): value is FlowTextContent {
  return 'inlines' in value && documentTextContentSchema.safeParse(value).success
}

function fields(document: CourseProjectV10, target: { surfaceId: string | null }, scope: ProductivityScope, template = false, includeText = true) {
  const result: Field[] = [], unsupported: string[] = []
  const remix = template && scope === 'page'
  const pending: (() => void)[] = []
  // Keep the public template references and ordinary preview paths. GLX IDs
  // and author keys may contain separators, so escape each segment first.
  const fieldId = (path: string[]) => template ? JSON.stringify(path)
    : path.map(part => part.replaceAll('~', '~0').replaceAll('/', '~1')).join('/')
  if (target.surfaceId && !componentSurface(document, target.surfaceId)) throw new Error('捕获页面已不存在')
  const add = <T extends object, K extends keyof T>(object: T, key: K & string, id: string, owner: string, label: string, color?: ColorProperty, defaultValue?: string) => {
    const value = object[key] === undefined ? defaultValue : object[key]
    if (typeof value !== 'string') return
    result.push({ id, owner, target: label, property: key, oldValue: value, newValue: '', color, write(next) { Object.assign(object, { [key]: next }) } })
  }
  const rich = (content: FlowTextContent, id: string, owner: string, label: string, dataPath?: string[]) => {
    // A styled text box has always been a single page-remix slot. Formulae
    // stay in place and only their neighbouring text runs become editable.
    if (remix && content.inlines.every(inline => inline.type === 'text')) {
      result.push({ id, owner, target: label, property: '正文', oldValue: content.inlines.map(inline => inline.text).join(''),
        newValue: '', wholeText: content, dataPath,
        write(text) { content.inlines = replaceCourseRemixText(content, text).inlines } })
      return
    }
    if (remix) unsupported.push(`${label}：保留公式，可分段改写相邻文字`)
    let group: Extract<FlowInline, { type: 'text' }>[] = [], groupIndex = 0
    const first = content.inlines[0]
    const mixed = template && first && content.inlines.some(inline => inline.type !== 'text' || !sameTextAttributes(first, inline))
    const flush = () => {
      if (!group.length) return
      const original = group, value = original.map(inline => inline.text).join(''); group = []
      result.push({ id: `${id}/text/${groupIndex++}`, owner, target: label, property: '正文', oldValue: value, newValue: '',
        ...(mixed ? { segmentAttributes: structuredClone({ ...original[0]!, text: '' }) } : {}), write(next, replacement) {
        const start = content.inlines.indexOf(original[0]!)
        if (start < 0) throw new Error('正文目标已变化')
        if (!replacement) {
          const replaced = replaceCourseRemixText({ inlines: original }, next)
          content.inlines.splice(start, original.length, ...replaced.inlines)
          return
        }
        const atoms = original.flatMap(inline => Array.from(inline.text).map(text => ({ ...inline, text })))
        const offsets: number[] = []
        for (let offset = value.indexOf(replacement.find); offset >= 0; offset = value.indexOf(replacement.find, offset + replacement.find.length)) offsets.push(offset)
        for (const offset of offsets.reverse()) {
          const from = Array.from(value.slice(0, offset)).length, length = Array.from(replacement.find).length
          const source = atoms[from] ?? original[0]!
          atoms.splice(from, length, ...Array.from(replacement.replacement).map(text => ({ ...source, text })))
        }
        content.inlines.splice(start, original.length, ...normalizeDocumentText({ inlines: atoms }).inlines)
      } })
    }
    for (const inline of content.inlines) {
      if (inline.type !== 'text') { flush(); continue }
      if (template && group.length && !sameTextAttributes(group[0]!, inline)) flush()
      group.push(inline)
    }
    flush()
    if (template && !content.inlines.length) result.push({ id: `${id}/text/0`, owner, target: label, property: '正文', oldValue: '', newValue: '',
      write(text) { content.inlines = replaceCourseRemixText(content, text).inlines } })
    if (content.inlines.length) result.push({ id: `${id}/color`, owner, target: label, property: '全文颜色', color: 'text', oldValue: [...new Set(content.inlines.map(inline => inline.style?.color).filter(Boolean))].join(' / ') || '默认文字色', newValue: '', write(value) { for (const inline of content.inlines) inline.style = { ...inline.style, color: value } } })
  }
  const visit = (value: unknown, path: string[], owner: string, label: string, style: boolean, dataPath?: string[]) => {
    if (!value || typeof value !== 'object') return
    if (isTextContent(value)) { rich(value, fieldId(path), owner, label, dataPath); return }
    if (Array.isArray(value)) {
      value.forEach((child, index) => {
        const key = template && child && typeof child.id === 'string' ? '@' + child.id : String(index)
        visit(child, [...path, key], owner, label, style, dataPath && [...dataPath, String(index)])
      })
      return
    }
    const object = value as Record<string, unknown>
    for (const [key, child] of Object.entries(object)) {
      if (key === 'source' || key === 'props' || key === 'metadata' || key.endsWith('Id') || key.endsWith('Ids')) continue
      if (colors[key] && typeof child === 'string') add(object, key, fieldId([...path, key]), owner, label, colors[key])
      else if (!style && textKeys.has(key) && typeof child === 'string') add(object, key, fieldId([...path, key]), owner, label)
      else visit(child, [...path, key], owner, label, style, dataPath && [...dataPath, key])
    }
  }
  const visitData = (item: Partial<Pick<ComponentInstance, 'data' | 'authoring'>>, path: string[], owner: string,
    label: string, builtinKey: string, base?: ComponentInstance) => {
    const value = item.data
    if (includeText && (builtinKey === 'guoling.web' || builtinKey === 'guoling.html-program')) {
      const finish = courseWebText(item, slot => result.push({
        id: fieldId([...path, 'html', slot.key]), owner, target: slot.context ? label + ' · ' + slot.context : label, property: '网页正文',
        oldValue: slot.original, newValue: '', write: slot.write,
      }), base, message => unsupported.push(`${owner} · ${label} · ${message}`))
      if (finish) pending.push(finish)
    }
    // Keep numeric paths for existing whole-text consumers. Field identity
    // still follows the item's semantic key when a row or cell moves.
    visit(value, path, owner, label, false, remix && !base ? [] : undefined)
    if (!template || !value || typeof value !== 'object' || Array.isArray(value)) return
    for (const [key, schema] of Object.entries(interactionTemplateText[builtinKey] ?? {})) {
      const field = schema.safeParse(value[key])
      if (field.success) add(value, key, fieldId([...path, key]), owner, label, undefined, field.data)
    }
  }
  // Follow the author tree once. A local starting point can still inherit a
  // lock from outside the requested scope.
  const locks = new Map<string, boolean>()
  const instance = (id: string, owner: string, surfaceId?: string, parentLocked?: boolean, inFlow?: boolean) => {
    if (locks.has(id)) return
    const item = document.instances[id]; if (!item) return
    const locked = parentLocked === undefined ? componentIsLocked(document, id) : parentLocked || !!item.locked
    locks.set(id, locked)
    const definition = document.definitions[item.definitionId]
    const builtinKey = componentDefinitionBuiltinKey(definition)
    const firstField = result.length
    if (template && item.container && !surfaceId) surfaceId = id
    if (template && item.container) owner = item.name ?? definition?.title ?? owner
    const label = template ? item.name ?? definition?.title ?? item.definitionId : `${item.name ?? definition?.title ?? item.definitionId} (${id})`
    // Only presentation overrides use the unqualified state/ prefix.
    const prefix = !template && id === 'state' ? ['instance', id] : [id]
    if (locked) {
      if (builtinKey === 'guoling.text' && (inFlow ?? (componentContainerForInstance(document, id)?.kind === 'flow'))
        && item.data && typeof item.data === 'object' && !Array.isArray(item.data)) visit(item.data.content, [...prefix, 'data', 'content'], owner, label, false)
      else unsupported.push(`${owner} · ${label}：对象已锁定`)
    }
    else if (!builtinKey) unsupported.push(`${owner} · ${label}：自定义组件的数据和源码保留原样`)
    else {
      if (template && !remix && item.container) add(item, 'name', `${id}/name`, owner, '页面名称')
      visitData(item, [...prefix, 'data'], owner, label, builtinKey)
      visit(item.style, [...prefix, 'style'], owner, label, true)
      visit(item.flowLayout?.caption, [...prefix, 'flowLayout', 'caption'], owner, label, false)
    }
    if (template) for (let i = firstField; i < result.length; ++i) Object.assign(result[i]!, { surfaceId, instanceId: id })
    const childFlow = item.container ? item.container.kind === 'flow' : inFlow
    item.childIds?.forEach(child => instance(child, owner, surfaceId, locked, childFlow))
  }
  const visitChildren = (surface: Readonly<ComponentSurface>) => {
    const locked = locks.get(surface.id) ?? componentIsLocked(document, surface.id)
    surface.childIds.forEach(id => instance(id, surface.title, surface.id, locked, surface.kind === 'flow'))
  }
  const background = (object: { background?: { mode?: 'inherit' | 'own'; color?: string } }, surfaceId: string | null, owner: string) => {
    const id = surfaceId === null ? 'project/background' : fieldId(surfaceId === 'project' ? ['surface', surfaceId, 'background'] : [surfaceId, 'background'])
    result.push({ id, owner, target: '背景', property: 'backgroundColor', color: 'background', oldValue: object.background?.color ?? document.background?.color ?? '#ffffff', newValue: '', write(color) { object.background = { ...object.background, mode: 'own', color } } })
  }
  if (template && !remix) add(document, 'title', 'project/title', '整课', '作品名称')
  if (scope === 'course' || !target.surfaceId) background(document, null, '整课')
  if (scope === 'course') document.rootIds.forEach(id => instance(id, document.instances[id]?.name ?? '作品'))
  else if (!target.surfaceId) {
    const root = document.entry?.rootInstanceId
    ;(root ? [root] : document.rootIds).forEach(id => instance(id, document.instances[id]?.name ?? '作品'))
  }
  const surfaces = componentContainers(document)
  if (remix && target.surfaceId) visitChildren(referenceSurface(document, target.surfaceId))
  for (const surface of surfaces) {
    if (scope !== 'course' && surface.id !== target.surfaceId && !(remix && locks.has(surface.id))) continue
    if (!remix && !locks.has(surface.id)) visitChildren(surface)
    background(document.instances[surface.id]!.container!, surface.id, surface.title)
    if (scope === 'course' || remix) for (const state of surface.presentation?.states ?? []) {
      // Presentation overrides affect paint and data, never ownership or locks.
      const owner = `${surface.title} · ${state.title}`
      for(const [id,override] of Object.entries(state.overrides)) {
        if (remix && !locks.has(id)) continue
        const item=document.instances[id];if(!item)continue
        const definition=document.definitions[item.definitionId]
        const label = template ? item.name ?? definition?.title ?? item.definitionId : `${item.name ?? definition?.title ?? item.definitionId} (${id})`
        if (locks.get(id) ?? componentIsLocked(document, id)) { unsupported.push(`${owner} · ${label}：对象已锁定`); continue }
        const builtinKey = componentDefinitionBuiltinKey(definition)
        if(!builtinKey)continue
        const prefix=['state',surface.id,state.id,id]
        const firstField = result.length
        visitData(override, [...prefix, 'data'], owner, label, builtinKey, item)
        visit(override.style, [...prefix, 'style'], owner, label, true)
        if (template) for (let i = firstField; i < result.length; ++i)
          Object.assign(result[i]!, { surfaceId: surface.id, instanceId: id, stateTitle: state.title })
      }
    }
  }
  if (scope !== 'page') for (const id of [...document.global.underlay, ...document.global.overlay]) instance(id, '整课全局')
  return { fields: result, unsupported, finish() { for (const apply of pending) apply() } }
}

function collectProductivityChanges(project: CourseProjectV10, surfaceId: string | null, request: ProductivityRequest) {
  if (request.kind === 'text' && !request.find) throw new Error('请输入查找文字')
  const color = request.kind === 'color' ? project.designTokens?.colors.find(token => token.id === request.tokenId)?.color : undefined
  if (request.kind === 'color' && !color) throw new Error('项目颜色已失效，请重新选择')
  const collected = fields(project, { surfaceId }, request.scope, false, request.kind === 'text')
  const items = collected.fields.flatMap(field => {
    if (request.kind === 'text' ? field.color || !field.oldValue.includes(request.find) : !field.color || (request.property !== 'all' && field.color !== request.property)) return []
    const newValue = request.kind === 'text' ? field.oldValue.split(request.find).join(request.replacement) : color!
    return newValue === field.oldValue ? [] : [{ id: field.id, target: field.target, owner: field.owner, property: field.property, oldValue: field.oldValue, newValue }]
  })
  return { collected, items }
}
export function createCourseProductivityPreview(project: CourseProjectV10, surfaceId: string | null, request: ProductivityRequest): CourseProductivityPreview {
  const { collected, items } = collectProductivityChanges(project, surfaceId, request)
  return { projectId: project.id, revision: project.revision, surfaceId, request: { ...request }, items, unsupported: collected.unsupported }
}
function changedFields(before: unknown, after: unknown, path: string[], write: (path: string[], value: JsonValue) => void): void {
  if (equalComponentValue(before, after)) return
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object' || isTextContent(after)
    || Array.isArray(before) !== Array.isArray(after) || Array.isArray(after) && (before as unknown[]).length !== after.length) { write(path, after as JsonValue); return }
  for (const [key, value] of Object.entries(after)) changedFields((before as Record<string, unknown>)[key], value, [...path, key], write)
}

/** Scan and assemble formal edits for both the human preview and public intent entry. */
export function planCourseProductivityEdits(project: CourseProjectV10, surfaceId: string | null, request: ProductivityRequest, options: { selectedIds?: readonly string[]; previewItems?: readonly ProductivityPreviewItem[] } = {}) {
  const draft = structuredClone(project)
  const { collected, items: matches } = collectProductivityChanges(draft, surfaceId, request)
  if (options.previewItems && !equalComponentValue(matches, options.previewItems)) throw new Error('内容已变化，请重新预览')
  const matchIds = matches.map(item => item.id)
  const available = new Set(matchIds)
  const selectedIds = options.selectedIds ?? matchIds
  const selected = new Set(selectedIds)
  if (selected.size !== selectedIds.length || selectedIds.some(id => !available.has(id))) throw new Error('选择项无效，请重新预览')
  const items = matches.filter(item => selected.has(item.id))
  const editable = new Map(collected.fields.map(field => [field.id, field]))
  for (const item of items) editable.get(item.id)!.write(item.newValue, request.kind === 'text' ? request : undefined)
  collected.finish()
  return { edits: productivityEdits(project, draft), items, unsupported: collected.unsupported }
}

function productivityEdits(project: CourseProjectV10, draft: CourseProjectV10) {
  const edits: ComponentEdit[] = []
  if (project.title !== draft.title) edits.push({ type: 'project.title.set', title: draft.title })
  for (const [id, after] of Object.entries(draft.instances)) {
    const before = project.instances[id]!
    changedFields(before.data, after.data, [], (path, value) => edits.push({ type: 'data.set', instanceId: id, path, value }))
    if (after.authoring) changedFields(before.authoring, after.authoring, [], (path, value) => edits.push({ type: 'authoring.set', instanceId: id, path, value }))
    if (after.style) changedFields(before.style, after.style, [], (path, value) => edits.push({ type: 'style.set', instanceId: id, path, value }))
    if(!equalComponentValue(before.flowLayout,after.flowLayout))edits.push({type:'instance.flowLayout.set',instanceId:id,flowLayout:after.flowLayout ?? null})
  }
  if (!equalComponentValue(project.background, draft.background)) edits.push({ type: 'project.background.set', background: draft.background ?? null })
  for (const surface of componentContainers(draft)) {
    const before=componentSurface(project,surface.id)
    if (before && before.title !== surface.title) edits.push({ type: 'surface.title.set', surfaceId: surface.id, title: surface.title })
    if(!equalComponentValue(before?.background,surface.background))edits.push({type:'surface.background.set',surfaceId:surface.id,background:surface.background ?? null})
    if(!equalComponentValue(before?.presentation,surface.presentation))edits.push({type:'surface.presentation.set',surfaceId:surface.id,presentation:surface.presentation ?? null})
  }
  return edits
}

export function inspectCourseTemplateFields(project: CourseProjectV10, issues?: string[]) {
  const batch = fields(project, { surfaceId: null }, 'course', true)
  if (issues) issues.push(...batch.unsupported)
  return batch.fields
    .filter(field => !field.color)
    .map(field => ({ id: field.id, surfaceId: field.surfaceId, owner: field.owner, label: field.target, property: field.property, original: field.oldValue,
      ...(field.segmentAttributes ? { segmentAttributes: field.segmentAttributes } : {}) }))
}

export type CourseTemplateField = ReturnType<typeof inspectCourseTemplateFields>[number]

export function planCourseTemplateFieldEdits(project: CourseProjectV10, observed: ReadonlyMap<string, CourseTemplateField>,
  replacements: Readonly<Record<string, string>>) {
  const draft = structuredClone(project)
  const batch = fields(draft, { surfaceId: null }, 'course', true)
  const editable = new Map(batch.fields
    .filter(field => !field.color).map(field => [field.id, field]))
  for (const [reference, text] of Object.entries(replacements)) {
    const previous = observed.get(reference)
    if (!previous) throw new Error(`未知模板字段 ${reference}，请使用本次整课读取返回的字段引用。`)
    const field = editable.get(previous.id)
    const label = `${reference} · ${previous.owner} · ${previous.label}`
    if (!field || field.oldValue !== previous.original || previous.segmentAttributes && !equalComponentValue(previous.segmentAttributes, field.segmentAttributes))
      throw new Error(`${label} 已改变，请重新读取模板字段。`)
    if (field.oldValue === text) continue
    try { field.write(text) }
    catch (error) { throw new Error(`${label}：${error instanceof Error ? error.message : '无法填写文字'}`) }
  }
  batch.finish()
  return productivityEdits(project, draft)
}

export interface RemixSlot {
  id: string; fieldId: string; instanceId: string; dataPath: string[]; legacyId?: string; segmentAttributes?: FlowInline
  label: string; property: string; original: string; replacement: string; capacity: string; issue?: string
}
export interface CourseStyleRemixPreview { projectId: string; revision: number; sourceSceneId: string; sourceLabel: string; slots: RemixSlot[]; issues: string[] }
function referenceSurface(project: CourseProjectV10, surfaceId: string) {
  const surface = componentSurface(project,surfaceId)
  if (!surface) throw new Error('参考页不存在，请重新选择')
  return surface
}
/** Reference clone is the formal surface copy use case, including its prepared identity map. */
export function prepareCourseReferenceClone(project: CourseProjectV10, sourceSurfaceId: string, createId?: () => string, options: CourseSurfaceCopyOptions = {}) {
  const source = referenceSurface(project, sourceSurfaceId)
  const plan = duplicateSurfaceEdits(project, sourceSurfaceId, createId, options)
  const instances = plan.edits.flatMap(edit => edit.type === 'instance.insert' ? edit.instances : [])
  return { source, surface: plan.surface, instances, ids: plan.ids, edits: plan.edits, readPaths: plan.readPaths }
}
export function replaceCourseRemixText(content: FlowTextContent, text: string): FlowTextContent {
  if (content.inlines.some(inline => inline.type !== 'text')) throw new Error('公式与文字混排请在原文选区中编辑')
  let offset = 0
  const runs: TextRun[] = content.inlines.map(inline => {
    const value = inline.type === 'text' ? inline.text : '', start = offset; offset += Array.from(value).length
    return { start, end: offset, style: { ...inline.style } }
  })
  const original = content.inlines.map(inline => inline.type === 'text' ? inline.text : '').join('')
  if (original === text) return structuredClone(content)
  // A complete observed slot with identical inline attributes has no local
  // formatting correspondence to infer. Use the existing exact-range owner;
  // genuinely mixed formatting keeps all diff/ambiguity safety checks below.
  const first = content.inlines[0]
  const uniform = content.inlines.every(inline => sameTextAttributes(inline, first!))
  const mapped = uniform
    ? applyTextRunEdits(original, runs, [{ start: 0, end: offset, original, replacement: text }])
    : planTextRunRemap(original, text, runs)
  if (!mapped.ok) throw new Error(mapped.reason)
  // A cleared uniform template slot retains its declared attributes for later filling.
  if (uniform && text === '' && first?.type === 'text') return { inlines: [{ ...structuredClone(first), text: '' }] }
  const atoms = content.inlines.flatMap(inline => inline.type === 'text' ? Array.from(inline.text).map(text => ({ ...inline, text })) : [])
  for (const edit of [...mapped.edits].reverse()) {
    const source = atoms[edit.start] ?? atoms[edit.start - 1]
      ?? (uniform && first?.type === 'text' ? first : undefined) ?? { type: 'text' as const, text: '' }
    atoms.splice(edit.start, edit.end - edit.start, ...Array.from(edit.replacement).map(text => ({ ...source, text })))
  }
  return normalizeDocumentText({ inlines: atoms })
}

function pageRemix(project: CourseProjectV10, sourceSceneId: string, replacements: Readonly<Record<string, string>>,
  options: { mode: 'inspect' | 'preview' | 'apply'; observed?: readonly RemixSlot[] }): CourseStyleRemixPreview {
  const surface = referenceSurface(project, sourceSceneId)
  const batch = fields(project, { surfaceId: sourceSceneId }, 'page', true)
  const editable = batch.fields.filter(field => !field.color && field.instanceId)
  const slots: RemixSlot[] = editable.map((field, index) => {
    const instanceId = field.instanceId!, frame = project.instances[instanceId]!.frame
    const label = field.stateTitle ? `${field.stateTitle} · ${field.target}` : field.target
    return { id: `s${index + 1}`, fieldId: field.id, instanceId, dataPath: field.dataPath ?? [],
      ...(field.dataPath ? { legacyId: `${instanceId}:${JSON.stringify(field.dataPath)}` } : {}),
      ...(field.segmentAttributes ? { segmentAttributes: field.segmentAttributes } : {}),
      property: field.property, label, original: field.oldValue, replacement: '',
      capacity: frame ? `${frame.width} × ${frame.height}，保持原框` : '保持原排版' }
  })
  const issues = batch.unsupported
  if (!slots.length) issues.push('参考页没有可直接替换的正式文字槽位')
  if (options.mode !== 'inspect') {
    const observed = options.observed ?? slots
    const byReference = new Map(observed.map(slot => [slot.id, slot]))
    // Older clients pass a complete rich-text path on the page handle.
    for (const slot of observed.length ? observed : slots) if (slot.legacyId) byReference.set(slot.legacyId, slot)
    const byField = new Map(slots.map((slot, index) => [slot.fieldId, { slot, field: editable[index]! }]))
    const supplied = new Set<string>()
    for (const [reference, text] of Object.entries(replacements)) {
      const previous = byReference.get(reference)
      if (!previous) throw new Error(`槽位 ${reference} 已不存在，请重新读取参考页`)
      const current = byField.get(previous.fieldId)
      if (!current || current.slot.original !== previous.original || !equalComponentValue(current.slot.segmentAttributes, previous.segmentAttributes))
        throw new Error(`${reference} · ${previous.label} 已改变，请重新读取参考页`)
      const { slot, field } = current
      if (supplied.has(slot.id)) throw new Error(`重复填写了同一槽位：${slot.label}`)
      supplied.add(slot.id)
      slot.replacement = text
      if (slot.original === text) continue
      if (options.mode === 'apply') field.write(text)
      else if (field.wholeText && text.trim()) {
        try { replaceCourseRemixText(field.wholeText, text) }
        catch (error) { slot.issue = error instanceof Error ? error.message : '无法保留文字格式' }
      }
    }
    if (options.mode === 'apply') batch.finish()
    else if (!slots.some(slot => slot.replacement.trim())) for (const slot of slots) slot.issue = '请填写此槽位'
  }
  return { projectId: project.id, revision: project.revision, sourceSceneId, sourceLabel: surface.title, slots, issues }
}

export function previewCourseStyleRemix(project: CourseProjectV10, sourceSceneId: string, replacements: Readonly<Record<string, string>>) {
  return pageRemix(project, sourceSceneId, replacements, { mode: 'preview' })
}

export function inspectCourseRemixSlots(project: CourseProjectV10, sourceSurfaceId: string) {
  return pageRemix(project, sourceSurfaceId, {}, { mode: 'inspect' })
}

/** Apply the supplied fields to a private draft before the formal copy owner
 * rebinds instance, state, table and formula identities. Only the copy is inserted. */
export function planCourseStyleRemixEdits(project: CourseProjectV10, sourceSurfaceId: string, replacements: Readonly<Record<string, string>>, createId?: () => string,
  options: CourseSurfaceCopyOptions & { observed?: readonly RemixSlot[] } = {}) {
  const draft = structuredClone(project)
  const checked = pageRemix(draft, sourceSurfaceId, replacements, { mode: 'apply', observed: options.observed })
  if (!checked.slots.length) throw new Error('没有可替换的文字槽位')
  const clone = prepareCourseReferenceClone(draft, sourceSurfaceId, createId,
    { placement: options.placement, title: options.title ?? `${checked.sourceLabel} 改写` })
  return { edits: clone.edits, createdSurfaceId: clone.surface.id, instanceIds: clone.ids, readPaths: clone.readPaths }
}
