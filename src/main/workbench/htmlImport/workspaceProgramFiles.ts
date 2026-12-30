import { programVersion } from './programOriginal'
import { readFile, readdir } from 'node:fs/promises'
import { posix, isAbsolute, relative, sep } from 'node:path'
import { sourceImports } from '../../../shared/html/modules/sourceSyntax'
import { modulePathname } from '../../../shared/html/modules/modulePath'
import { cssImportReferences, cssUrlReferences } from '../../../shared/composition/projectReferences'
import { documentRelativePathSchema } from '../../../shared/document/resources'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { mapSrcsetUrls } from '../../../shared/html/responsiveImage'
import { decodeHtmlSource } from '../../../shared/html/sourceEncoding'
import type { RegisteredWorkspaceRoot } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceFiles } from '../WorkspaceFiles'
import { resolveSource } from '../workspaceLinks'
import { openWorkspaceVersion, restoredWorkspaceBoundary } from '../workspaceVersions'
import { analyzeHtmlResources } from './htmlResourceAnalysis'
import { captureHtmlClosure, isHtmlDirectoryImage, validateHtmlImport } from './readHtmlClosure'
import { configuredSources, viteGlob, type ProjectMatch } from './viteProjectPatterns'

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
async function viteInputs(base: string, source: ProgramSource, html: string, notices: string[]) {
  const manifest = await source.read(posix.join(base, 'package.json')).catch(() => undefined)
  if (!manifest) return
  try {
    const { scripts } = JSON.parse(decodeHtmlSource(manifest).text)
    if (![scripts?.build, scripts?.dev].some(script => typeof script === 'string' && /(?:^|\s)vite(?:\s|$)/.test(script))) return
  } catch { return }
  const inputs = new Map<string, Uint8Array>([['package.json', manifest]])
  const directories = new Map<string, Map<string, { name: string; directory: boolean }>>()
  async function entries(folder: string) {
    const cached = directories.get(folder)
    if (cached) return cached
    const children = new Map<string, { name: string; directory: boolean }>()
    for (const child of await source.entries(posix.join(base, folder))) {
      if (child.name.startsWith('.') || /^(node_modules|dist|build|coverage|credentials?|secrets?|private)(\.|$)/i.test(child.name)) continue
      children.set(key(child.name), child)
    }
    directories.set(folder, children)
    return children
  }
  async function include(ref: string) {
    if (key(ref) !== 'index.html' && !inputs.has(ref)) inputs.set(ref, await source.read(workspacePath(posix.join(base, ref))))
    return ref
  }
  async function collect(match: ProjectMatch, folder = '') {
    for (const { name, directory } of (await entries(folder)).values()) {
      const ref = posix.join(folder, name)
      if (!match(ref, directory)) continue
      if (directory) await collect(match, ref)
      else await include(ref)
    }
  }
  await collect((ref, directory) => {
    const nested = ref.includes('/')
    if (directory) return nested || /^(src|public|assets|components|styles|data)$/.test(ref)
    return ref.startsWith('public/') || /\.(?:[cm]?[jt]sx?|vue|css|scss|sass|less|styl|svg|webp|png|jpe?g|gif|ico|avif|woff2?|ttf|mp[34]|webm|wasm)$/i.test(ref)
      || (nested ? /\.(?:json|csv|html?|md|txt|ya?ml)$/i : /^(?:(?:package-lock|npm-shrinkwrap|tsconfig(?:\..+)?|jsconfig)\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/i).test(ref)
  })
  // Resolve references against this revision only. Vite URLs starting with /
  // belong to the selected project, never to the filesystem or workspace root.
  const extensions = ['', '.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json']
  async function follow(from: string, url: string, module = false) {
    const pathname = modulePathname(url.trim())
    if (!pathname || pathname.startsWith('//') || module && !/^(?:\.{1,2})?\//.test(pathname)) return
    const ref = pathname.startsWith('/') ? posix.normalize(pathname.slice(1)) : posix.join(from, pathname)
    return includeFile(ref, module)
  }
  async function includeFile(ref: string, module = false) {
    if (!documentRelativePathSchema.safeParse(ref).success) return
    if (inputs.has(ref)) return ref
    const parts = ref.split('/'), name = parts.pop()!
    let folder = ''
    for (const part of parts) {
      const child = (await entries(folder)).get(key(part))
      if (!child?.directory) return
      folder = posix.join(folder, child.name)
    }
    const children = await entries(folder)
    const file = (module ? extensions : ['']).map(ext => children.get(key(name + ext))).find(item => item && !item.directory)
    if (file) return include(posix.join(folder, file.name))
    const directory = children.get(key(name))
    if (module && directory?.directory) {
      const path = posix.join(folder, directory.name), index = await entries(path)
      const entry = extensions.map(ext => index.get(key('index' + ext))).find(item => item && !item.directory)
      if (entry) return include(posix.join(path, entry.name))
    }
  }
  // Keep unused sources in the original, but do not ask to restore their packages.
  const entryModules = new Set(['index.html'])
  const references = new Map<string, { modules: string[]; packages: string[] }>()
  async function scripts(file: string, text: string) {
    const globs: ProjectMatch[] = []
    const assets: { url: string; worker: boolean }[] = []
    const imports = sourceImports(text, node => {
      const match = viteGlob(node, file, notices)
      if (match) globs.push(match)
    }, (literal, _base, worker) => assets.push({ url: String(literal.value), worker }))
    const refs = references.get(file) ?? { modules: [], packages: [] }
    references.set(file, refs)
    for (const { url, worker } of assets) {
      const target = await follow(posix.dirname(file), url)
      if (target && worker) refs.modules.push(target)
    }
    for (const specifier of imports ?? []) {
      const name = /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=[/?#]|$)/.exec(specifier)?.[0]
      if (name) refs.packages.push(name)
      else {
        const target = await follow(posix.dirname(file), specifier, true)
        if (target) refs.modules.push(target)
      }
    }
    for (const match of globs) await collect(match)
  }
  async function styles(folder: string, text: string) {
    for (const { reference } of [...cssImportReferences(text), ...cssUrlReferences(text, true)]) await follow(folder, reference)
  }
  for (const token of scanHtmlSource(html).tokens) {
    if (token.kind === 'start-tag') {
      for (const attr of token.attributes ?? []) {
        if (!attr.decodedValue) continue
        if (attr.name === 'style') await styles('', attr.decodedValue)
        else if (attr.name === 'srcset' && (token.name === 'img' || token.name === 'source')) {
          const urls: string[] = []
          mapSrcsetUrls(attr.decodedValue, url => { urls.push(url); return undefined })
          for (const url of urls) await follow('', url)
        } else if (attr.name === 'src' || attr.name === 'poster' || token.name === 'link' && attr.name === 'href'
          || token.name === 'image' && (attr.name === 'href' || attr.name === 'xlink:href')) {
          const target = await follow('', attr.decodedValue)
          if (target && token.name === 'script' && attr.name === 'src') entryModules.add(target)
        }
      }
    } else if (token.kind === 'raw-text') {
      if (token.rawKind === 'script') await scripts('index.html', html.slice(token.span.start, token.span.end))
      if (token.rawKind === 'style') await styles('', html.slice(token.span.start, token.span.end))
    }
  }
  // Map iteration also visits newly discovered files, once each.
  for (const [file, bytes] of inputs) {
    if (file.startsWith('public/')) continue
    if (/^(?:tsconfig(?:\..+)?|jsconfig)\.json$/i.test(file)) {
      const { files, match } = configuredSources(decodeHtmlSource(bytes, false).text, file, notices)
      for (const name of files) await includeFile(name)
      await collect(match)
    } else if (/\.[cm]?[jt]sx?$/i.test(file)) {
      if (/^vite\.config\.[cm]?[jt]s$/.test(file)) entryModules.add(file)
      await scripts(file, decodeHtmlSource(bytes).text)
    } else if (/\.(?:css|scss|sass|less|styl)$/i.test(file)) await styles(posix.dirname(file), decodeHtmlSource(bytes).text)
  }
  const packages = new Set<string>()
  for (const file of entryModules) {
    const refs = references.get(file)
    if (!refs) continue
    for (const next of refs.modules) entryModules.add(next)
    for (const name of refs.packages) packages.add(name)
  }
  return { siblingFiles: inputs, imports: [...packages] }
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
  const project = key(posix.basename(entry)) === 'index.html' && /<script\b[^>]*\btype\s*=\s*["']?module\b/i.test(html)
    ? await viteInputs(base, source, html, notices) : undefined
  if (project) {
    const { siblingFiles, imports } = project
    return { vite: true, html, entryBytes, siblingFiles, imports, version: programVersion(entryBytes, siblingFiles),
      paths: [...siblingFiles.keys()].map(relative).sort(), notices, diagnostics: [] }
  }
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
