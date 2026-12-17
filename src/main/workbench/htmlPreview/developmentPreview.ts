import { promises as fs } from 'node:fs'
import path from 'node:path'
import { indexHtmlElements } from '../../../shared/html/htmlSourceScanner'
import type { HtmlResourceSource } from '../htmlImport/types'
import { isGlb } from '../mediaFiles/glbFileEditing'
import { resolveHtmlPreviewResource } from './htmlPreviewResources'
import { htmlPreviewResponse } from './htmlPreviewResponse'
import type { LocalDevelopment } from './localDevelopment'
import { rememberJsxMap, type ViteJsxMaps } from './viteJsxText'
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
  sources: HtmlResourceSource[], models?: Map<string, string>, jsxMaps?: ViteJsxMaps) {
  const method = request.method
  try {
    const response = await requestProject(session, pathname, method, request.headers.get('accept') ?? '*/*')
    const contentType = response.headers.get('content-type') ?? 'application/octet-stream'
    let body: Uint8Array | null = method === 'HEAD' || response.status === 204 ? null : new Uint8Array(await response.arrayBuffer())
    if (jsxMaps && body && response.status === 200) {
      rememberJsxMap(jsxMaps, request.url, response.url, session.basePath, body)
      body = instrumentVuePreview(jsxMaps, request.url, body)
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
