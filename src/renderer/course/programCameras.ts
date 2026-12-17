import { prepareWebAuthoringRecordEdits } from '../../components/web/authoringRecords'
import { createBrowserUuid } from '../../shared/browser/createBrowserUuid'
import type { ComponentAuthorSpot, ComponentEdit, CourseProjectV10, ProgramCamera } from '../../shared/contracts/component-platform'

export function programCameraOrder(instanceId: string, frames: readonly ProgramCamera[]): ComponentEdit {
  return { type: 'authoring.set', instanceId, path: ['programCameras'], value: [...frames] }
}

export function programCameraEdits(project: CourseProjectV10, instanceId: string, kind: ProgramCamera['kind'],
  spot?: ComponentAuthorSpot, viewport?: { width: number; height: number }, replace?: ProgramCamera): ComponentEdit[] {
  const frames = project.instances[instanceId].authoring?.programCameras ?? []
  const edits: ComponentEdit[] = []
  const record = (camera: ProgramCamera) => [...edits, programCameraOrder(instanceId, replace
    ? frames.map(frame => frame.id === replace.id ? camera : frame) : [...frames, camera])]
  const id = replace?.id ?? createBrowserUuid()
  if (kind === 'overview') return record({ id, title: '全景', kind, zoom: 1 })
  if (!spot || spot.instanceId !== instanceId || spot.readingState === 'hidden')
    throw new Error('请在画布上选中要放大的文字或图片。')
  const zoom = replace?.zoom ?? 2
  if (kind === 'follow') {
    if (!spot.authorKey || spot.bindingStatus !== 'bound' || spot.scope?.['document:path'])
      throw new Error('当前对象无法唯一跟随，可添加固定近景。')
    // Establish identity once, in the same transaction as this stop. A later
    // drag or text edit advances this record, not a second camera binding.
    edits.push(...prepareWebAuthoringRecordEdits(project, spot, {}))
    return record({ id, kind, title: replace?.title ?? '跟随近景', zoom, authorKey: spot.authorKey })
  }
  if (!viewport?.width || !viewport.height) throw new Error('画布尚未就绪，请稍后再试。')
  const { width, height, transform: [a, b, c, d, e, f] } = spot.localBounds
  const x = (e + (a * width + c * height) / 2) / viewport.width
  const y = (f + (b * width + d * height) / 2) / viewport.height
  return record({ id, kind, title: replace?.title ?? '固定近景', zoom, x, y })
}
