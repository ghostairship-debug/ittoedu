import { programVersion } from './programOriginal'
import { readFile, readdir } from 'node:fs/promises'
import { posix, isAbsolute, relative, sep } from 'node:path'
import { documentRelativePathSchema } from '../../../shared/document/resources'
import { decodeHtmlSource } from '../../../shared/html/sourceEncoding'
import type { RegisteredWorkspaceRoot } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceFiles } from '../WorkspaceFiles'
import { resolveSource } from '../workspaceLinks'
import { openWorkspaceVersion, restoredWorkspaceBoundary } from '../workspaceVersions'
import { analyzeHtmlResources } from './htmlResourceAnalysis'
import { captureHtmlClosure, isHtmlDirectoryImage, validateHtmlImport } from './readHtmlClosure'

interface ProgramSource {
  read(name: string): Promise<Uint8Array>
  names(directory: string): Promise<string[]>
}

const key = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name

function workspacePath(name: string) {
  if (!documentRelativePathSchema.safeParse(name).success || name.split('/').some(part => part.toLowerCase() === '.git'))
    throw new Error('网页引用超出工作空间可用范围。')
  return name
}

async function captureProgram(entry: string, source: ProgramSource) {
  if (!/\.html?$/i.test(entry)) throw new Error('请选择 HTML 入口文件。')
  const entryBytes = await source.read(workspacePath(entry)).catch(error => {
    const message = error?.code === 'ENOENT' ? '未找到入口文件。' : error instanceof Error ? error.message : String(error)
    throw Object.assign(new Error(`无法读取网页「${entry}」。${message}`), { paths: [] as string[] })
  })
  const { text: html, notices } = decodeHtmlSource(entryBytes)
  const base = posix.dirname(entry)
  function relative(reference: string) {
    if (posix.isAbsolute(reference)) throw new Error('请使用相对于网页的文件路径。')
    return workspacePath(posix.join(base, reference))
  }
  const closure = await captureHtmlClosure({
    html, portableData: true, extractResources: analyzeHtmlResources,
    readRelative: ref => source.read(relative(ref)),
    readRelativeDirectory: async ref => {
      // Expand only a media directory explicitly identified in an image expression.
      const directory = relative(ref)
      const names = (await source.names(directory)).filter(isHtmlDirectoryImage)
      const images = new Map<string, Uint8Array>()
      for (const name of names) images.set(ref + '/' + name, await source.read(workspacePath(directory + '/' + name)))
      return images
    },
  })
  const paths = new Set<string>()
  for (const ref of closure.siblingFiles.keys()) paths.add(relative(ref))
  paths.delete(entry)
  const missing = new Map<string, string>()
  for (const { code, reference, message } of validateHtmlImport(closure)) {
    if (reference && ['missing-relative-resource', 'missing-relative-directory', 'resource-read'].includes(code)) {
      let name = reference
      try { name = relative(reference); paths.add(name) } catch { /* Do not subscribe to an out-of-workspace path. */ }
      missing.set(name, code === 'resource-read' && !message.includes('ENOENT') ? message : '未找到文件或目录')
    } else notices.push(message)
  }
  if (missing.size) {
    const detail = [...missing].map(([name, reason]) => `「${name}」${reason}`).join('。')
    throw Object.assign(new Error('网页依赖未齐，已保留上次采用稿。' + detail), { paths: [...paths].sort() })
  }
  return { html, entryBytes, siblingFiles: closure.siblingFiles, version: programVersion(entryBytes, closure.siblingFiles),
    paths: [...paths].sort(), ...(notices.length && { notices: [...new Set(notices)] }) }
}

/** Git capture can supply its already read entry. Every local lookup still
 * follows the workspace and restored-copy boundaries. */
export async function readProgramDiskFiles(root: RegisteredWorkspaceRoot, path: string, storageRoot?: string,
  entryBytes?: Uint8Array, excludeRoots?: readonly string[]) {
  async function diskPath(name: string) {
    const filename = await resolveSource(root.resolvedPath, name)
    if (excludeRoots?.some(folder => {
      const rest = relative(folder, filename)
      return rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest)
    })) throw new Error('网页依赖位于任务临时目录，请将文件保存到工作空间后再关联。')
    if (await restoredWorkspaceBoundary(root, filename, storageRoot))
      throw new Error('请将版本副本目录作为工作空间打开。')
    return filename
  }
  return captureProgram(path, {
    async read(name) {
      const filename = await diskPath(name)
      return name === path && entryBytes ? entryBytes : readFile(filename)
    },
    async names(directory) {
      return (await readdir(await diskPath(directory), { withFileTypes: true })).filter(item => item.isFile()).map(item => item.name)
    },
  })
}

/** A historical entry and all of its dependencies share one manifest.
 * There is deliberately no live-disk fallback for a missing versioned file. */
export async function readWorkspaceProgramFiles(files: WorkspaceFiles, workspaceId: string, path: string,
  commit?: string, storageRoot?: string, excludeRoots?: readonly string[]) {
  if (commit === undefined) {
    const root = files.registeredRoot(workspaceId)
    await files.resolveEntry(workspaceId, root.rootEntryId)
    return readProgramDiskFiles(root, path, storageRoot, undefined, excludeRoots)
  }
  return readVersionProgramFiles(await openWorkspaceVersion(files, workspaceId, commit, storageRoot), path)
}

export function readVersionProgramFiles(version: Awaited<ReturnType<typeof openWorkspaceVersion>>, path: string) {
  const names = new Map(version.paths.map(name => [key(name), name]))
  return captureProgram(path, {
    read: name => version.read(names.get(key(name)) ?? name),
    names: async directory => version.paths.filter(name => key(posix.dirname(name)) === key(directory)).map(name => posix.basename(name)),
  })
}
