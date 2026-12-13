import type { CourseProjectV10, JsonValue } from '../../../shared/contracts/component-platform'
import { allDocumentTextSlots, inlineComponentIds } from '../../../shared/document/textInteraction'
import type { CompiledPlaybackIndex } from './compiledContract'

/** Old compiled artifacts use this same derivation once, at load. */
export function createCompiledPlaybackIndex(
  project: Pick<CourseProjectV10, 'instances' | 'rootIds' | 'global'>,
): CompiledPlaybackIndex {
  const roots = Object.create(null) as CompiledPlaybackIndex['roots']
  const parents = Object.create(null) as CompiledPlaybackIndex['parents']
  const members = Object.create(null) as CompiledPlaybackIndex['members']
  const containers = Object.create(null) as CompiledPlaybackIndex['containers']
  const inline = Object.create(null) as CompiledPlaybackIndex['inline']
  const globals: string[] = []
  const presentationContainers: string[] = []
  const stateTargets = Object.create(null) as CompiledPlaybackIndex['stateTargets']
  const followers = new Map<string, string[]>()

  const inlineChildren = (data: JsonValue, children: readonly string[]): string[] => [
    ...new Set(allDocumentTextSlots(data).flatMap(slot => inlineComponentIds(slot.content)).filter(id => children.includes(id))),
  ]
  const visit = (id: string, root: string | null, parent?: string): void => {
    const instance = project.instances[id]
    if (!instance || Object.hasOwn(roots, id)) return
    roots[id] = root
    if (instance.frameLink) {
      const { anchorId } = instance.frameLink
      const ids = followers.get(anchorId)
      if (ids) ids.push(id)
      else followers.set(anchorId, [id])
    }
    if (parent) parents[id] = parent
    if (root === null) globals.push(id)
    else (members[root] ??= []).push(id)
    if (instance.container) {
      if (root !== null) (containers[root] ??= []).push(id)
      if (instance.container.kind === 'slide' && instance.container.presentation?.states.length) presentationContainers.push(id)
    }
    if (instance.childIds?.length) {
      const base = inlineChildren(instance.data, instance.childIds)
      inline[id] = { base, authored: [...base], states: Object.create(null) }
    }
    for (const child of instance.childIds ?? []) visit(child, root, id)
  }
  for (const root of project.rootIds) visit(root, root)
  for (const id of [...project.global.underlay, ...project.global.overlay]) visit(id, null)
  for (const id of Object.keys(project.instances)) visit(id, null)

  for (const container of presentationContainers) {
    const targets = stateTargets[container] = Object.create(null)
    for (const state of project.instances[container].container!.presentation!.states) {
      const frames = new Set<string>()
      for (const [owner, override] of Object.entries(state.overrides)) {
        if (override.frame !== undefined) frames.add(owner)
        const ownerIndex = inline[owner], children = project.instances[owner]?.childIds
        if (!ownerIndex || !children || override.data === undefined) continue
        const ids = inlineChildren(override.data, children)
        const states = ownerIndex.states[container] ??= Object.create(null)
        states[state.id] = ids
        for (const id of ids) if (!ownerIndex.authored.includes(id)) ownerIndex.authored.push(id)
      }
      // A frame override can move a whole chain of siblings on entry and exit.
      for (const anchor of frames) for (const follower of followers.get(anchor) ?? []) frames.add(follower)
      targets[state.id] = [...new Set([container, ...Object.keys(state.overrides), ...frames])]
    }
  }
  for (const [owner, entry] of Object.entries(inline)) if (!entry.authored.length) delete inline[owner]

  return { roots, parents, members, globals, containers, presentationContainers, stateTargets, inline }
}
