import type { ComponentFrame } from './frame'
import type { CourseProjectV11 } from './project'

export interface ComponentFrameLink {
  anchorId: string
  relation: 'behind' | 'front' | 'below' | 'above' | 'left' | 'right'
  gap?: number
  padding?: number
  align?: 'start' | 'center' | 'end' | 'stretch'
}

/** Offsets and dimensions are expressed in the anchor's local coordinate system. */
export function resolveLinkedFrame(anchor: ComponentFrame, current: ComponentFrame, link: ComponentFrameLink): ComponentFrame {
  const { relation, gap = 0, padding = 0, align = 'start' } = link
  const offset = (remaining: number) => align === 'center' ? remaining / 2 : align === 'end' ? remaining : 0
  let { width, height } = current
  let x: number, y: number
  if (relation === 'behind' || relation === 'front') {
    x = y = -padding
    width = anchor.width + 2 * padding
    height = anchor.height + 2 * padding
  } else if (relation === 'above' || relation === 'below') {
    if (align === 'stretch') width = anchor.width
    x = offset(anchor.width - width)
    y = relation === 'above' ? -height - gap : anchor.height + gap
  } else {
    if (align === 'stretch') height = anchor.height
    x = relation === 'left' ? -width - gap : anchor.width + gap
    y = offset(anchor.height - height)
  }
  const [a, b, c, d, e, f] = anchor.transform
  return { width, height, transform: [a, b, c, d, a * x + c * y + e, b * x + d * y + f] }
}

/** Only siblings in the same free layout share a coordinate system. */
export function frameLinkOrder(project: CourseProjectV11) {
  const invalid = new Set<string>(), order: string[] = []
  const instances = Object.values(project.instances)
  if (!instances.some(instance => instance.frameLink)) return { invalid, order }
  const parents = new Map<string, readonly string[]>()
  const index = (children: readonly string[]) => {
    for (const id of children) parents.set(id, children)
  }
  index(project.global.underlay)
  index(project.global.overlay)
  for (const instance of instances) if (instance.childIds && instance.container?.kind !== 'flow') index(instance.childIds)

  const pending = new Map<string, string>()
  for (const { id, frame, frameLink } of instances) if (frameLink) {
    const { anchorId } = frameLink
    if (!frame || !project.instances[anchorId]?.frame || !parents.has(id) || parents.get(id) !== parents.get(anchorId)) invalid.add(id)
    else pending.set(id, anchorId)
  }
  // Each follower has at most one anchor. Unwind each chain once, stopping at an
  // already resolved frame or a cycle. Only the cycle itself loses its links.
  for (let id of pending.keys()) {
    const chain: string[] = []
    while (pending.has(id)) {
      chain.push(id)
      const anchor = pending.get(id)!
      pending.delete(id)
      id = anchor
    }
    const cycle = chain.indexOf(id)
    for (let i = chain.length - 1; i >= 0; i--) {
      if (cycle >= 0 && i >= cycle) invalid.add(chain[i])
      else order.push(chain[i])
    }
  }
  return { invalid, order }
}

export function invalidFrameLinks(project: CourseProjectV11): Set<string> {
  return frameLinkOrder(project).invalid
}

/** Derive the effective frames without changing the document or unrelated instances. */
export function resolveFrameLinks(project: CourseProjectV11): CourseProjectV11 {
  let instances = project.instances
  for (const id of frameLinkOrder(project).order) {
    const instance = instances[id], link = instance.frameLink!, current = instance.frame!
    const frame = resolveLinkedFrame(instances[link.anchorId].frame!, current, link)
    if (frame.width === current.width && frame.height === current.height
      && frame.transform.every((value, i) => value === current.transform[i])) continue
    if (instances === project.instances) instances = { ...instances }
    instances[id] = { ...instance, frame }
  }
  return instances === project.instances ? project : { ...project, instances }
}
