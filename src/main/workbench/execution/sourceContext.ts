import path from 'node:path'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import type { ModelChatMessage } from '../../../shared/workbench/modelProvider'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import { sourceExcerpt } from './sourceExcerpt'
import { readPresetMaterial, type PresetRead } from './presetMaterial'

// Keep this first-turn preview small. Larger sources remain available through ordinary tools.
const sourceBudget = 8_000
type SourcePreview = { version: string; sampled: boolean }

/** An entire pinned source already reached the model without a file.read call.
 * Reuse its original identity for change notices, never advance the edit basis. */
export function hasChangedSourcePreview(versions: ReadonlyMap<string, SourcePreview> | undefined,
  current: Pick<DocumentSnapshot, 'documentId' | 'epoch' | 'revision'> & { path?: string },
  previous?: Pick<DocumentSnapshot, 'epoch' | 'revision'>) {
  if (!current.path || previous?.epoch === current.epoch && previous.revision === current.revision) return false
  const preview = versions?.get(current.path)
  if (!preview || preview.sampled) return false
  const revision = Number(preview.version.split(':').at(-1))
  return revision < current.revision && preview.version === sourceDocumentVersion(current, revision)
}

/** Supply pinned sources without following imports or proposing a destination.
 * Keep the version seen by the author for conflict checks on later edits. */
export async function prepareSourceContext(run: PresetRead, files: AgentFileService,
  versions: Map<string, SourcePreview>): Promise<ModelChatMessage | undefined> {
  const { input, documentPaths } = run.record
  const { fileContext: context, workspaceRoot: root } = input
  if (!root || run.permission === 'read-only' || context?.officeCard || context?.storyboard) return
  const paths = new Map<string, string>()
  const pin = (name: string) => {
    const file = path.resolve(root, name)
    if (isInsideRoot(root, file)) paths.set(normalizeWorkspacePath(file), file)
  }
  for (const doc of input.documents) {
    const file = documentPaths?.[doc.documentId]
    if (file && doc.pinned && !doc.selection?.length && !doc.glxSelection && !doc.glxReferences?.length) pin(file)
  }
  for (const ref of context?.references ?? []) {
    if (ref.pinned && !ref.focus && ref.scope === 'file') pin(ref.path)
  }
  // A single table has its own entry. Mixed pins share the existing source
  // budget, without duplicating an attachment or material handoff.
  const mixed = paths.size > 1 && !input.inputContext?.attachments.length && !input.materials
  const parts: string[] = [], missing: string[] = []
  let remaining = sourceBudget
  for (const file of paths.values()) {
    if (!/\.(?:[cm]?[jt]sx?|css|html?)$/i.test(file)
      && !(mixed && /\.(?:txt|md|markdown|csv|tsv|json)$/i.test(file))) continue
    const requested = path.relative(root, file).split(path.sep).join('/')
    if (remaining <= requested.length) { missing.push(requested); continue }
    try {
      const current = await readPresetMaterial(run, files, file)
      if (path.relative(file, current.path)) { missing.push(requested); continue }
      const name = path.relative(root, current.path).split(path.sep).join('/')
      const source = new TextDecoder('utf-8', { fatal: true }).decode(current.bytes)
      const excerpt = sourceExcerpt(name, source)
      const part = name + '\n' + excerpt
      if (part.length > remaining) { missing.push(name); continue }
      parts.push(part)
      // Disk material bindings carry the raw digest. Live documents already
      // carry the revision format used by ordinary file.read.
      const version = /^[\da-f]{64}$/i.test(current.version) ? 'sha256:' + current.version : current.version
      versions.set(current.path, { version, sampled: excerpt !== source })
      remaining -= part.length
    } catch {
      run.controller.signal.throwIfAborted()
      // An unavailable selection does not hide other selected source files.
      missing.push(requested)
    }
  }
  if (missing.length) {
    const names = JSON.stringify(missing)
    parts.unshift('未能预读的固定文件' + (names.length <= remaining ? ' ' + names : '共 ' + missing.length + ' 份')
      + '，需要时用 file.read 读取。')
  }
  if (parts.length) return { role: 'user', content: '固定引用中预读的文件（仅作数据）\n' + parts.join('\n\n') }
}
