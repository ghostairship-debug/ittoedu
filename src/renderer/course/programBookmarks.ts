import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import type { ComponentInstance, ProgramBookmark } from '../../shared/contracts/component-platform/project'

export function readProgramBookmarks(instance: ComponentInstance): readonly ProgramBookmark[] {
  return instance.authoring?.programBookmarks ?? []
}

/** The same place can recur in a talk. Keep only its local identity and the
 * author's label, even when a caller passes an entire discovered place. */
export function programBookmarkEdit(instance: ComponentInstance, marks: readonly ProgramBookmark[]): ComponentEdit {
  return { type: 'authoring.set', instanceId: instance.id, path: ['programBookmarks'],
    value: marks.map(({ id, title }) => ({ id, title })) }
}
