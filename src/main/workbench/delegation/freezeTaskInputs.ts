import path from 'node:path'
import { isSourceDocumentModel, type DocumentSnapshot } from '../../../shared/workbench/document'
import type { PreparedTaskSource } from '../../../shared/workbench/toolPorts'
import type { ComputeJobInput } from '../../../shared/workbench/compute'
import { sourceResourceFiles } from '../documentSourceResources'
import { modelToProjectData } from '../../../core/v2/glxDocumentModel'
import { serializeProjectDocuments } from '../../../core/v2/guolingProject'
import { MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../../core/tools/modelDeliveryBudget'

/** Supply short author manuscripts with their frozen references on the first turn.
 * Long documents keep the normal file reader and its complete paging contract. */
export function creationManuscripts(sources: readonly PreparedTaskSource[], includeManuscripts: boolean): Map<string, string> {
  const texts = new Map<string, string>()
  let remaining = MODEL_DELIVERY_BYTES
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (const source of sources) {
    // A user-selected, already open GLX can contain unsaved edits absent
    // from the HTML. Include the compact author view in ordinary jobs too.
    const view = source.modelRepresentation
    if (source.source.includes('#project:') && source.name.endsWith('.authoring.json') && view?.mimeType === 'application/json') {
      const size = modelJsonBytes(view.text)
      if (size <= remaining) { texts.set(source.name, view.text); remaining -= size }
      continue
    }
    if (!includeManuscripts || !/\.(?:md|markdown|txt)$/i.test(source.name) || source.source.includes('#project:') || source.source.includes('#resource:')
      || source.modelRole === 'standard-runtime' || source.bytes.byteLength > remaining) continue
    let manuscript: string
    try { manuscript = decoder.decode(source.bytes) } catch { continue }
    const size = modelJsonBytes(manuscript)
    if (size > remaining) continue
    texts.set(source.name, manuscript)
    remaining -= size
  }
  return texts
}

export interface TaskInputFreezeOptions { signal?: AbortSignal; sourceVersion?: 'current' | 'disk'; modelRepresentation?: boolean }
export interface TaskInputFreezePorts {
  assertActive(): void
  isMaterial(source: string): boolean
  material(source: string, signal?: AbortSignal, modelRepresentation?: boolean): Promise<{ name: string; mimeType: string; bytes: Uint8Array; version: string; representation?: string }>
  /** Read authority is checked before asking the current document owner; no disk read prerequisite. */
  authorize(source: string): Promise<string>
  /** A directory capture keeps its own read boundary and verifies membership/identity after freezing its files. */
  directory?(source: string, signal?: AbortSignal): Promise<{ files: readonly string[]; verify(): Promise<void> } | undefined>
  opened(filename: string): Promise<DocumentSnapshot | undefined>
  currentMedia?(filename: string): Promise<{ name: string; bytes: Uint8Array; version: string } | undefined>
  disk(source: string): Promise<{ name: string; bytes: Uint8Array; version: string }>
}
const encoder = new TextEncoder()
const textExtension = /\.(?:html?|css|[cm]?js|[jt]sx?|json|md|markdown|txt|csv|tsv|svg)$/i

/** Only complete frozen originals can replace the worker's file reader.
 * Never use an attachment excerpt or a partial rendering of a workbook here. */
export function completeAuthorTexts(sources: readonly PreparedTaskSource[]) {
  const result: { name: string; text: string }[] = []
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let remaining = MODEL_DELIVERY_BYTES
  for (const { name, bytes, mimeType, modelRole } of sources) {
    if (modelRole === 'standard-runtime' || bytes.byteLength > remaining
      || !mimeType.startsWith('text/') && !textExtension.test(name)) return
    let text: string
    try { text = decoder.decode(bytes) } catch { return }
    if (text.includes('\0')) return
    const item = { name, text }
    remaining -= modelJsonBytes(item)
    if (remaining < 0) return
    result.push(item)
  }
  return result
}
const modelView = (source: string, version: string, text: string) => ({ mimeType: 'text/plain',
  text: text.length <= 64_000 ? text : text.slice(0, 64_000) + `\n[模型表示省略 ${text.length - 64_000} 字符；完整来源已冻结，可沿 read 继续读取]`,
  read: { source, version, ...(text.length > 64_000 ? { offset: 64_000 } : {}) } })
const resourceView = (source: string, name: string, version: string, bytes: Uint8Array) => {
  if (!textExtension.test(name)) return undefined
  try { return modelView(source, version, new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { return undefined }
}

/** Full source capture and model representation share one existing source owner. */
export async function freezeTaskInputs(sources: readonly string[], ports: TaskInputFreezePorts,
  options: TaskInputFreezeOptions = {}): Promise<readonly PreparedTaskSource[]> {
  const inputs: PreparedTaskSource[] = []
  const active = () => { options.signal?.throwIfAborted(); ports.assertActive() }
  for (const source of sources) {
    active()
    if (ports.isMaterial(source)) {
      const material = await ports.material(source, options.signal, options.modelRepresentation !== false)
      active()
      inputs.push({ source, name: path.basename(material.name), mimeType: material.mimeType, bytes: new Uint8Array(material.bytes),
        version: material.version, ...(material.representation !== undefined ? { modelRepresentation: { mimeType: 'application/json', text: material.representation,
          read: { source, version: material.version } } } : {}) })
      continue
    }
    const filename = await ports.authorize(source)
    active()
    const directory = await ports.directory?.(source, options.signal)
    active()
    if (directory) {
      const key = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
      const rootName = path.basename(filename)
      if (!rootName) throw new Error('目录来源必须有可保留的目录名')
      for (const member of directory.files) {
        active()
        const relative = path.relative(filename, member)
        if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
          throw new Error('目录来源成员超出已授权目录；未冻结来源')
        const captured = await freezeTaskInputs([member], { ...ports, directory: undefined,
          authorize: async selected => {
            const authorized = await ports.authorize(selected)
            if (key(path.resolve(authorized)) !== key(path.resolve(member)))
              throw new Error('目录来源成员位置已改变或包含链接；未冻结来源')
            return authorized
          },
        }, options)
        const parent = path.dirname(relative)
        const prefix = [rootName, ...(parent === '.' ? [] : parent.split(path.sep))].join('/') + '/'
        inputs.push(...captured.map(input => ({ ...input, name: prefix + input.name })))
      }
      await directory.verify()
      active()
      continue
    }
    const current = options.sourceVersion === 'disk' ? undefined : await ports.opened(filename)
    active()
    if (current?.model.resources.glx) {
      const project = modelToProjectData(current.model)
      const version = `document:${current.documentId}:${current.epoch}:${current.revision}`
      for (const [name, value] of Object.entries({ ...project.files, ...serializeProjectDocuments(project) })) {
        active()
        const reference = `${source}#project:${name}`, text = typeof value === 'string'
        inputs.push({ source: reference, name: `${path.basename(filename)}.current/${name}`,
          mimeType: text ? 'text/plain' : 'application/octet-stream', version,
          bytes: text ? encoder.encode(value) : new Uint8Array(value),
          ...(options.modelRepresentation !== false && text ? { modelRepresentation: modelView(reference, version, value) } : {}) })
      }
    } else if (current && isSourceDocumentModel(current.model)) {
      const version = `document:${current.documentId}:${current.epoch}:${current.revision}`
      const resources = sourceResourceFiles(current.model.resources)
      const prefix = resources.size ? `${path.basename(filename)}.current/` : ''
      inputs.push({ source, name: prefix + path.basename(filename), mimeType: 'text/plain', bytes: encoder.encode(current.model.source), version,
        ...(options.modelRepresentation !== false ? { modelRepresentation: modelView(source, version, current.model.source) } : {}) })
      for (const [name, bytes] of resources) {
        const reference = `${source}#resource:${name}`, modelRepresentation = options.modelRepresentation === false ? undefined : resourceView(reference, name, version, bytes)
        inputs.push({ source: reference, name: prefix + name, mimeType: modelRepresentation ? 'text/plain' : 'application/octet-stream',
          bytes: new Uint8Array(bytes), version, ...(modelRepresentation ? { modelRepresentation } : {}) })
      }
    } else {
      const media = options.sourceVersion === 'disk' ? undefined : await ports.currentMedia?.(filename)
      const file = media ?? await ports.disk(source)
      active()
      let text: string | undefined
      if (textExtension.test(file.name)) try { text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes) } catch { /* Original bytes remain available. */ }
      inputs.push({ source, name: file.name, mimeType: text === undefined ? 'application/octet-stream' : 'text/plain',
        bytes: new Uint8Array(file.bytes), version: file.version,
        ...(options.modelRepresentation !== false && text !== undefined ? { modelRepresentation: modelView(source, file.version, text) } : {}) })
    }
    active()
  }
  return inputs
}

/** Computation consumes the same complete source capture, with no text-extraction work. */
export async function freezeComputeInputs(sources: readonly string[], freeze: (sources: readonly string[], options: TaskInputFreezeOptions) => Promise<readonly PreparedTaskSource[]>,
  signal?: AbortSignal): Promise<NonNullable<ComputeJobInput['inputs']>> {
  const inputs = await freeze(sources, { signal, sourceVersion: 'current', modelRepresentation: false })
  signal?.throwIfAborted()
  if (new Set(inputs.map(input => input.name)).size !== inputs.length) throw new Error('计算输入文件重名；请先选择不同文件名')
  // Only resources of an explicitly named source are implicit. Directory
  // members and the existing multi-file GLX projection keep their own paths.
  const requested = new Set(sources)
  const entries = new Map(inputs.filter(input => requested.has(input.source)).map(input => [input.source, input.name]))
  return inputs.map(({ name, bytes, source }) => {
    const at = source.lastIndexOf('#resource:')
    const resourceOf = at < 0 || requested.has(source) ? undefined : entries.get(source.slice(0, at))
    return { name, bytes, ...(resourceOf && { resourceOf }) }
  })
}
