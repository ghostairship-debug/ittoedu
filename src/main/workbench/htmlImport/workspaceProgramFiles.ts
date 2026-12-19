import { programVersion } from './programOriginal'
import { readFile, readdir } from 'node:fs/promises'
import { posix, isAbsolute, relative, sep } from 'node:path'
import { parseSourceSyntax, sourceImports } from '../../../core/components/compilation/liveSourceReferences'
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
  entries(directory: string): Promise<{ name: string; directory: boolean }[]>
}

export type ProgramDraftReader = (filename: string) => Promise<string | undefined>

const key = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name

function workspacePath(name: string) {
  if (!documentRelativePathSchema.safeParse(name).success || name.split('/').some(part => part.toLowerCase() === '.git'))
    throw new Error('网页引用超出工作空间可用范围。')
  return name
}

// A Vite entry names build inputs, not a browser resource closure. Include
// unreferenced modules under authoring roots without copying the workspace.
async function viteInputs(base: string, source: ProgramSource) {
  const manifest = await source.read(posix.join(base, 'package.json')).catch(() => undefined)
  if (!manifest) return
  try {
    const { scripts } = JSON.parse(decodeHtmlSource(manifest).text)
    if (![scripts?.build, scripts?.dev].some(script => typeof script === 'string' && /(?:^|\s)vite(?:\s|$)/.test(script))) return
  } catch { return }
  const inputs = new Map<string, Uint8Array>([['package.json', manifest]])
  const rootData = new Map<string, string>()
  const rootFiles = new Set<string>()
  async function visit(folder: string) {
    for (const { name, directory } of await source.entries(posix.join(base, folder))) {
      if (!folder && !directory) rootFiles.add(key(name))
      if (name.startsWith('.') || /^(node_modules|dist|build|coverage|credentials?|secrets?|private)(\.|$)/i.test(name)) continue
      const ref = posix.join(folder, name)
      if (directory) {
        if (folder || /^(src|public|assets|components|styles|data)$/.test(name)) await visit(ref)
      } else if (/\.(?:[cm]?[jt]sx?|vue|css|scss|sass|less|styl|svg|webp|png|jpe?g|gif|ico|avif|woff2?|ttf|mp[34]|webm|wasm)$/i.test(name)
        || (folder ? /\.(?:json|csv|html?|md|txt|ya?ml)$/i : /^(?:(?:package-lock|npm-shrinkwrap|tsconfig(?:\..+)?|jsconfig)\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/i).test(name)) {
        inputs.set(ref, await source.read(workspacePath(posix.join(base, ref))))
      } else if (!folder && /\.json$/i.test(name) && name !== 'package.json') rootData.set(key(name), name)
    }
  }
  await visit('')
  // Root JSON can coexist with unrelated workspace files. Only include
  // local module imports, resolved from the importing file in this revision.
  for (const [file, bytes] of inputs) {
    if (!rootData.size) break
    if (!/\.[cm]?[jt]sx?$/i.test(file)) continue
    const text = decodeHtmlSource(bytes).text
    if (!/\b(?:import|export|require)\b/.test(text)) continue
    for (const specifier of sourceImports(text, parseSourceSyntax) ?? []) {
      const path = specifier.split(/[?#]/, 1)[0]
      if (!/^(?:\.{1,2})?\//.test(path)) continue
      const ref = posix.isAbsolute(path) ? posix.normalize(path).slice(1) : posix.join(posix.dirname(file), path)
      if (ref.includes('/')) continue
      // Vite tries the exact file and its default script extensions before JSON.
      const candidate = ['', '.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json']
        .map(ext => key(ref + ext)).find(name => rootFiles.has(name))
      const name = candidate && rootData.get(candidate)
      if (!name) continue
      inputs.set(name, await source.read(workspacePath(posix.join(base, name))))
      rootData.delete(key(name))
    }
  }
  return inputs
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
  const project = posix.basename(entry) === 'index.html' && /<script\b[^>]*\btype\s*=\s*["']?module\b/i.test(html)
    ? await viteInputs(base, source) : undefined
  if (project) return { vite: true, html, entryBytes, siblingFiles: project, version: programVersion(entryBytes, project),
    paths: [...project.keys()].map(relative).sort(), notices, diagnostics: [] }
  const closure = await captureHtmlClosure({
    html, portableData: true, extractResources: analyzeHtmlResources,
    readRelative: ref => source.read(relative(ref)),
    readRelativeDirectory: async ref => {
      // Expand only a media directory explicitly identified in an image expression.
      const directory = relative(ref)
      const names = (await source.entries(directory)).filter(item => !item.directory).map(item => item.name).filter(isHtmlDirectoryImage)
      const images = new Map<string, Uint8Array>()
      for (const name of names) images.set(ref + '/' + name, await source.read(workspacePath(directory + '/' + name)))
      return images
    },
  })
  const paths = new Set<string>()
  for (const ref of closure.siblingFiles.keys()) paths.add(relative(ref))
  paths.delete(entry)
  const missing = new Map<string, string>()
  const diagnostics = validateHtmlImport(closure)
  for (const { code, reference, message } of diagnostics) {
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
  return { vite: false, html, entryBytes, siblingFiles: closure.siblingFiles, version: programVersion(entryBytes, closure.siblingFiles), diagnostics,
    paths: [...paths].sort(), ...(notices.length && { notices: [...new Set(notices)] }) }
}

/** Git capture can supply its already read entry. Every local lookup still
 * follows the workspace and restored-copy boundaries. */
export async function readProgramDiskFiles(root: RegisteredWorkspaceRoot, path: string, storageRoot?: string,
  entryBytes?: Uint8Array, excludeRoots?: readonly string[], readDraft?: ProgramDraftReader) {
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
      if (name === path && entryBytes) return entryBytes
      // Use the same input for dependency discovery, rendering and the
      // editable original. Only consult drafts inside the resolved workspace.
      const draft = await readDraft?.(filename)
      return draft === undefined ? readFile(filename) : new TextEncoder().encode(draft)
    },
    async entries(directory) {
      return (await readdir(directory === '.' ? root.resolvedPath : await diskPath(directory), { withFileTypes: true }))
        .filter(item => item.isFile() || item.isDirectory()).map(item => ({ name: item.name, directory: item.isDirectory() }))
    },
  })
}

/** A historical entry and all of its dependencies share one manifest.
 * There is deliberately no live-disk fallback for a missing versioned file. */
export async function readWorkspaceProgramFiles(files: WorkspaceFiles, workspaceId: string, path: string,
  commit?: string, storageRoot?: string, excludeRoots?: readonly string[], readDraft?: ProgramDraftReader) {
  if (commit === undefined) {
    const root = files.registeredRoot(workspaceId)
    await files.resolveEntry(workspaceId, root.rootEntryId)
    return readProgramDiskFiles(root, path, storageRoot, undefined, excludeRoots, readDraft)
  }
  return readVersionProgramFiles(await openWorkspaceVersion(files, workspaceId, commit, storageRoot), path)
}

export function readVersionProgramFiles(version: Awaited<ReturnType<typeof openWorkspaceVersion>>, path: string) {
  const names = new Map(version.paths.map(name => [key(name), name]))
  return captureProgram(path, {
    read: name => version.read(names.get(key(name)) ?? name),
    async entries(directory) {
      const prefix = directory === '.' ? '' : directory + '/'
      const children = new Map<string, boolean>()
      for (const path of version.paths) if (key(path).startsWith(key(prefix))) {
        const parts = path.slice(prefix.length).split('/')
        children.set(parts[0], parts.length > 1)
      }
      return [...children].map(([name, directory]) => ({ name, directory }))
    },
  })
}
