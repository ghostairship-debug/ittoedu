import { sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import { committedMotionEdits, type MotionCommit } from './motionCorrection'
import { movieEvidence, movieObservation } from './movieChange'

type Identity = Pick<DocumentSnapshot, 'documentId' | 'epoch' | 'revision'>
type Capture = (draft: DocumentSnapshot, seconds: number[]) => Promise<Parameters<typeof movieEvidence>[2]>

/** The caller supplies a drained snapshot and a capturer of that snapshot.
 * A disk-only preview cannot be substituted for the editor's current draft. */
export async function filmReview(snapshot: DocumentSnapshot, current: () => Identity | undefined,
  capture: Capture, change: Pick<Parameters<typeof movieObservation>[0], 'before' | 'seconds' | 'quotes' | 'timing'>,
  commit?: MotionCommit) {
  const version = sourceDocumentVersion(snapshot)
  const same = () => {
    const live = current()
    return !!live && sourceDocumentVersion(live) === version
  }
  if (!same() || typeof snapshot.model.source !== 'string') return
  const effective = commit && committedMotionEdits(commit, version)
  if (commit && !effective) return
  const observation = movieObservation({ ...change, source: snapshot.model.source, ...effective })
  const samples = await capture(snapshot, observation.seconds)
  if (!same()) return
  return { version, revision: snapshot.revision, message: movieEvidence(snapshot.revision, observation, samples),
    replacements: effective?.edits?.map(({ oldText, newText }) => [oldText, newText]) }
}
