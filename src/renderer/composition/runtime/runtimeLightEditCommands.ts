import { observeCaption } from '../../course/programReadout'
import { useMemo, useSyncExternalStore } from 'react'
import { componentDefinitionBuiltinKey, resolveComponentPresentation, type ComponentAuthorSpot } from '../../../shared/contracts/component-platform'
import { documentTextContentSchema, plainDocumentText, type FlowTextContent } from '../../../shared/document/content'
import { courseInstanceTextEdit } from '../../../core/tools/ToolTargets'
import { replaceCourseRemixText } from '../../../core/course/courseProductivityEdits'
import type { ComponentPlatformRuntime } from '../../../player/components/ComponentPlatformRuntime'
import type { CapturedCourseTarget, CourseV10DocumentBridge } from '../../documents/CourseV10DocumentBridge'
import { componentIsLocked } from '../crossSurfaceCommands'
import { authorSpotEdits, authorSpotValue } from '../../componentPlatform/surfaces/slide/authorSpots'
import { useEditorStore } from '../../store/editorStore'
import { webDataSchema } from '../../../components/web/data'
import { scanPageText } from '../../../shared/runtimeText/scanPageText'
import { normalizeLightEditText, type LightEditTextOverride } from '../../../shared/contracts/runtime/lightEdit'
import type { JsonValue } from '../../../shared/contracts/component-platform'

interface DocumentRuntime { world: ComponentPlatformRuntime; bridge: CourseV10DocumentBridge }
const documents = new Map<string, DocumentRuntime>()
const listeners = new Set<() => void>()
let version = 0
const changed = () => { version++; for (const listener of listeners) listener() }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

/** An index of mounted worlds, never another runtime or a content owner. */
export function registerRuntimeLightEditDocument(documentId: string, world: ComponentPlatformRuntime, bridge: CourseV10DocumentBridge): () => void {
  const entry = { world, bridge }
  documents.set(documentId, entry)
  const stop = world.subscribeAuthorSpots(changed)
  changed()
  return () => { stop(); if (documents.get(documentId) === entry) { documents.delete(documentId); changed() } }
}

export function runtimeAuthorWorld(documentId: string): ComponentPlatformRuntime | undefined {
  return documents.get(documentId)?.world
}

/** Read mounted fields only. Finding a layer does not require scanning program source for bulk replacements. */
export function readRuntimeAuthorSpots(documentId: string, itemId: string): readonly ComponentAuthorSpot[] {
  return runtimeAuthorWorld(documentId)?.authorSpots().filter(spot => spot.instanceId === itemId) ?? []
}

export function useRuntimeAuthorSpots(documentId: string | null, itemId: string): readonly ComponentAuthorSpot[] {
  const revision = useSyncExternalStore(subscribe, () => version)
  return useMemo(() => documentId ? readRuntimeAuthorSpots(documentId, itemId) : [], [documentId, itemId, revision])
}

export interface RuntimePageTextEntry { id: string; spot: ComponentAuthorSpot; text: string }
export interface RuntimeLightEditView { documentId: string; entries: readonly RuntimePageTextEntry[]; locked: boolean;
  pageCopy: readonly string[]; overrides: readonly LightEditTextOverride[] }
export interface CapturedRuntimePageText { target: CapturedCourseTarget; spot: ComponentAuthorSpot; bridge: CourseV10DocumentBridge }
export interface CapturedRuntimePageCopy { target: CapturedCourseTarget; bridge: CourseV10DocumentBridge;
  instanceId: string; original: string; previous: string }
export type RuntimePageTextResult = { readonly ok: true; readonly changed: boolean } | { readonly ok: false; readonly reason: string }

function pageCopy(target: CapturedCourseTarget, itemId: string) {
  const instance = target.editingProject.instances[itemId]
  const key = componentDefinitionBuiltinKey(target.editingProject.definitions[instance?.definitionId])
  if (!instance || !['guoling.web', 'guoling.html-program'].includes(key ?? '')) return null
  const parsed = webDataSchema.safeParse(instance.data)
  if (!parsed.success) return null
  const data = parsed.data
  const texts = scanPageText([{ path: 'content.html', kind: 'html', text: data.html },
    ...Object.entries(data.modules ?? {}).map(([path, text]) => ({ path, kind: 'js' as const, text }))]).entries.map(entry => entry.text)
  return { texts, overrides: data.textOverrides ?? [] }
}

/** An author field can be rendered more than once; matching text does not imply matching identity. */
function pageTextIdentity(spot: ComponentAuthorSpot): string {
  const address = spot.sourceRegion ? ['source', spot.sourceRegion]
    : spot.dataPath ? [spot.fieldScope ?? 'data', spot.dataPath]
      : spot.authorKey ? ['author', spot.authorKey] : ['spot', spot.id]
  return JSON.stringify([spot.instanceId, address])
}

/** Match complete labels in document order. Matching from both ends distinguishes
 * two successive formulas with the same label from an extra plain-text copy. */
