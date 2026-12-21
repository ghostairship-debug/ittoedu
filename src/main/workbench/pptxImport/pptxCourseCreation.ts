import path from 'node:path'
import { createGlxModel } from '../../../core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../../core/v2/glxDocumentModel'
import { id, parseProject } from '../../../core/v2/guolingProject'
import { isSourcePath } from '../../../core/v2/projectPaths'
import type { PreparedPptxCourse } from '../../../shared/workbench/pptxImport'
import type { SlideCanvasSize } from '../../../shared/slideCanvas'

/** Each view edits the real package. No second, lossy copy of shapes or tables. */
export function createCourseFromPptx(bytes: Uint8Array, filename: string, canvas: SlideCanvasSize): PreparedPptxCourse {
  const name = path.basename(filename)
  if (!/\.pptx$/i.test(name) || !bytes.byteLength) throw new Error('需要完整的 PPTX 原件')
  const stem = id.safeParse(name.slice(0, -5).trim())
  const title = stem.success ? stem.data : '从 PPT 新建的 果铃工程'
  const file = 'files/' + (isSourcePath(name) ? name : '演示文稿.pptx')
  const model = createGlxModel({ title, canvas, files: { [file]: bytes } })
  const project = modelToProjectData(model)
  project.canvas.blocks.push({ id: 'slides', path: file, pageId: project.deck.pages[0].id, shared: true,
    frame: { x: 0, y: 0, w: canvas.width, h: canvas.height, z: 1 } })
  return { model: projectDataToGlxModel(parseProject(project), model), suggestedName: title + '.glx', issues: [] }
}
