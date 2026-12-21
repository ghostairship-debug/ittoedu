import { createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { createCourseFromPptx } from '../../src/main/workbench/pptxImport/pptxCourseCreation'
import { pptxCourseCanvas } from '../../src/renderer/project/pptxCourseCreation'

/** Exercise the same native package used for editing after a cold GLX reopen. */
export async function pptxGlx(bytes: Uint8Array, name = '演示文稿') {
  const prepared = createCourseFromPptx(Uint8Array.from(bytes), name + '.pptx', pptxCourseCanvas(bytes))
  const reopened = await readGlxModel(await createGlxBytes(prepared.model))
  // jsdom and Node have different realms, as do the two sides of IPC.
  for (const [key, bytes] of Object.entries(reopened.resources.assets)) reopened.resources.assets[key] = Uint8Array.from(bytes)
  const project = modelToProjectData(reopened)
  const original = project.files[project.canvas.blocks[0].path]
  if (!(original instanceof Uint8Array)) throw new Error('工程未保留 PPTX 原件')
  return Uint8Array.from(original)
}
