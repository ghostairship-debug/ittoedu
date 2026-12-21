import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { parseProject, type ProjectData } from '../../src/core/v2/guolingProject'
import type { ViewObservationSnapshot } from '../../src/shared/workbench/viewObservation'

export function glxObservationFixture(title: string, ids = ['start'], configure?: (data: ProjectData) => void) {
  const initial = createGlxModel({ title, entry: ids[0] + '.html' })
  const project = modelToProjectData(initial)
  project.manifest.projectId = 'project'
  project.deck.pages = ids.map((id, index) => {
    const path = id + '.html'
    project.files[path] = '<button>' + id + '</button>'
    return { id, title: id, path, width: index ? 640 : 320, height: index ? 360 : 180 }
  })
  project.deck.toc = [{ pageIds: ids }]
  configure?.(project)
  const snapshot: ViewObservationSnapshot = { documentId: 'document', epoch: 'epoch', revision: 0,
    model: projectDataToGlxModel(parseProject(project), initial), binding: { kind: 'untitled', suggestedName: title + '.glx' },
    dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  return { snapshot, project, projectId: project.manifest.projectId }
}
