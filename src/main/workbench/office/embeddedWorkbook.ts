import { findOfficeDraft } from './OfficeDrafts'
import { OfficeFileService, type OfficeFileHost } from './OfficeFileService'

/** One GLX snapshot in and one candidate out. The caller owns history and
 * verifies the source is still current before applying the result. */
export { projectEmbeddedWorkbookOffThread as embeddedWorkbook } from './officeContentWorker'

/** The input owner has already resolved the authorized source. Give GLX its
 * own copy of an open draft without saving it or opening a new file tab. */
export async function currentEmbeddedSource(host: OfficeFileHost, filename: string): Promise<Uint8Array | undefined> {
  const draft = findOfficeDraft(host.artifacts, filename)
  if (draft) return Uint8Array.from(await new OfficeFileService(host).readWorking(draft.binding))
}
