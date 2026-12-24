import type { glxVariables, VariableTest } from './glxVariables'

export type Visit = { pageId: string; cameraId?: string; stateId?: string }
type Requirement = { states:string[]; variables?:VariableTest[]; from?:string[]; deny?:boolean; match:'all'|'any'; message:string }

/** A return consumes a real arrival. Neither the deck order nor a failed
 * attempt creates a visit. This closure is also embedded in the reader. */
export function glxJourney(variables?: ReturnType<typeof glxVariables>) {
  const previous: Visit[] = []
  const visited = new Set<string>()
  function same(a: Visit, b: Visit) {
    return a.pageId === b.pageId && a.cameraId === b.cameraId
  }
  return {
    visited,
    blocked(first?: Requirement & {additional?:Requirement[]}, from?:string) {
      if (!first) return
      for (const requirement of [first,...first.additional ?? []]) {
        if (requirement.from && (!from || !requirement.from.includes(from))) continue
        const checks = requirement.states.map(id => visited.has(id))
        for (const {name,op,value} of requirement.variables ?? [])
          checks.push(variables?.api.testVariable(name,op,value) ?? false)
        const matched = requirement.match === 'any' ? checks.some(Boolean) : checks.every(Boolean)
        if (requirement.deny ? matched : !matched) return requirement.message
      }
    },
    move(from: Visit, to: Visit) {
      if (!same(from, to)) previous.push(from)
    },
    back(current: Visit, available: (visit: Visit) => boolean, allowed?: (visit: Visit) => boolean) {
      while (previous.length) {
        const visit = previous.at(-1)!
        if (!same(current, visit) && available(visit)) {
          if (allowed && !allowed(visit)) return
          return previous.pop()
        }
        previous.pop()
      }
    },
    clear() { previous.length = 0; visited.clear(); variables?.reset() },
  }
}
