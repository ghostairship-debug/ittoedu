import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import type { ComponentInstance, ProgramBookmark } from '../../shared/contracts/component-platform/project'

export function readProgramBookmarks(instance: ComponentInstance): readonly ProgramBookmark[] {
  return instance.authoring?.programBookmarks ?? []
}

/** Repeated stops retain their position in the list. Omit the owner for local
 * stops so existing single-program talks keep their original representation. */
export function programBookmarkEdit(instance: ComponentInstance, marks: readonly ProgramBookmark[]): ComponentEdit {
  return { type: 'authoring.set', instanceId: instance.id, path: ['programBookmarks'],
    value: marks.map(({ id, title, kind, instanceId, unresolved, customTitle }) => ({ id, title, ...(kind === 'camera' && { kind }),
      ...(instanceId && instanceId !== instance.id ? { instanceId } : {}),
      ...(unresolved && { unresolved }), ...(customTitle && { customTitle }) })) }
}
