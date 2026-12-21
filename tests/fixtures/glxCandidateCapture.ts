import { createGlxModel, GlxV2Driver } from '../../src/core/drivers/GlxV2Driver'
import { createGlxKey } from '../../src/core/glx/container'
import { GlxWorkspace } from '../../src/core/glx/workspace'
import { freezeGlxPage, glxWorkflowPage } from '../../src/core/tools/GlxWorkflowScope'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

/** The controlled producer supplies its own revisions. Use the real GLX
 * relation files, page identity and frozen source closure for each read. */
export async function glxCandidateCapture(directory: string, paths: string[], source: (path: string) => string) {
  const workspace = new GlxWorkspace(directory)
  await workspace.ready
  const driver = new GlxV2Driver(await createGlxKey(), workspace)
  const pages = paths.map(path => ({ id: path, title: path, path, width: 1280, height: 720 }))
  const base = createGlxModel({ title: '候选稿', entry: paths[0], files: {
    '.guoling/deck.json': Buffer.from(JSON.stringify({ pages, toc: [{ pageIds: paths }] })),
    ...Object.fromEntries(paths.map(path => [path, Buffer.from('')])),
  } })
  return (path: string, revision: number) => {
    const model = structuredClone(base)
    for (const key of paths) model.resources.assets[key] = Buffer.from(source(key))
    const snapshot: DocumentSnapshot = { model, revision, documentId: 'doc', epoch: 'epoch',
      binding: { kind: 'untitled', suggestedName: '候选稿.glx' }, dirty: true, saving: false,
      undoDepth: 0, redoDepth: 0, recoverable: true }
    const { context } = glxWorkflowPage(snapshot, path)
    return { ...freezeGlxPage(snapshot, context, []), glx: { snapshot, driver } }
  }
}
