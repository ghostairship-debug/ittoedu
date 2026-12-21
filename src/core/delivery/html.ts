import { posix } from 'node:path'
import { build, transform, type TransformOptions } from 'esbuild'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import type { ProjectData } from '../v2/guolingProject'
import { assertSourcePath, sourceIndex } from '../v2/projectPaths'

export const safeTransformOptions = Object.freeze({
  minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: true, legalComments: 'none',
} satisfies TransformOptions)

export const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;')

const editor = /domTextOverrides|source-guoling\.|\.guoling[\\/]/i
const original = /\.(?:xls[xmb]?|doc[xm]?|ppt[xm]?|glx)$/i

export function readerOnly(html: string) {
  if (editor.test(html)) throw new Error('读者内容中仍有无法安全分离的工程元数据或覆盖回放脚本')
  return html
}

export async function minify(code: string, loader: 'js' | 'css' = 'js') {
  const result = await transform(code, { ...safeTransformOptions, loader })
  return readerOnly(result.code.trimEnd())
}

/** resolveMedia returns an already packaged location, never an author file path or blob contents. */
export type ResolveMedia = (path: string) => { url: string; mime: string }

export function mediaSource(path: string, resolve?: ResolveMedia) {
  if (original.test(path)) throw new Error('不能将工程原件作为媒体交付 ' + path)
  const media = resolve?.(path)
  if (!media || original.test(media.url) || !/^(?:video|audio|image)\/[\w.+-]+$/i.test(media.mime)) {
    throw new Error('缺少交付媒体句柄 ' + path)
  }
  assertSourcePath(media.url)
  return { ...media, url: media.url.split('/').map(encodeURIComponent).join('/') }
}

const inlineAsset = /\.(?:jpe?g|gif|png|webp|avif|svg|ico|woff2?|otf|ttf|vtt)$/i
const local = (ref: string) => !/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(ref)

export class ReaderSources {
  private readonly resolve
  constructor(private project: ProjectData, private media?: ResolveMedia) {
    this.resolve = sourceIndex([...Object.keys(project.files), ...project.manifest.media ?? []])
  }

