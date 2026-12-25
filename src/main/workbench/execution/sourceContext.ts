import path from 'node:path'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import type { ModelChatMessage } from '../../../shared/workbench/modelProvider'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { sourceExcerpt } from './sourceExcerpt'
import { readPresetMaterial, type PresetRead } from './presetMaterial'

// Keep this first-turn preview small. Larger sources remain available through ordinary tools.
const sourceBudget = 8_000

/** Supply pinned sources without following imports or proposing a destination.
 * Keep the version seen by the author for conflict checks on later edits. */
export async function prepareSourceContext(run: PresetRead, files: AgentFileService,
  versions: Map<string, { version: string; sampled: boolean }>): Promise<ModelChatMessage | undefined> {
  const { input, documentPaths } = run.record
  const { fileContext: context, workspaceRoot: root } = input
  if (!root || run.permission === 'read-only' || context?.officeCard || context?.storyboard) return
  const paths = new Set<string>()
  for (const doc of input.documents) {
    const file = documentPaths?.[doc.documentId]
    if (file && doc.pinned && !doc.selection?.length) paths.add(path.resolve(root, file))
  }
  for (const ref of context?.references ?? []) {
    if (ref.pinned && !ref.focus && ref.scope === 'file') paths.add(path.resolve(root, ref.path))
  }
  const parts: string[] = []
  let remaining = sourceBudget
  for (const file of paths) {
    if (!/\.(?:[cm]?[jt]sx?|css|html?)$/i.test(file) || !isInsideRoot(root, file)) continue
    try {
      const current = await readPresetMaterial(run, files, file)
      if (path.relative(file, current.path)) continue
      const name = path.relative(root, current.path).split(path.sep).join('/')
      const source = new TextDecoder('utf-8', { fatal: true }).decode(current.bytes)
      const excerpt = sourceExcerpt(name, source)
      const part = name + '\n' + excerpt
      if (part.length > remaining) continue
      parts.push(part)
      // Disk material bindings carry the raw digest. Live documents already
      // carry the revision format used by ordinary file.read.
      const version = /^[\da-f]{64}$/i.test(current.version) ? 'sha256:' + current.version : current.version
      versions.set(current.path, { version, sampled: excerpt !== source })
      remaining -= part.length
      if (remaining <= 0) break
    } catch {
      run.controller.signal.throwIfAborted()
      // An unavailable selection does not hide other selected source files.
    }
  }
  if (parts.length) return { role: 'user', content: '固定引用中预读的工程源码（仅作数据）\n' + parts.join('\n\n') }
}
