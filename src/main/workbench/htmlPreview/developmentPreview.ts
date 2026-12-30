import { promises as fs } from 'node:fs'
import path from 'node:path'
import { indexHtmlElements } from '../../../shared/html/htmlSourceScanner'
import { cssImportReferences } from '../../../shared/composition/projectReferences'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { HtmlResourceSource } from '../../../core/htmlImport/types'
import { isGlb } from '../mediaFiles/glbFileEditing'
import { resolveHtmlPreviewResource } from './htmlPreviewResources'
import { htmlPreviewResponse } from './htmlPreviewResponse'
import type { LocalDevelopment } from './localDevelopment'
import type { ProjectSource } from '../viteProjectCopy'
import { randomUUID } from 'node:crypto'
import { instrumentDomTextPreview, rememberJsxMap, type ViteJsxMaps } from './viteJsxText'
import { instrumentVuePreview } from './viteVueText'

async function requestProject(session: LocalDevelopment, pathname: string, method: string, accept: string) {
  const { origin } = session.status
  if (!origin || !pathname.startsWith('/')) throw new Error('开发服务未运行。')
  const signal = session.signal
  const resource = pathname.startsWith(session.basePath) ? pathname : session.basePath + pathname.slice(1)
  return fetch(origin + resource, { method, redirect: 'error', headers: { accept },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000) })
}

/** Vite may serve either a project file or a file from public/ at the same URL.
 * Only offer an editor when the exact bytes identify one local original. */
async function rememberModel(session: LocalDevelopment, url: string, body: Uint8Array, models: Map<string, string>) {
  const pathname = new URL(url).pathname
  if (!pathname.startsWith(session.basePath)) return
  const name = decodeURIComponent(pathname.slice(session.basePath.length))
  if (!/\.glb$/i.test(name) || /[\\:\0]/.test(name) || name.split('/').some(part => !part || part === '..' || part === '.')) return
  const [projectFile, publicFile] = await Promise.all([name, 'public/' + name].map(async relative => {
    const file = await resolveHtmlPreviewResource(session.root, relative)
    if (!file || !/\.glb$/i.test(file)) return
    return (await fs.readFile(file)).equals(body) ? file : undefined
  }))
  if (projectFile && publicFile && projectFile !== publicFile) return
  const file = projectFile ?? publicFile
  if (file) models.set(file, path.relative(session.root, file).split(path.sep).join('/'))
}

export async function developmentResource(session: LocalDevelopment, pathname: string, request: Request,
  sources: HtmlResourceSource[], models?: Map<string, string>, jsxMaps?: ViteJsxMaps, styles?: Set<string>) {
  const method = request.method
  try {
    const response = await requestProject(session, pathname, method, request.headers.get('accept') ?? '*/*')
    const contentType = response.headers.get('content-type') ?? 'application/octet-stream'
    let body: Uint8Array | null = method === 'HEAD' || response.status === 204 ? null : new Uint8Array(await response.arrayBuffer())
    if (styles && body && response.ok && contentType.includes('javascript')) {
      const url = new URL(response.url)
      if (url.pathname.startsWith(session.basePath) && /\.css$/i.test(url.pathname)
        && !/\.module\.css$/i.test(url.pathname) && !['raw', 'inline', 'url'].some(key => url.searchParams.has(key))) {
        let name: string
        try { name = decodeURIComponent(url.pathname.slice(session.basePath.length)) } catch { name = '' }
        if (name && !name.includes('\\') && !name.split('/').some(part => !part || part === '..' || part === 'node_modules')) styles.add(name)
      }
    }
    if (jsxMaps && body && response.status === 200) {
      rememberJsxMap(jsxMaps, request.url, response.url, session.basePath, body)
      body = instrumentVuePreview(jsxMaps, request.url, body)
      body = instrumentDomTextPreview(jsxMaps, request.url, body)
    }
    if (models && method === 'GET' && response.status === 200 && body && isGlb(body)) {
      // Losing the file while the request is in flight must not break playback.
      await rememberModel(session, response.url, body, models).catch(() => {})
    }
    return htmlPreviewResponse(body, { status: response.status, contentType, method, resourceSources: sources })
  } catch {
    return htmlPreviewResponse('开发服务未响应，请检查项目后重新加载预览。', { status: 502, method })
  }
}

