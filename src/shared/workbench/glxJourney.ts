export type Visit = { pageId: string; cameraId?: string; stateId?: string }

/** A return consumes a real arrival. Neither the deck order nor a failed
 * attempt creates a visit. This closure is also embedded in the reader. */
export function glxJourney() {
  const previous: Visit[] = []
  function same(a: Visit, b: Visit) {
    return a.pageId === b.pageId && a.cameraId === b.cameraId
  }
  return {
    move(from: Visit, to: Visit) {
      if (!same(from, to)) previous.push(from)
    },
    back(current: Visit, available: (visit: Visit) => boolean) {
      while (previous.length) {
        const visit = previous.pop()!
        if (!same(current, visit) && available(visit)) return visit
      }
    },
    clear() { previous.length = 0 },
  }
}
