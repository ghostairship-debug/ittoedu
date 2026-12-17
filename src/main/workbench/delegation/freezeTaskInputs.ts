import path from 'node:path'
import { componentProjectFiles } from '../../../core/projectFiles/componentPlatform'
import { webAuthorChanges } from '../../../core/course/webAuthorContent'
import { prepareComponentProjectFileSource, type ComponentProjectFile } from '../../../core/projectFiles/componentPlatform/projection'
import { isSourceDocumentModel, type DocumentSnapshot } from '../../../shared/workbench/document'
import type { PreparedTaskSource } from '../../../shared/workbench/toolPorts'
import type { ComputeJobInput } from '../../../shared/workbench/compute'
import { sourceResourceFiles } from '../documentSourceResources'
import { MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../../core/tools/modelDeliveryBudget'
import { coursewarePlanningStage, type TaskCapabilitySelection } from '../../../shared/workbench/taskCapabilities'

/** Supply short author manuscripts with their frozen references on the first turn.
 * Long documents keep the normal file reader and its complete paging contract. */
export function creationManuscripts(selection: TaskCapabilitySelection, sources: readonly PreparedTaskSource[]): Map<string, string> {
  const texts = new Map<string, string>()
  const includeManuscripts = coursewarePlanningStage(selection) || selection.skills?.includes('orchestrate-courseware#references/production.md')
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
  disk(source: string): Promise<{ name: string; bytes: Uint8Array; version: string }>
}
const encoder = new TextEncoder()
const textExtension = /\.(?:html?|css|[cm]?js|[jt]sx?|json|md|markdown|txt|svg)$/i
const modelView = (source: string, version: string, text: string) => ({ mimeType: 'text/plain',
  text: text.length <= 64_000 ? text : text.slice(0, 64_000) + `\n[模型表示省略 ${text.length - 64_000} 字符；完整来源已冻结，可沿 read 继续读取]`,
  read: { source, version, ...(text.length > 64_000 ? { offset: 64_000 } : {}) } })
const resourceView = (source: string, name: string, version: string, bytes: Uint8Array) => {
  if (!textExtension.test(name)) return undefined
  try { return modelView(source, version, new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { return undefined }
}

/** Logical aggregate addresses can also name directories in the same projection.
 * Resolve that distinction once for this capture; source references keep their
 * original project addresses and concrete content/dependency paths stay intact. */
function materializedProjectPaths(files: readonly ComponentProjectFile[]): Map<ComponentProjectFile, string> {
  const key = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name
  const directories = new Set<string>()
  for (const file of files) {
    const parts = file.path.split('/')
    for (let length = 1; length < parts.length; length++) directories.add(key(parts.slice(0, length).join('/')))
  }
  const occupied = new Set([...files.map(file => key(file.path)), ...directories])
  return new Map(files.map(file => {
    let name = file.path
    if (file.kind === 'framework' && !file.binding && directories.has(key(name))) {
      for (let index = 1; ; index++) {
        const candidate = `${name}/index${index === 1 ? '' : `-${index}`}.json`
        if (occupied.has(key(candidate))) continue
        occupied.add(key(candidate)); name = candidate; break
      }
    }
    return [file, name] as const
  }))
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
    if (current && isSourceDocumentModel(current.model)) {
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
    } else if (current?.model.kind === 'course-v10') {
      const version = `document:${current.documentId}:${current.epoch}:${current.revision}`
      // This is the same formal file projection consumed by project.read/apply,
      // including current Source dependencies and resource bytes, never the saved GLX.
      const files = componentProjectFiles(current.model.project, current.model.resources)
      const materializedPaths = materializedProjectPaths(files)
      for (const file of files) {
        active()
        // Directory captures intentionally leave builtin author sources lazy.
        // A complete task copy must prepare those same sources before reading
        // their bytes, even when no earlier project.read has warmed the loader.
        await prepareComponentProjectFileSource(file)
        active()
        const bytes = file.bytes ?? (file.content === undefined ? undefined : encoder.encode(file.content))
        if (!bytes) continue
        const reference = `${source}#project:${file.path}`
        const changes = options.modelRepresentation !== false && file.binding?.kind === 'instance-authoring'
          ? webAuthorChanges(current.model.project.instances[file.binding.instanceId]!) : undefined
        inputs.push({ source: reference, name: `${path.basename(filename)}.current/${materializedPaths.get(file)!}`, mimeType: file.mimeType ?? 'text/plain',
          bytes: new Uint8Array(bytes), version,
          ...(changes ? { modelRepresentation: { mimeType: 'application/json', text: JSON.stringify({ currentEdits: changes,
            note: '对应位置原文匹配时以 current 为准，unverified 尚未定位。' }), read: { source: reference, version } } }
            : options.modelRepresentation !== false && file.content !== undefined ? { modelRepresentation: modelView(reference, version, file.content) } : {}) })
      }
    } else {
      const file = await ports.disk(source)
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
