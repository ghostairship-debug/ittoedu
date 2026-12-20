import { preparedProgramVersion } from '../../../core/course/embeddedProgram'
import type { ComponentInstance } from '../../../shared/contracts/component-platform/project'
import type { EmbeddedProgramRunner } from '../../../shared/workbench/embeddedProgramFiles'
import { prepareWorkspaceProgram } from '../contentApply/workspaceProgram'
import type { ImportDiagnostic } from './types'
import { readVersionProgramFiles } from './workspaceProgramFiles'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { WorkspaceProgramSource } from '../../../shared/workbench/workspaceLinks'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import { sourceResourceFiles } from '../documentSourceResources'
import { captureProgramOriginal } from './programOriginal'

function readStoredProgram(entry: string, files: Map<string, Uint8Array>) {
  return readVersionProgramFiles({ paths: [...files.keys()], async read(name) {
    const bytes = files.get(name)
    if (!bytes) throw new Error('缺少原文件 ' + name)
    return bytes
  } }, entry)
}

/** An untitled tab owns its source directory. Its suggested name is never a disk path. */
export async function prepareUntitledProgram(instance: ComponentInstance, snapshot: DocumentSnapshot): Promise<WorkspaceProgramSource> {
  const { binding, model } = snapshot
  if (binding.kind !== 'untitled' || model.kind !== 'text' || !isHtmlDocument(snapshot))
    throw new Error('请重新选择尚未另存的网页。')
  const files = sourceResourceFiles(model.resources)
  let entry = binding.suggestedName
  for (let index = 1; files.has(entry); index++) entry = '网页-' + index + '.html'
  files.set(entry, new TextEncoder().encode(model.source))
  const source = await readStoredProgram(entry, files)
  const result = await prepareWorkspaceProgram({ instance, html: source.html, siblingFiles: source.siblingFiles, assetVersions: {} })
  return { version: source.version, paths: source.paths, original: captureProgramOriginal(entry, source.entryBytes, source.siblingFiles),
    data: result.data, edits: result.edits, notices: [...new Set([...source.notices ?? [], ...result.notices])] }
}

/** A legacy archive contains all source bytes but may predate the record
 * of what was installed into the GLX. Only its own files can recover that. */
export async function recoverProgramBaseline(instance: ComponentInstance, assets: Record<string, Uint8Array>) {
  const original = instance.authoring?.programOriginal
  if (!original || instance.authoring?.programLink) return
  if (original.adopted) return original.adopted
  const files = new Map(original.files.map(file => [file.path, assets[file.assetId]]))
  const old = await readStoredProgram(original.entry, files)
  if (old.vite || old.version !== original.version) return
  const initial = await prepareWorkspaceProgram({ instance: { ...instance, data: { html: '' }, authoring: undefined },
    html: old.html, siblingFiles: old.siblingFiles, assetVersions: {} })
  return preparedProgramVersion(initial, {})
}

/** Assemble the new program from its embedded directory alone. Reusing
 * the saved-source loader preserves nested paths, module resolution and
 * missing-file diagnostics without creating a temporary workspace. */
export const prepareEmbeddedProgramFiles: EmbeddedProgramRunner = async ({ instance, priorFiles, changes, assetVersions }) => {
  const original = instance.authoring?.programOriginal
  if (!original || instance.authoring?.programLink) throw new Error('请选择有内嵌源码的独立网页。')
  const stored = new Map(original.files.map(file => [file.path, priorFiles[file.assetId]]))
  const priorEntry = stored.get(original.entry)
  const priorManifest = stored.get('package.json')
  for (const [name, text] of Object.entries(changes)) {
    if (text === null) {
      if (name === original.entry) throw new Error('不能移除网页入口。')
      stored.delete(name)
    } else stored.set(name, new TextEncoder().encode(text))
  }
  const [originalAdopted, next] = await Promise.all([
    recoverProgramBaseline(instance, priorFiles),
    readStoredProgram(original.entry, stored),
  ])
  const projection = next.vite ? await (await import('./viteProgram.js')).buildProgramProjection(next, 'GLX · ' + original.entry,
    undefined, changes['package.json'] !== undefined && changes['package-lock.json'] === undefined ? priorManifest : undefined) : next
  // Commit the resolved lock with the source change and its playable projection.
  let revision = next
  if ('generatedLock' in projection && projection.generatedLock) {
    stored.set('package-lock.json', projection.generatedLock)
    revision = await readStoredProgram(original.entry, stored)
  }
  const result = await prepareWorkspaceProgram({ instance, html: projection.html, siblingFiles: projection.siblingFiles, assetVersions, priorEntry })
  // Capture also sees the authoring wrapper removed for playback. Keep each
  // capture-only issue with its identity, without counting both passes.
  const key = ({ level, code, message, reference }: ImportDiagnostic) => JSON.stringify([level, code, message, reference])
  const extra = new Map<string, ImportDiagnostic>(next.diagnostics.map(issue => [key(issue), issue]))
  for (const issue of result.diagnostics) extra.delete(key(issue))
  // Removing a tag must not delete the author's only copy of its file.
  const files = [...stored].map(([path, bytes]) => ({ path, bytes }))
  return { version: revision.version, paths: revision.paths, original: { entry: original.entry, files }, originalAdopted,
    data: result.data, edits: result.edits, diagnostics: [...result.diagnostics, ...extra.values()],
    notices: [...new Set([...next.notices ?? [], ...result.notices])] }
}
