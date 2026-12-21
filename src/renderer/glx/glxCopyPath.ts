import type { ProjectData } from '../../core/v2/guolingProject'
import { pathKey } from '../../core/v2/projectPaths'

// Keep the copy beside the source so relative URLs keep their meaning.
export function copyPath(project: ProjectData, source: string) {
  const paths = new Set([...Object.keys(project.files), ...project.manifest.media ?? []].map(pathKey))
  const dot = source.lastIndexOf('.')
  const end = dot > source.lastIndexOf('/') + 1 ? dot : source.length
  for (let n = 1; ; n++) {
    const name = source.slice(0, end) + '-copy' + (n === 1 ? '' : n) + source.slice(end)
    if (!paths.has(pathKey(name))) return name
  }
}
