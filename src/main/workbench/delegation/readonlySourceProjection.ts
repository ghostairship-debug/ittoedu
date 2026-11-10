import { resolveJobArtifactSource } from '../../../core/tools/HostArtifactTools'

type SourceRead = { source: string; version?: string; offset?: number }
export interface ReadonlySourceView {
  source: string
  name: string
  mimeType: string
  version?: string
  byteLength: number
  read: SourceRead
  text?: string
  representation?: { kind: 'image-input' } | { mimeType: string; read: SourceRead }
  omitted?: { reason: 'binary-source'; detail: string }
}
interface ModelSource extends Partial<ReadonlySourceView> {
  id: string
  name: string
  mimeType: string
  group?: string
  textFrom?: string
}

/** Request-local display identities only. The frozen Job and report keep every
 * original locator/version; no filename classifies or removes author content. */
export function readonlySourceProjection(views: readonly ReadonlySourceView[]) {
  const sourceGroups: Array<{ id: string; kind: 'compute' | 'delegation'; job: string }> = []
  const groups = new Map<string, string>(), bodies = new Map<string, string>()
  const sources = views.map((view, index): ModelSource => {
    const id = `source-${index + 1}`
    let artifact: ReturnType<typeof resolveJobArtifactSource> = null
    try { artifact = resolveJobArtifactSource(view.source) } catch { /* Keep an unfamiliar original locator verbatim. */ }
    // Only the host's exact frozen Job copy naming is factored. An excerpt keeps
    // its real continuation locator/offset rather than claiming complete text.
    const compact = artifact && view.name === `jobs/${artifact.job}/${artifact.name}`
      && !(view.representation && 'mimeType' in view.representation)
    let model: ModelSource
    if (compact && artifact) {
      const key = `${artifact.kind}:${artifact.job}`
      let group = groups.get(key)
      if (!group) {
        group = `group-${sourceGroups.length + 1}`; groups.set(key, group)
        sourceGroups.push({ id: group, kind: artifact.kind, job: artifact.job })
      }
      model = { id, group, name: artifact.name, mimeType: view.mimeType,
        ...(view.text !== undefined ? { text: view.text } : {}),
        ...(view.representation ? { representation: view.representation } : {}),
        ...(view.omitted ? { omitted: view.omitted } : {}) }
    } else model = { id, ...view }
    if (view.text !== undefined) {
      const textFrom = bodies.get(view.text)
      if (textFrom && JSON.stringify({ textFrom }).length < JSON.stringify({ text: view.text }).length) {
        delete model.text; model.textFrom = textFrom
      } else if (!textFrom) bodies.set(view.text, id)
    }
    return model
  })
  const references = views.map(({ text: _text, ...reference }, index) => ({ id: sources[index]!.id, ...reference }))
  return { sources, sourceGroups, references }
}
