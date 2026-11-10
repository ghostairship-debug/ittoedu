import { resolveJobArtifactSource } from '../../../core/tools/HostArtifactTools'
import type { PreparedTaskSource } from '../../../shared/workbench/toolPorts'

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

/** Complete text views shared by single-request review and the existing native checker loop. */
export function readonlyPreparedSourceViews(sources: readonly PreparedTaskSource[], imageInput = true): ReadonlySourceView[] {
  return sources.map(({ source, name, mimeType, version, bytes, modelRepresentation }) => {
    const metadata = { source, name, mimeType, version, byteLength: bytes.byteLength,
      read: modelRepresentation?.read ?? { source, version } }
    let text = modelRepresentation?.text
    if (text === undefined && (mimeType.toLowerCase().startsWith('text/') || /(?:json|xml|javascript|ecmascript|typescript|yaml)(?:$|;)/i.test(mimeType))) {
      try { const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes); if (!decoded.includes('\0')) text = decoded }
      catch { /* Original bytes remain in their source owner. */ }
    }
    if (imageInput && /^image\/(?:png|jpeg|webp|gif)$/i.test(mimeType))
      return { ...metadata, representation: { kind: 'image-input' as const } }
    if (text === undefined) return { ...metadata, omitted: { reason: 'binary-source' as const,
      detail: imageInput ? '完整来源已保留在任务副本；此条没有可用的文字表示，模型输入省略二进制正文。可按来源和版本继续回读，不能据此推断图片或其他二进制内容。'
        : '完整来源由原候选Job保留；此处没有附带二进制正文。冻结候选实际画面须用view.observe取得，不能由来源元数据推断画面或动作结果。' } }
    return { ...metadata, text,
      ...(modelRepresentation ? { representation: { mimeType: modelRepresentation.mimeType, read: metadata.read } } : {}) }
  })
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
