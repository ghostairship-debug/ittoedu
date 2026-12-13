import { nanoid } from 'nanoid'
import { WEB_DEFINITION } from '../../components/web/data'
import { resolveLinkedFrame, type ComponentFrameLink } from '../../shared/contracts/component-platform/frameLink'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { containerChildIds, type ComponentInstance, type CourseProjectV10, type JsonObject } from '../../shared/contracts/component-platform/project'
import { projectHtmlSourceResources } from '../projectFiles/componentPlatform/sourceResources'
import { resolveRelativeAnchor } from './composeRelativeComponents'
import { definitionInsertionEdits } from './courseElementInsertion'

/** One editable Web sibling. The caller maps presentation state and commits the ordinary edits. */
export function planComposeArtwork(project: CourseProjectV10,
  target: { surfaceId: string; instanceId: string; stateId?: string | null },
  input: { html: string; relation: 'behind' | 'front'; padding?: number; name?: string }
): { edits: ComponentEdit[]; instanceIds: string[] } {
  const { anchor, container } = resolveRelativeAnchor(project, target)
  const { relation, padding } = input
  const frameLink: ComponentFrameLink = { anchorId: anchor.id, relation, ...(padding !== undefined && { padding }) }
  const index = containerChildIds(project, container).indexOf(anchor.id) + (relation === 'front' ? 1 : 0)
  // A source-edited definition may still own the original built-in ID.
  const definition = Object.values(project.definitions).find(value => value.role === WEB_DEFINITION.role
    && value.implementation.kind === 'builtin' && value.implementation.key === WEB_DEFINITION.id)
    ?? (project.definitions[WEB_DEFINITION.id] ? { ...WEB_DEFINITION, id: `definition_${nanoid()}` } : WEB_DEFINITION)
  // The outer box and sandbox iframe read the style. Compiled Web descendants can also declare pointer-events.
  const data: JsonObject = { html: input.html, css: '*{pointer-events:none!important}' }
  const instance: ComponentInstance = {
    id: `instance_${nanoid()}`, definitionId: definition.id, name: input.name?.trim() || (relation === 'front' ? '前景装饰' : '背景装饰'),
    frameLink, frame: resolveLinkedFrame(anchor.frame, anchor.frame, frameLink),
    style: { pointerEvents: 'none' }, data,
  }
  if (Object.keys(project.assets).length) {
    data.html = projectHtmlSourceResources(input.html, project, instance)
    const resourceBindings: Record<string, string> = {}
    for (const [token, id] of data.html.matchAll(/cw-resource:([a-zA-Z0-9_.-]+)/g))
      if (Object.hasOwn(project.assets, id)) resourceBindings[token] = id
    if (Object.keys(resourceBindings).length) data.resourceBindings = resourceBindings
  }
  const instanceIds = [instance.id]
  return { instanceIds, edits: [...definitionInsertionEdits({ project, ...target }, definition),
    { type: 'instance.insert', container, index, instances: [instance], rootIds: instanceIds }] }
}