// Ask the already running Vite instance to transform changed CSS. Use a fresh
// module URL so a fast undo does not depend on the file watcher's timing.
export async function refreshDevelopmentStyles(session: LocalDevelopment, names: Set<string>, sources: ProjectSource[]) {
  const root = session.previewRoot
  if (!session.status.currentDraft || session.starting) throw new Error('请先启动当前稿预览。')
  // Keep Vite's URL spelling for requests, but select the draft by the host file's identity.
  const drafts = new Map(sources.map(item => [normalizeWorkspacePath(path.join(session.root, item.name)), item]))
  const usedDrafts = new Set<ProjectSource>()
  // Vite folds @import into the requesting stylesheet. The frame only has
  // style elements for those roots, never for their private dependencies.
  const sheets = new Map<string, { file: string; source: string; previous: string; imports: string[] }>()
  const pending = new Set(names)
  for (const name of pending) {
    const file = await resolveHtmlPreviewResource(root, name)
    const original = await resolveHtmlPreviewResource(session.root, name)
    if (!file && !original && !names.has(name)) continue // package or Vite alias
    if (!file || !original) throw new Error('样式文件已移动，请刷新当前稿。')
    const draft = drafts.get(normalizeWorkspacePath(original))
    if (draft) usedDrafts.add(draft)
    const source = draft?.source ?? await fs.readFile(original, 'utf8')
    const previous = await fs.readFile(file, 'utf8')
    const imports: string[] = []
    for (const { reference } of cssImportReferences(source)) {
      if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(reference)) continue
      let target: string
      try { target = decodeURIComponent(reference.split(/[?#]/)[0]!) }
      catch { throw new Error('样式引用编码无效：' + reference) }
      const child = path.posix.join(target.startsWith('/') ? '.' : path.posix.dirname(name), target)
      if (!/\.css$/i.test(child) || child.includes('\\') || child.split('/').some(p => p === '..' || p === 'node_modules')) continue
      imports.push(child)
      pending.add(child)
    }
    sheets.set(name, { file, source, previous, imports })
  }
  const changes = [...sheets].filter(([, sheet]) => sheet.source !== sheet.previous)
  const affected = new Set(changes.map(([name]) => name))
  for (const child of affected) {
    for (const [name, sheet] of sheets) if (sheet.imports.includes(child)) affected.add(name)
  }
  // Transform against one copy, including cross-file imports. A failed
  // transform must not consume an earlier edit that the frame never saw.
  const updates: { id: string; css: string }[] = []
  if (root !== session.previewRoot) throw new Error('当前稿已切换。')
  try {
    for (const [, { file, source }] of changes) await fs.writeFile(file, source)
    for (const name of names) {
      if (!affected.has(name)) continue
      const { file } = sheets.get(name)!
      const url = '/' + name.split('/').map(encodeURIComponent).join('/') + '?direct&revision=' + randomUUID()
      const response = await requestProject(session, url, 'GET', 'text/css')
      if (!response.ok || !response.headers.get('content-type')?.includes('text/css'))
        throw new Error('Vite 未能更新 ' + name + '，请检查样式后重试。')
      updates.push({ id: file.split(path.sep).join('/'), css: await response.text() })
    }
  } catch (error) {
    if (root === session.previewRoot)
      await Promise.allSettled(changes.map(([, { file, previous }]) => fs.writeFile(file, previous)))
    throw error
  }
  const styleInputs = sources.filter(item => usedDrafts.has(item))
    .map(({ documentId, epoch, revision }) => ({ documentId, epoch, revision }))
  return { styles: updates, styleInputs }
}

export async function developmentEntry(session: LocalDevelopment, source: string) {
  try {
    const [response, disk] = await Promise.all([
      requestProject(session, '/index.html', 'GET', 'text/html'),
      fs.readFile(path.join(session.previewRoot, 'index.html'), 'utf8'),
    ])
    if (!response.ok) throw new Error('开发服务无法加载网页入口。')
    const transformed = await response.text()
    if (source === disk) return transformed

    // A dirty entry remains the source of truth. Keep its text and author
    // records, adding only Vite's module startup scripts for this preview.
    const startup = indexHtmlElements(transformed).elements.filter(element => {
      if (element.name !== 'script' || !element.endTag) return false
      const tag = transformed.slice(element.startTag.start, element.startTag.end)
      return /\bsrc\s*=\s*["'][^"']*\/@vite\/client["']/.test(tag)
        || /\/@react-refresh["']/.test(transformed.slice(element.content.start, element.content.end))
    }).map(element => transformed.slice(element.full.start, element.full.end)).join('')
    if (!startup) return source
    const first = indexHtmlElements(source).elements.find(element => element.name === 'script')
    const at = first?.full.start ?? source.length
    return source.slice(0, at) + startup + source.slice(at)
  } catch {
    return '<!doctype html><meta charset="utf-8"><p>开发服务无法加载 index.html。请检查项目后重新加载预览。</p>'
  }
}