  path(owner: string, ref: string) {
    const address = decodeURIComponent(ref.split(/[?#]/)[0])
    if (address.startsWith('/')) throw new Error('只能引用工程内相对路径 ' + ref)
    return this.resolve(posix.join(posix.dirname(owner), address))
  }

  text(path: string) {
    if (original.test(path)) throw new Error('不能将工程原件作为网页源码交付 ' + path)
    const value = this.project.files[path]
    if (typeof value === 'string') return value
    if (!(value instanceof Uint8Array)) throw new Error('缺少内容 ' + path)
    return new TextDecoder('utf-8', { fatal: true }).decode(value)
  }

  asset(path: string) {
    const value = this.project.files[path]
    if (inlineAsset.test(path) && value?.length) {
      if (typeof value !== 'string' && value[0] === 0x50 && value[1] === 0x4b && value[2] === 3 && value[3] === 4)
        throw new Error('不能将压缩包内嵌为媒体 ' + path)
      const ext = posix.extname(path).toLowerCase().slice(1)
      const mime = ext === 'vtt' ? 'text/vtt' : ext === 'svg' ? 'image/svg+xml' :
        /^(woff2?|otf|ttf)$/.test(ext) ? 'font/' + ext : 'image/' + (ext === 'jpg' ? 'jpeg' : ext)
      return 'data:' + mime + ';base64,' + Buffer.from(value).toString('base64')
    }
    return mediaSource(path, this.media).url
  }

  // The plugin resolves the entire graph in the authorized snapshot. No node
  // resolution, disk reads, or embedding an original Office package as data.
  async bundle(code: string, path: string, loader: 'js' | 'css') {
    if (loader === 'css' && !/@import|url\s*\(/i.test(code)) return minify(code, loader)
    const result = await build({
      ...safeTransformOptions, bundle: true, write: false, logLevel: 'silent',
      stdin: { contents: code, loader, sourcefile: path }, format: 'esm',
      plugins: [{ name: 'project', setup: api => {
        api.onResolve({ filter: /.*/ }, args => {
          if (!local(args.path)) return { path: args.path, external: true }
          const target = this.path(args.namespace === 'project' ? args.importer : path, args.path)
          if (args.kind === 'url-token') return { path: this.asset(target), external: true }
          return { path: target, namespace: 'project' }
        })
        api.onLoad({ filter: /.*/, namespace: 'project' }, args => {
          const ext = posix.extname(args.path).toLowerCase()
          if (!/^\.(?:m?js|json|css)$/.test(ext)) throw new Error('不支持的导入 ' + args.path)
          return { contents: this.text(args.path), loader: ext === '.css' ? 'css' : ext === '.json' ? 'json' : 'js' }
        })
      } }],
    })
    if (result.outputFiles.length !== 1) throw new Error('网页依赖需要额外交付文件 ' + path)
    return readerOnly(result.outputFiles[0].text)
  }
}

/** Preserve authored markup, script order, classic script globals and inert
 * script types. Rebuilding the document through a DOM would add an HTML shell. */
export async function compileHtml(html: string, owner = '', sources?: ReaderSources, setup = '') {
  const { tokens } = scanHtmlSource(html)
  const slice = (n: number) => html.slice(tokens[n].span.start, tokens[n].span.end)
  let output = ''
  for (let i = 0; i < tokens.length; i++) {
    const { kind, name, attributes = [], span } = tokens[i]
    if (kind === 'comment') continue
    if (setup && !(kind === 'doctype' || kind === 'text' && !slice(i).trim() ||
      kind === 'start-tag' && ['html', 'head', 'meta', 'base'].includes(name!))) {
      output += setup
      setup = ''
    }
    if (kind !== 'start-tag') {
      output += slice(i)
      continue
    }
    const attr = (key: string) => attributes.find(a => a.name === key)?.decodedValue ?? ''
    const type = attr('type').trim().split(';')[0].toLowerCase()
    const script = name === 'script'
    const js = script && (!type || type === 'module' || /^(?:text|application)\/(?:java|ecma)script$/.test(type))
    const css = name === 'style' && (!type || type === 'text/css')
    const metadata = attributes.some(a => /^data-guoling-(?:editor|source|project|override|workbook-snapshot)/.test(a.name))
    if (name === 'meta' && (metadata || editor.test(slice(i)))) continue
    if (script && (metadata || type === 'application/json' && tokens[i + 1]?.kind === 'raw-text' && editor.test(slice(i + 1)))) {
      if (tokens[i + 1]?.kind === 'raw-text') i++
      if (tokens[i + 1]?.kind === 'end-tag' && tokens[i + 1].name === name) i++
      continue
    }

    let tag = slice(i)
    for (const a of [...attributes].reverse()) {
      let replacement: string | undefined
      const ref = a.decodedValue
      if (/^data-guoling-(?:editor|source|project|override)/.test(a.name)) replacement = ''
      else if (ref && a.name === 'srcdoc') {
        replacement = 'srcdoc="' + escapeHtml(await compileHtml(ref, owner, sources)) + '"'
      } else if (sources && ref && local(ref)) {
        const sheet = name === 'link' && a.name === 'href' && attr('rel').toLowerCase() === 'stylesheet'
        if (a.name === 'src' && js || sheet) {
          const path = sources.path(owner, ref)
          if (sheet ? !/\.css$/i.test(path) : !/\.m?js$/i.test(path)) throw new Error('网页代码文件类型错误 ' + path)
          const code = sources.text(path)
          const bundled = sheet || type === 'module' ? await sources.bundle(code, path, sheet ? 'css' : 'js') : await minify(code)
          const uri = 'data:text/' + (sheet ? 'css' : 'javascript') + ';charset=utf-8,' + encodeURIComponent(bundled)
          replacement = a.name + '="' + escapeHtml(uri) + '"'
        } else if (a.name === 'poster' || a.name === 'src' && ['img', 'source', 'audio', 'video', 'track'].includes(name!)) {
          replacement = a.name + '="' + escapeHtml(sources.asset(sources.path(owner, ref))) + '"'
        }
      }
      if (replacement !== undefined) tag = tag.slice(0, a.span.start - span.start) + replacement + tag.slice(a.span.end - span.start)
    }
    output += tag
    if ((js || css) && tokens[i + 1]?.kind === 'raw-text') {
      const code = slice(++i)
      output += sources && (css || type === 'module') ? await sources.bundle(code, owner, css ? 'css' : 'js') :
        await minify(code, css ? 'css' : 'js')
    }
  }
  return readerOnly(output + setup)
}
