import type { ProjectData } from './guolingProject'

type Block = ProjectData['canvas']['blocks'][number]

// groupId remains the outermost unit used for alignment and by single-level
// projects. Only the part of the path below that unit needs additional storage.
export function groupPath(b: Block): string[] {
  return b.groupId ? [b.groupId, ...b.subgroups ?? []] : []
}

export function setGroupPath(b: Block, path: string[]) {
  if (path.length) b.groupId = path[0]
  else delete b.groupId
  if (path.length > 1) b.subgroups = path.slice(1)
  else delete b.subgroups
}

export function commonGroups(items: Block[]) {
  const path = items.length ? groupPath(items[0]) : []
  for (const b of items) {
    const other = groupPath(b)
    let i = 0
    while (i < path.length && path[i] === other[i]) i++
    path.length = i
    if (!i) break
  }
  return path
}

export type PlacementNode = Block | {
  key: string; index: number; path: string[]; members: Block[]; children: PlacementNode[]
}

// Both the layer inspector and the transfer picker display this projection
// in the supplied z order. The project itself stores no extra list of groups.
export function placementTree(items: Block[]) {
  const roots: PlacementNode[] = []
  const folders = new Map<string, Exclude<PlacementNode, Block>>()
  for (const b of items) {
    let children = roots
    const path: string[] = []
    for (const id of groupPath(b)) {
      path.push(id)
      const key = JSON.stringify([b.global?.layer, b.pageId, path])
      let folder = folders.get(key)
      if (!folder) {
        folder = { key, index: folders.size + 1, path: [...path], members: [], children: [] }
        folders.set(key, folder)
        children.push(folder)
      }
      folder.members.push(b)
      children = folder.children
    }
    children.push(b)
  }
  return roots
}

// Escape from one member first chooses its nearest group, then its parent.
// Dissolving a selected group removes exactly that level, including when
// the selection consists entirely of subgroups.
export function groupSelection(items: Block[], available: Block[]) {
  const shared = commonGroups(items)
  const dissolve = shared.length ? shared.slice(-1) : [...new Set(items.flatMap(b => b.groupId ?? []))]
  let complete = false
  for (let i = shared.length - 1; i >= 0; i--) {
    const members = available.filter(b => groupPath(b)[i] === shared[i])
    if (members.length > items.length) return { dissolve, complete, expand: members }
    complete = true
  }
  return { dissolve, complete, expand: [] }
}

// Keep complete selected subtrees. A member moved out on its own must not
// leave a second, disconnected instance of the same group at its destination.
export function moveGroups(all: Block[], items: Block[], destination: string[]) {
  const selected = new Set(items.map(b => b.id))
  const leftBehind = new Set(all.filter(b => !selected.has(b.id)).flatMap(groupPath))
  return items.map(b => {
    const carried = groupPath(b).filter(id => !leftBehind.has(id) && !destination.includes(id))
    return { block: b, path: [...destination, ...carried] }
  })
}

// A copied selection keeps each branching level but drops an enclosing
// folder when the only selected child was a single subgroup or one object.
export function copiedGroups(items: Block[], rename: (id: string, first: Block) => string) {
  const children = new Map<string, Set<string | Block>>()
  for (const item of items) {
    const path = groupPath(item)
    path.forEach((id, index) => {
      if (!children.has(id)) children.set(id, new Set())
      children.get(id)!.add(path[index + 1] ?? item)
    })
  }
  const names = new Map<string, string>()
  return (item: Block) => groupPath(item).flatMap(id => {
    if (children.get(id)!.size < 2) return []
    if (!names.has(id)) names.set(id, rename(id, item))
    return names.get(id)!
  })
}
