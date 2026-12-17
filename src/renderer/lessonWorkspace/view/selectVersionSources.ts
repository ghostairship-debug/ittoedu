import { normalizeWorkspacePath as key } from '../../../shared/workspaceIdentity'
import type { WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceVersion, WorkspaceVersionRelation } from '../../../shared/workbench/workspaceVersions'

export const hasDocumentSources = (path: string) => /\.(glx|docx|pptx)$/i.test(path)
export const isVersionPage = (path: string) => /\.html?$/i.test(path)

/** Only follow references from this entry in this commit. HTML resources are
 * resolved by the same program reader as a standalone historical page. */
export async function selectVersionSources(files: WorkspaceFilesAPI, workspaceId: string, version: WorkspaceVersion, path: string) {
  const { commit } = version
  const names = new Map(version.files.map(file => [key(file.path), file.path]))
  const selected = new Set([path])
  const warnings = new Set<string>()
  const missing = (name: string) => warnings.add('本版未收录「' + name + '」。')
  const include = (name: string) => {
    const actual = names.get(key(name))
    if (actual) selected.add(actual)
    else missing(name)
  }
  const unreadable = (name: string, reason: unknown) => warnings.add('无法读取「' + name + '」的关联信息。' +
    (reason instanceof Error ? reason.message : String(reason)))

  if (hasDocumentSources(path)) {
    try {
      const { relations, skipped } = await files({ type: 'workspace-versions', workspaceId, request: { action: 'sources', commit } })
      const outgoing = new Map<string, WorkspaceVersionRelation[]>()
      for (const relation of relations) {
        if (relation.mode === 'pinned') continue
        const destination = key(relation.destination)
        if (!outgoing.has(destination)) outgoing.set(destination, [])
        outgoing.get(destination)!.push(relation)
      }
      // Match the save operation. A referenced GLX supplies an embedded
      // workbook, not the unrelated sources of every other page it contains.
      const readers = new Set([path])
      for (const destination of readers) {
        for (const { source, embedded, state, locallyEdited, missing: absent } of outgoing.get(key(destination)) ?? []) {
          include(source)
          const actual = names.get(key(source))
          if (actual && !embedded && hasDocumentSources(actual)) readers.add(actual)
          absent?.forEach(missing)
          const pair = '「' + destination + '」采用的「' + source + (embedded ? ' · ' + embedded.name : '') + '」'
          if (state === 'different') warnings.add(pair + '与本版收录的原件不同。')
          if (state === 'unknown') warnings.add(pair + '无法核对来源版本。')
          if (locallyEdited) warnings.add(pair + '另有手动修改。')
        }
      }
      for (const name of skipped) if (selected.has(name)) unreadable(name, '')
    } catch (reason) { unreadable(path, reason) }
  }

  await Promise.all([...selected].filter(isVersionPage).map(async page => {
    try {
      const result = await files({ type: 'workspace-links', workspaceId, request: { action: 'program', path: page, commit } })
      result.paths.forEach(include)
      if (result.unavailable && result.paths.every(name => names.has(key(name)))) unreadable(page, result.unavailable)
      result.notices.forEach(notice => warnings.add(notice))
    } catch (reason) { unreadable(page, reason) }
  }))
  return { paths: [...selected], warnings: [...warnings] }
}
