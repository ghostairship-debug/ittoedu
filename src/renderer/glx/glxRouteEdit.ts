import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'

export type CameraRoute = NonNullable<ProjectData['canvas']['routes']>[number]
export type CameraStop = CameraRoute['stops'][number]
type Operations = ProjectEditInput['operations']

export function routeEdit({ id, name, initial, stops: prior }: CameraRoute, stops: CameraStop[] = prior): Operations {
  return [{ op: 'route.set', id, route: { name, initial, stops } }]
}

// Indices identify visits, not cameras. A route may revisit the same view.
export function moveStop(route: CameraRoute, from: number, to: number): Operations {
  if (from === to || !route.stops[from] || !route.stops[to]) return []
  const stops = [...route.stops]
  stops.splice(to, 0, ...stops.splice(from, 1))
  return routeEdit(route, stops)
}

export function updateStop(route: CameraRoute, index: number, stop: CameraStop | null): Operations {
  if (!route.stops[index]) return []
  const stops = [...route.stops]
  stops.splice(index, 1, ...(stop ? [stop] : []))
  return routeEdit(route, stops)
}

export function revealCandidates(project: ProjectData, cameraId: string) {
  const camera = project.canvas.cameras.find(c => c.id === cameraId)
  return camera ? project.canvas.blocks.filter(b => !b.global && b.pageId === camera.pageId && b.id !== camera.blockId) : []
}

export function retargetStop(project: ProjectData, stop: CameraStop, cameraId: string): CameraStop {
  const { revealBlockIds, ...fields } = stop
  const candidates = new Set(revealCandidates(project, cameraId).map(b => b.id))
  const kept = revealBlockIds?.filter(id => candidates.has(id))
  return { ...fields, cameraId, ...(kept?.length && { revealBlockIds: kept }) }
}

export function insertStop(route: CameraRoute, index: number, stop: CameraStop): Operations {
  const stops = [...route.stops]
  stops.splice(index, 0, stop)
  return routeEdit(route, stops)
}
