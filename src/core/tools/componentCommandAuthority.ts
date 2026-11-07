import type { ComponentEdit, ComponentOperationBatch } from '../../shared/contracts/component-platform/operations'
import type { ComponentContainer, ComponentImplementation, CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import { owningContainer } from '../../shared/contracts/component-platform/project'
import type { ToolTarget } from '../../shared/workbench/tools'
import { courseInstanceScopeId } from './ToolTargets'
import { equalComponentValue } from '../../shared/componentValue'
import { ToolError } from './ToolError'

/** Evaluate the actual author changes, including new local closure, against the existing grant. */
export function assertComponentCommandWritable(project: CourseProjectV10, command: ComponentOperationBatch,
  canWrite: (target: ToolTarget) => boolean): void {
  if (canWrite({ kind: 'document' })) return
  const inserted = new Map<string, ComponentContainer>()
  const newOwners = new Set<string>()
  const sourceOwner = (implementation: ComponentImplementation | undefined) => {
    if (implementation?.kind === 'source' && implementation.workspace) newOwners.add(implementation.workspace.ownerId)
  }
  for (const edit of command.edits) {
    if (edit.type === 'instance.insert') for (const instance of edit.instances) {
      if (!project.instances[instance.id]) { inserted.set(instance.id, edit.container); sourceOwner(instance.implementationOverride) }
    }
    if (edit.type === 'definition.set' && !project.definitions[edit.definition.id]) sourceOwner(edit.definition.implementation)
  }
  const requireTarget = (target: ToolTarget) => {
    if (!canWrite(target)) throw new ToolError('not-authorized', '实际修改超出本次授权范围', { target, phase: 'authorization' })
  }
  const requireContainer = (container: ComponentContainer, visiting = new Set<string>()) => {
    if (container.kind === 'instance') requireInstance(container.instanceId, visiting)
    else requireTarget(container.kind === 'surface' ? { kind: 'course-surface', surfaceId: container.surfaceId } : { kind: 'document' })
  }
  const requireInstance = (instanceId: string, visiting = new Set<string>()) => {
    if (inserted.has(instanceId)) {
      if (visiting.has(instanceId)) throw new ToolError('invalid-target', '新对象的归属存在循环')
      visiting.add(instanceId); requireContainer(inserted.get(instanceId)!, visiting); visiting.delete(instanceId)
      return
    }
    const surfaceId = courseInstanceScopeId(project, instanceId)
    if (!surfaceId || !project.instances[instanceId]) throw new ToolError('invalid-target', '修改对象已不存在')
    requireTarget({ kind: 'course-instance', instanceId, surfaceId })
  }
  for (const edit of command.edits) {
    if (edit.type === 'instance.insert') { requireContainer(edit.container); continue }
    if (edit.type === 'definition.set') {
      if (project.definitions[edit.definition.id] && !equalComponentValue(project.definitions[edit.definition.id], edit.definition)) requireTarget({ kind: 'document' })
      continue
    }
    if (edit.type === 'asset.add') { if (project.assets[edit.asset.id]) requireTarget({ kind: 'document' }); continue }
    if (edit.type === 'component.files.set') {
      if (edit.sourceScope?.kind === 'instance') requireInstance(edit.sourceScope.instanceId)
      else if (edit.sourceScope?.kind === 'definition' && !project.definitions[edit.sourceScope.definitionId] || newOwners.has(edit.ownerId)) { /* new local source closure */ }
      else requireTarget({ kind: 'document' })
      continue
    }
    if ('instanceId' in edit) {
      requireInstance(edit.instanceId)
      if (edit.type === 'instance.move') {
        const old = owningContainer(project, edit.instanceId)
        if (old) requireContainer(old)
        requireContainer(edit.container)
      }
      continue
    }
    if ('surfaceId' in edit && !['surface.remove', 'surface.move'].includes(edit.type)) {
      requireTarget({ kind: 'course-surface', surfaceId: edit.surfaceId }); continue
    }
    requireTarget({ kind: 'document' })
  }
}
