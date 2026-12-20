import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DocumentHostService } from './DocumentHostService'
import { isContainedPath } from './htmlPreview/htmlPreviewProtocol'

export type ProjectSource = { documentId: string; epoch: string; name: string; source: string; revision: number; dirty: boolean }

function insideProject(root: string, file: string) {
  return isContainedPath(root, file) && !path.relative(root, file).split(path.sep).some(part => part === 'node_modules' || part === '.git')
}

/** Resolve editor inputs first, then capture all open source versions together. */
export async function captureProjectSources(host: DocumentHostService, root: string): Promise<ProjectSource[]> {
  const project = () => host.registry.listIdentities().filter(s => (s.kind === 'text' || s.kind === 'markdown')
    && s.binding.kind === 'file' && insideProject(root, s.binding.path))
  await Promise.all(project().map(s => host.prepareDocumentInput(s.documentId)))
  return project().flatMap(item => {
    const { binding, model, revision, dirty } = host.registry.get(item.documentId).read()
    if (binding.kind !== 'file' || (model.kind !== 'text' && model.kind !== 'markdown')) return []
    return [{ documentId: item.documentId, epoch: item.epoch, name: path.relative(root, binding.path), source: model.source, revision, dirty }]
  })
}

/** Run the project's own command against a disposable copy. Never replace a source on disk.
 * Keep Vite's generated caches local while resolving the existing packages. */
export async function viteProjectCopy(root: string, sources: ProjectSource[], signal: AbortSignal) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'guoling-web-'))
  const dispose = () => fs.rm(directory, { recursive: true, force: true, maxRetries: 3 })
    .catch(error => console.warn('本次网页工程临时目录未能回收', error))
  try {
    if (isContainedPath(root, directory)) throw new Error('项目不能包含临时工作目录，请从独立项目目录预览或构建。')
    const inputs = new Set(sources.map(s => path.join(root, s.name)))
    await fs.cp(root, directory, { recursive: true, filter: async file => {
      signal.throwIfAborted()
      if (!insideProject(root, file) || inputs.has(file)) return false
      if ((await fs.lstat(file)).isSymbolicLink()) throw new Error('项目副本暂不支持链接文件，仍可使用原开发服务：' + path.relative(root, file))
      return true
    } })
    for (const { name, source } of sources) {
      signal.throwIfAborted()
      const file = path.join(directory, name)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, source)
    }
    // Local workspace projects may resolve packages from their parent folder.
    for (let base = root; ; base = path.dirname(base)) {
      if (await linkVitePackages(base, directory, signal) || path.dirname(base) === base) break
    }
    return { directory, dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}

export async function linkVitePackages(base: string, directory: string, signal: AbortSignal) {
  const modules = path.join(base, 'node_modules'), target = path.join(directory, 'node_modules')
  const packages = await fs.readdir(modules, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  if (packages.length) await fs.mkdir(target, { recursive: true })
  for (const item of packages) {
    signal.throwIfAborted()
    if (item.name.startsWith('.vite') || item.name === '.cache' || !(item.isDirectory() || item.isSymbolicLink())) continue
    await fs.symlink(path.join(modules, item.name), path.join(target, item.name), 'junction')
  }
  return packages.length > 0
}
