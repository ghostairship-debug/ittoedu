import type { ProjectData } from '../../core/v2/guolingProject'
import { sharedPageSource, type SharedPageSource } from '../../core/v2/sharedPageSource'

// The rail and its lazily mounted cards read the same program. Keep the
// analysis with the owning files rather than retaining a closed document.
const plans = new WeakMap<ProjectData['files'], Map<string, { source: string; plan?: SharedPageSource }>>()
export function glxSharedPageSource(files: ProjectData['files'], path: string) {
  const source = files[path]
  if (typeof source !== 'string') return
  let cache = plans.get(files)
  if (!cache) plans.set(files, cache = new Map())
  const hit = cache.get(path)
  if (hit?.source === source) return hit.plan
  const plan = sharedPageSource(source)
  cache.set(path, { source, plan })
  return plan
}