function inlineLabelPositions(text: string, labels: string[]): number[] {
  let cursor = 0
  const positions = labels.map(label => {
    const start = text.indexOf(label, cursor)
    if (start < 0) throw new Error('请保留行内公式和组件的显示文字，草稿已保留。')
    cursor = start + label.length
    return start
  })
  cursor = text.length
  for (let i = labels.length - 1; i >= 0; i--) {
    cursor = text.lastIndexOf(labels[i], cursor - labels[i].length)
    if (positions[i] !== cursor) positions[i] = -1
  }
  return positions
}

/** Keep the original atoms and remap only the text between their labels. */
function editPageTextContent(content: FlowTextContent, text: string): FlowTextContent {
  const labels = content.inlines.flatMap(inline => inline.type === 'text' ? [] : [inline.accessibleText])
  if (!labels.length) return replaceCourseRemixText(content, text)
  const original = plainDocumentText(content)
  const before = inlineLabelPositions(original, labels), after = inlineLabelPositions(text, labels)
  // A repeated label in ordinary text can still be located in an unchanged
  // prefix or suffix. Require the reverse mapping to agree before using it.
  let prefix = 0, suffix = 0
  while (prefix < original.length && original[prefix] === text[prefix]) prefix++
  while (suffix < original.length && original.at(-1 - suffix) === text.at(-1 - suffix)) suffix++
  const unchanged = (start: number, size: number, source: string, target: string) => {
    const left = start + size <= prefix, right = start >= source.length - suffix
    if (left && right && source.length !== target.length) return -1
    return left ? start : right ? start + target.length - source.length : -1
  }
  const inlines: FlowTextContent['inlines'] = []
  let from = 0, nextFrom = 0, offset = 0, atom = 0
  for (const [index, inline] of content.inlines.entries()) {
    if (inline.type === 'text') { offset += inline.text.length; continue }
    const size = inline.accessibleText.length
    let start = after[atom]
    if (before[atom] < 0 || start < 0) {
      start = unchanged(offset, size, original, text)
      if (size === original.length || unchanged(start, size, text, original) !== offset) start = -1
    }
    if (start < nextFrom) throw new Error('无法确定行内公式或组件的位置，草稿已保留。')
    const segment = text.slice(nextFrom, start)
    inlines.push(...replaceCourseRemixText({ inlines: content.inlines.slice(from, index) }, segment).inlines, inline)
    offset += size
    nextFrom = start + size
    from = index + 1
    atom++
  }
  inlines.push(...replaceCourseRemixText({ inlines: content.inlines.slice(from) }, text.slice(nextFrom)).inlines)
  return { inlines }
}

function read(itemId: string, documentId = useEditorStore.getState().courseView.activeDocumentId): RuntimeLightEditView | null {
  if (!documentId) return null
  const entry = documents.get(documentId)
  if (!entry) return null
  const target = entry.bridge.captureOwnedTarget(documentId), project = target.editingProject
  if (!project.instances[itemId]) return null
  const seen = new Set<string>()
  const entries = readRuntimeAuthorSpots(documentId, itemId).flatMap(spot => {
    if (spot.kind !== 'text') return []
    const rich = documentTextContentSchema.safeParse(spot.initialValue)
    const text = typeof spot.initialValue === 'string' ? spot.initialValue : rich.success ? plainDocumentText(rich.data) : null
    if (text === null) return []
    const id = pageTextIdentity(spot)
    if (seen.has(id)) return []
    seen.add(id)
    return [{ id, spot, text }]
  })
  const copy = pageCopy(target, itemId)
  return { documentId, entries, locked: componentIsLocked(project, itemId), pageCopy: copy?.texts ?? [], overrides: copy?.overrides ?? [] }
}

export function useRuntimeLightEditView(itemId: string): RuntimeLightEditView | null {
  const view = useEditorStore(state => state.courseView)
  useSyncExternalStore(subscribe, () => version)
  return read(itemId, view.activeDocumentId)
}

