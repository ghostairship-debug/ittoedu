import { nanoid } from 'nanoid'
import type { WebData } from '../../components/web/data'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import type { ComponentInstance, CourseProjectV10, JsonValue } from '../../shared/contracts/component-platform/project'
import type { DocumentResources } from '../../shared/workbench/document'
import { resolveCourseInsertionPlacement, type CourseInsertionOptions } from './courseElementInsertion'
import { courseInsertionFrame, hasExplicitCourseInsertionPosition, placeCourseInsertionFrames } from './courseInsertionGeometry'
import { isLinkableProgram } from './embeddedProgram'
import { programCanvasEntry } from './embeddedProgramFiles'

export function planProgramView(target: { project: CourseProjectV10; resources: DocumentResources; surfaceId: string | null },
  id: string, options: CourseInsertionOptions = {}) {
  const { project, resources, surfaceId } = target
  const item = project.instances[id]
  if (!surfaceId || !item || item.authoring?.programLink || !isLinkableProgram(project, item))
    throw new Error('请选择工程内未关联的网页原件和展示页面。')
  const { programOriginal, ...authoring } = item.authoring ?? {}
  const edits: ComponentEdit[] = []
  const readPaths = [['instances', id], ['definitions', item.definitionId]]
  let programView = authoring.programView
  if (!programView) {
    if (!programOriginal) throw new Error('该网页没有内嵌源码。')
    const canvas = programCanvasEntry(item, resources.assets)
    if (!canvas || [...canvas.changed.keys()].some(path => path !== programOriginal.entry))
      throw new Error('无法分开网页原稿和本地修改，请先核对源码。')
    const assetId = 'program_' + nanoid()
    programView = { assetId }
    const bytes = new TextEncoder().encode(canvas.baseline)
    for (const file of programOriginal.files) readPaths.push(['assets', file.assetId])
    edits.push({ type: 'asset.add', asset: { id: assetId, path: 'program-sources/' + assetId + '.html',
      programDirectory: programOriginal, byteLength: bytes.length, mimeType: 'text/html' }, bytes },
    { type: 'authoring.set', instanceId: id, path: [], value: { ...authoring, programView } as unknown as JsonValue })
  } else readPaths.push(['assets', programView.assetId])
  const instanceId = 'instance_' + nanoid()
  const placement = resolveCourseInsertionPlacement({ project, surfaceId }, options, [instanceId])
  const frame = courseInsertionFrame(target, item.frame?.width ?? 480, item.frame?.height ?? 270, options)
  const instance: ComponentInstance = {
    id: instanceId, definitionId: item.definitionId, ...(item.name && { name: item.name }),
    data: structuredClone(item.data as WebData), authoring: structuredClone({ ...authoring, programView }),
    frame: placeCourseInsertionFrames(project, placement.container, [
      { frame, automatic: !hasExplicitCourseInsertionPosition(options) },
    ]).frames[0],
  }
  edits.push({ type: 'instance.insert', instances: [instance], rootIds: [instanceId], container: placement.container,
    index: placement.index }, ...placement.edits)
  return { instanceId, edits, readPaths }
}
