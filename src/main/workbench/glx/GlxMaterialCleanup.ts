import { randomUUID } from 'node:crypto'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { documentDigest } from '../../../core/documents/documentDigest'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import { glxMaterialUses, unusedGlxMaterials } from '../../../core/v2/glxMaterialIndex'
import { forgetBitmapOriginal } from '../../../core/v2/glxImage'
import { parseProject } from '../../../core/v2/guolingProject'
import { modelToProjectData, projectDataToGlxModel } from './GlxV2ProjectAdapter'

/** Only remove references from this revision. The driver retains old media
 * for history and recovery. The original files outside GLX are untouched. */
export async function removeGlxMaterials(session: DocumentSession, paths: string[],
  input: { baseRevision: number; epoch: string }) {
  const result = await session.executeGlx({
    documentId: session.documentId, epoch: input.epoch, actor: 'human', operationId: randomUUID(),
    requestDigest: documentDigest({ action: 'materials.remove', revision: input.baseRevision, paths }),
  }, ({ model, revision }) => {
    if (!isGlxV2Model(model) || revision !== input.baseRevision) throw new Error('当前稿已改变，请重新检查素材使用处。')
    const project = modelToProjectData(model)
    const unused = new Set(unusedGlxMaterials(glxMaterialUses(project)))
    const media = { ...model.resources.glx.media }
    for (const path of new Set(paths)) {
      if (!unused.has(path)) throw new Error('不能清理仍有引用或已变更的素材：' + path)
      forgetBitmapOriginal(project, path)
      delete project.files[path]
      delete media[path]
    }
    if (project.manifest.media) project.manifest.media = Object.keys(media)
    const next = projectDataToGlxModel(parseProject(project), model)
    next.resources.glx = { ...model.resources.glx, media }
    return next
  })
  if ('code' in result) throw new Error(result.message)
  return session.read()
}
