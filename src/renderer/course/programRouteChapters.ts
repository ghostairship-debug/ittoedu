import { arrayMove } from '@dnd-kit/sortable'
import { planProgramMemberEdit, programCanvasEntry } from '../../core/course/embeddedProgramFiles'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { componentIsLocked, type ComponentInstance, type JsonValue } from '../../shared/contracts/component-platform/project'
import { createHtmlSourceLocator } from '../../shared/html/htmlSourceLocator'
import { commitEmbeddedEdits } from '../composition/embeddedOffice'
import type { CourseV10ViewState } from '../documents/CourseV10DocumentBridge'
import { useEditorStore } from '../store/editorStore'
import { programSections, type ProgramChapter } from './programSections'
import { captureProgramTarget, pageLocationPrograms } from './currentPageProgram'

/** Move complete sibling ranges, leaving all other source including separators
 * and containing sections in place. The source offsets expire at commit. */
export function moveProgramChapter(html: string, from: ProgramChapter, to: ProgramChapter) {
  const siblings = programSections(html).flatMap(item => item.chapter?.group === from.group ? [item.chapter] : [])
  const find = (range: ProgramChapter) => siblings.findIndex(c => c.start === range.start && c.end === range.end)
  const a = find(from), b = find(to)
  if (a < 0 || b < 0 || a === b) throw new Error('请在同一组章节之间拖动。')
  const ordered = arrayMove(siblings, a, b)
  const moves: { before: ProgramChapter; index: number; shift: number }[] = []
  let text = '', cursor = 0
  siblings.forEach((slot, i) => {
    const before = ordered[i]
    if (slot.start < cursor) throw new Error('章节范围重叠，请检查原文。')
    text += html.slice(cursor, slot.start)
    if (before !== slot) moves.push({ before, index: slot.index, shift: text.length - before.start })
    text += html.slice(before.start, before.end)
    cursor = slot.end
  })
  return { html: text + html.slice(cursor), moves }
}

/** A coordinate in an author record follows the *same* source element.
 * Recheck the moved range, even when a neighbouring caption is identical. */
export function chapterBindingEdits(item: ComponentInstance, html: string, next: ReturnType<typeof moveProgramChapter>): ComponentEdit[] {
  const old = createHtmlSourceLocator(html), updated = createHtmlSourceLocator(next.html)
  const edits: ComponentEdit[] = []
  for (const [key, record] of Object.entries(item.authoring?.records ?? {})) {
    if (record.scope?.['document:path']) continue
    const path = record.binding.path
    const fragment = path[0]?.tag !== 'body' && path[0]?.tag !== 'head'
    const lookup = (locator: typeof old, steps: typeof path) => locator.locateAuthorRecord({
      ...record, binding: { ...record.binding, path: fragment ? [{ tag: 'body', index: 1 }, ...steps] : steps },
    }, key)
    const original = lookup(old, path)
    if (!original) continue
    const move = next.moves.find(({ before }) => original.elementSpan.start >= before.start && original.elementSpan.end <= before.end)
    if (!move) continue
    const offset = move.before.depth - Number(fragment)
    const moved = path.map((step, i) => i === offset ? { ...step, index: move.index } : step)
    const target = lookup(updated, moved)
    if (!target || target.elementSpan.start !== original.elementSpan.start + move.shift)
      throw new Error('无法确认章节内一处手改的位置。已保留原章节和手改。')
    edits.push({ type: 'authoring.set', instanceId: item.id, path: ['records', key, 'binding', 'path'], value: moved as unknown as JsonValue })
  }
  return edits
}

export function reorderProgramChapter(view: CourseV10ViewState, instanceId: string, from: ProgramChapter, to: ProgramChapter) {
  const data = view.editingProject?.instances[instanceId]?.data
  const html = data && typeof data === 'object' && !Array.isArray(data) ? data.html : undefined
  return useEditorStore.getState().navigateCourseView(async documentId => {
    const state = useEditorStore.getState(), live = state.courseBridge.read()
    const target = captureProgramTarget(state.courseBridge, documentId, instanceId), item = target.editingProject.instances[instanceId]
    const current = item?.data
    if (documentId !== view.activeDocumentId || live.snapshot?.epoch !== view.snapshot?.epoch || !live.rootInstanceId ||
      live.rootInstanceId !== view.rootInstanceId || live.surfaceId !== view.surfaceId || live.activeStateId !== view.activeStateId ||
      !pageLocationPrograms(target.editingProject, live.surfaceId ?? live.rootInstanceId).includes(instanceId) ||
      state.canvasMode !== 'edit' || state.editingScope === 'global' || live.snapshot?.humanEditingBlocked || componentIsLocked(target.project, instanceId) ||
      typeof html !== 'string' || !current || typeof current !== 'object' || Array.isArray(current) || current.html !== html)
      throw new Error('章节或编辑位置已变化，请重新拖动。')
    const next = moveProgramChapter(html, from, to)
    if (html === next.html) return
    const folder = item.authoring?.programOriginal
    if (folder && !target.activeStateId) {
      const entry = programCanvasEntry(item, target.resources.assets, 'materialize')
      if (!window.desktopAPI?.embeddedProgram || entry?.text !== html)
        throw new Error('此页由多个源文件生成，请在网页原稿中调整章节。')
      const plan = await planProgramMemberEdit(target, instanceId, { [folder.entry]: next.html }, window.desktopAPI.embeddedProgram)
      await commitEmbeddedEdits(state.courseKernel, target, [...plan.edits, ...chapterBindingEdits(item, html, next)], plan.readPaths)
      return
    }
    await state.courseBridge.editCaptured(state.courseBridge.capture([{ type: 'data.set', instanceId, path: ['html'], value: next.html },
      ...chapterBindingEdits(item, html, next)], target))
  })
}