export const runtimeLightEditCommands = {
  read,
  capturePageCopy(documentId: string, instanceId: string, original: string): CapturedRuntimePageCopy {
    const entry = documents.get(documentId)
    if (!entry) throw new Error('此文档的运行内容尚未就绪')
    const target = entry.bridge.captureTarget(documentId), copy = pageCopy(target, instanceId)
    const normalized = normalizeLightEditText(original)
    if (componentIsLocked(target.editingProject, instanceId)) throw new Error('这个对象已锁定，请先解锁')
    if (!copy?.texts.includes(normalized)) throw new Error('此处原文已更换，请重新打开页面文字')
    return { target, bridge: entry.bridge, instanceId, original: normalized,
      previous: copy.overrides.find(rule => rule.original === normalized && !rule.region)?.text ?? normalized }
  },
  async setPageCopy(captured: CapturedRuntimePageCopy, text: string): Promise<RuntimePageTextResult> {
    try {
      const { target, bridge, instanceId, original, previous } = captured
      if (documents.get(target.documentId)?.bridge !== bridge) throw new Error('原文档会话已更换，文字草稿已保留')
      const latest = bridge.captureTarget(target.documentId)
      if (latest.epoch !== target.epoch || latest.project.id !== target.project.id) throw new Error('原文档会话已更换，文字草稿已保留')
      const current = { ...target, project: latest.project, resources: latest.resources,
        editingProject: resolveComponentPresentation(latest.project, target.surfaceId, target.activeStateId) }
      if (componentIsLocked(current.editingProject, instanceId)) throw new Error('这个对象已锁定，文字草稿已保留')
      const copy = pageCopy(current, instanceId)
      if (!copy?.texts.includes(original) || current.editingProject.instances[instanceId]?.definitionId !== target.editingProject.instances[instanceId]?.definitionId)
        throw new Error('此处原文或对象已更换，文字草稿已保留')
      if ((copy.overrides.find(rule => rule.original === original && !rule.region)?.text ?? original) !== previous)
        throw new Error('此处内容已变化，文字草稿已保留，请重新比较')
      if (text === previous) return { ok: true, changed: false }
      const rules = copy.overrides.filter(rule => rule.original !== original || rule.region)
      if (text !== original) rules.push({ original, text })
      await bridge.editCaptured(bridge.capture([{ type: 'data.set', instanceId, path: ['textOverrides'], value: rules as unknown as JsonValue }], current))
      return { ok: true, changed: true }
    } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : '页面文字提交失败，草稿已保留' } }
  },
  capturePageText(documentId: string, spot: ComponentAuthorSpot): CapturedRuntimePageText {
    const entry = documents.get(documentId)
    if (!entry) throw new Error('此文档的运行内容尚未就绪')
    const target = entry.bridge.captureTarget(documentId)
    if (componentIsLocked(target.editingProject, spot.instanceId)) throw new Error('这个对象已锁定，请先解锁')
    const current = entry.world.authorSpots().find(value => value.id === spot.id && value.mountGeneration === spot.mountGeneration)
    if (!current || pageTextIdentity(current) !== pageTextIdentity(spot)
      || JSON.stringify(current.initialValue) !== JSON.stringify(spot.initialValue))
      throw new Error('此处运行内容已更换，请重新打开文字编辑')
    return { target, spot: structuredClone(current), bridge: entry.bridge }
  },
  async setPageText(captured: CapturedRuntimePageText, text: string): Promise<RuntimePageTextResult> {
    try {
      const { target, spot, bridge } = captured
      const entry = documents.get(target.documentId)
      const stableBinding = spot.authorKey && spot.binding && spot.bindingStatus !== 'unresolved' && spot.bindingStatus !== 'source-required'
      if (entry?.bridge !== bridge || !stableBinding && !entry.world.authorSpots().some(value => value.id === spot.id && value.mountGeneration === spot.mountGeneration))
        throw new Error('原运行内容已更换，文字草稿已保留')
      const latest = bridge.captureTarget(target.documentId)
      if (latest.epoch !== target.epoch || latest.project.id !== target.project.id) throw new Error('原文档会话已更换，文字草稿已保留')
      const current: CapturedCourseTarget = { ...target, project: latest.project, resources: latest.resources,
        editingProject: resolveComponentPresentation(latest.project, target.surfaceId, target.activeStateId) }
      if (componentIsLocked(current.editingProject, spot.instanceId)) throw new Error('这个对象已锁定，文字草稿已保留')
      const rich = documentTextContentSchema.safeParse(spot.initialValue)
      if (rich.success && spot.dataPath && !spot.sourceRegion) {
        const instance = current.editingProject.instances[spot.instanceId]
        const owner = spot.fieldScope === 'authoring' ? instance?.authoring as unknown as JsonValue : instance?.data
        if (JSON.stringify(authorSpotValue(owner, spot.dataPath)) !== JSON.stringify(spot.initialValue))
          throw new Error('此处可编辑内容已变化，请重新打开编辑')
      }
      const previous = rich.success ? plainDocumentText(rich.data) : spot.initialValue
      if (text === previous) return { ok: true, changed: false }
      const edits = rich.success && spot.dataPath && !spot.sourceRegion
        ? [courseInstanceTextEdit({ kind: 'course-v10', project: current.editingProject, resources: current.resources },
          { kind: 'course-instance', surfaceId: target.surfaceId ?? '', instanceId: spot.instanceId, dataPath: spot.dataPath, ...(spot.fieldScope ? { fieldScope: spot.fieldScope } : {}) },
          editPageTextContent(rich.data, text))]
        : authorSpotEdits(current.editingProject, spot, text, current.resources)
      const reading = !current.activeStateId && observeCaption(current.editingProject, spot, text, edits)
      if (reading) {
        const ref = await reading
        if (ref) edits.push(ref)
      }
      await bridge.editCaptured(bridge.capture(edits, current))
      return { ok: true, changed: true }
    } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : '页面文字提交失败，草稿已保留' } }
  },
}
