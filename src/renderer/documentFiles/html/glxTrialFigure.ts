import { focusPathKey } from '../../workbench/officeFocus'
import { readXlsxLinks } from '../../workbench/xlsxSourceStorage'
export * from '../../../core/course/trialFigure'

/** The frame contains the result series. Its local workbook name is never a playback dependency. */
export async function readGlxTrialOriginLink(workspace: string | null | undefined, id: string): Promise<{ id: string; label: string } | undefined> {
  if (!workspace || typeof indexedDB === 'undefined') return
  const links = await readXlsxLinks<{ id: string; label: string }>([focusPathKey(workspace), 'trial-attachment', id])
  return links.get(id)
}

export async function readGlxTrialOrigin(workspace: string | null | undefined, id: string) {
  return (await readGlxTrialOriginLink(workspace, id))?.label
}
