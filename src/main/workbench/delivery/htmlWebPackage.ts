import { zipSync } from 'fflate'
import { javascriptKind } from '../../../core/htmlImport/extractHtmlResources'
import { indexJavaScriptReferences } from '../../../core/htmlImport/javascriptClosureProof'
import { propertyName } from '../../../core/htmlImport/frameworks/react1927'
import { staticString } from '../../../core/htmlImport/staticDataFetch'
import { parseSourceSyntax, type SourceSyntaxNode as Node } from '../../../shared/html/modules/sourceSyntax'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { baseAttribute } from '../../../shared/html/v2/glxLocalReference'
import { resolveHtmlBase, resolveSitePath } from '../../../shared/html/resourcePath'
import { encodePortableHtml } from '../../../shared/html/sourceEncoding'
import { safeSourceRelative } from '../documentSourceResources'

function docDir(path: string) {
  const slash = path.lastIndexOf('/')
  return slash >= 0 ? path.slice(0, slash) : ''
}

function isStaticLocalLink(url?: string | null) {
  if (!url) return false
  const trimmed = url.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return false
  if (/^[a-z][\w+.-]*:/i.test(trimmed)) return false
  return true
}

// Inspect executable code and static authorized links across the entry page
// and every reached HTML subpage, resolving URLs against each document/Worker base.
function inspectWebPackage(html: string, files: ReadonlyMap<string, Uint8Array>) {
  const serverPaths = new Set<string>()
  const requiredPaths = new Set<string>()
  const optionalLinks = new Set<string>()
  const docScripts = new Map<string, string>() // scriptPath -> owning document base
  const workerScripts = new Set<string>()
  const inspectedDocs = new Set<string>()
  const inspectedScripts = new Set<string>()

  const local = (url: string | null | undefined, dir: string | null) => url && dir !== null ? resolveSitePath(dir, url) : null

  function requireServerFile(path: string | null, kind?: 'script' | 'worker') {
    if (!path) return
    serverPaths.add(path)
    requiredPaths.add(path)
    if (kind === 'worker') workerScripts.add(path)
  }

  function inspectCode(code: string, scriptDir: string | null, fetchBase: string | null, images: Map<string, string>, firstImage: string | null, isWorker: boolean) {
    const root = parseSourceSyntax(code)
    if (!root) return
    const { bindingOf, allNodes, writes } = indexJavaScriptReferences(root)
    const value = (node: Node) => node?.type === 'Identifier' ? bindingOf(node)?.initial ?? node : node
    const name = (node: Node) => node?.type === 'Identifier' ? String(node.name) : node && propertyName(node)
    const literal = (node: Node) => node && staticString(value(node))
    const url = (arg: Node) => {
      const node = value(arg)
      if (node?.type === 'NewExpression' && name(node.callee as Node) === 'URL') {
        const [path, owner] = node.arguments as Node[]
        return local(literal(path), owner && propertyName(owner) === 'url' ? scriptDir : fetchBase)
      }
      return local(literal(node), fetchBase)
    }
    const imagePath = (arg: Node) => {
      const image = value(arg)
      for (const write of writes) {
        const left = write.left as Node
        if (left && propertyName(left) === 'src' && value(left.object as Node) === image) return url(write.right as Node)
      }
      if (image?.type === 'Identifier') return images.get(String(image.name)) ?? null
      if (image?.type !== 'CallExpression') return null
      const id = literal((image.arguments as Node[])[0])
      if (name(image.callee as Node) === 'querySelector' && id === 'img') return firstImage
      return id && images.get(id.replace(/^#/, '')) || null
    }
    for (const node of allNodes) {
      if (node.type === 'ImportExpression' || node.type === 'ImportDeclaration' || node.type.startsWith('Export') && node.source) {
        const ref = literal(node.source as Node)
        if (ref && /^\.{0,2}\//.test(ref)) {
          const resolved = local(ref, scriptDir)
          if (resolved) {
            requireServerFile(resolved, isWorker ? 'worker' : undefined)
            if (!isWorker && fetchBase !== null && !docScripts.has(resolved)) docScripts.set(resolved, fetchBase)
          }
        }
      }
      if (node.type !== 'CallExpression' && node.type !== 'NewExpression') continue
      const callee = node.callee as Node, args = node.arguments as Node[], fn = name(callee)
      const receiver = callee.object as Node
      const global = receiver ? ['window', 'self', 'globalThis'].includes(String(receiver.name)) && !bindingOf(receiver) : !bindingOf(callee)
      if (fn === 'fetch' && global) requireServerFile(url(args[0]))
      if (fn === 'open' && receiver && name(value(receiver).callee as Node) === 'XMLHttpRequest') requireServerFile(url(args[1]))
      if (node.type === 'NewExpression' && global && (fn === 'Worker' || fn === 'SharedWorker')
        || fn === 'addModule' && name(receiver) === 'audioWorklet') requireServerFile(url(args[0]), 'worker')
      if (fn === 'importScripts' && global) for (const arg of args) requireServerFile(local(literal(arg), scriptDir), 'worker')
      if (fn === 'drawImage' || fn === 'createPattern') requireServerFile(imagePath(args[0]))
      if (fn === 'texImage2D' || fn === 'texSubImage2D') requireServerFile(imagePath(args.at(-1)!))
    }
  }

  function inspectHtml(source: string, pagePath: string) {
    if (inspectedDocs.has(pagePath)) return
    inspectedDocs.add(pagePath)
    const { tokens } = scanHtmlSource(source)
    const base = resolveHtmlBase(docDir(pagePath), baseAttribute(tokens)?.decodedValue ?? '')
    let firstImage: string | null = null
    const images = new Map<string, string>()
    const inline: string[] = []
    let templates = 0
    for (const [index, token] of tokens.entries()) {
      if (token.name === 'template') templates += token.kind === 'start-tag' ? 1 : -1
      if (templates || token.kind !== 'start-tag') continue
      const attr = (name: string) => token.attributes?.find(a => a.name === name)?.decodedValue
      const src = local(attr('src'), base)
      if (token.name === 'img' && src) {
        firstImage ??= src
        if (attr('id')) images.set(attr('id')!, src)
        requiredPaths.add(src)
      } else if ((token.name === 'iframe' || token.name === 'audio' || token.name === 'video' || token.name === 'source') && src) {
        requiredPaths.add(src)
      } else if (token.name === 'link') {
        const href = local(attr('href'), base)
        if (href) requiredPaths.add(href)
      } else if (token.name === 'a' || token.name === 'area') {
        const rawHref = attr('href')
        if (isStaticLocalLink(rawHref)) {
          const href = local(rawHref, base)
          if (href) optionalLinks.add(href)
        }
      }
      if (token.name !== 'script') continue
      const type = javascriptKind(attr('type') ?? null)
      if (type === 'other') continue
      if (src) {
        requiredPaths.add(src)
        if (base !== null && !docScripts.has(src)) docScripts.set(src, base)
        if (type === 'module') serverPaths.add(src)
      } else if (!attr('src') && tokens[index + 1]?.rawKind === 'script') {
        const span = tokens[index + 1].span
        inline.push(source.slice(span.start, span.end))
      }
    }
    for (const code of inline) inspectCode(code, base, base, images, firstImage, false)
  }

  inspectHtml(html, '')
  for (const [name, bytes] of files) {
    if (/\.html?$/i.test(name)) inspectHtml(new TextDecoder().decode(bytes), name)
  }

  let progress = true
  while (progress) {
    progress = false
    for (const [scriptPath, fetchBase] of [...docScripts]) {
      const key = 'doc:' + scriptPath
      if (inspectedScripts.has(key)) continue
      const bytes = files.get(scriptPath)
      if (!bytes) continue
      inspectedScripts.add(key)
      progress = true
      inspectCode(new TextDecoder().decode(bytes), docDir(scriptPath), fetchBase, new Map(), null, false)
    }
    for (const workerPath of [...workerScripts]) {
      const key = 'worker:' + workerPath
      if (inspectedScripts.has(key)) continue
      const bytes = files.get(workerPath)
      if (!bytes) continue
      inspectedScripts.add(key)
      progress = true
      const dir = docDir(workerPath)
      inspectCode(new TextDecoder().decode(bytes), dir, dir, new Map(), null, true)
    }
  }

  const paths = new Set<string>([...serverPaths, ...requiredPaths])
  return { server: serverPaths.size > 0, serverPaths, paths, optionalLinks }
}

export function webPackageRequirements(html: string, files: ReadonlyMap<string, Uint8Array>) {
  const { server, serverPaths } = inspectWebPackage(html, files)
  return { server, paths: serverPaths }
}

export async function htmlWebPackage(html: string, captured: ReadonlyMap<string, Uint8Array>,
  read: (path: string) => Promise<Uint8Array | undefined>,
  transformSubpage?: (path: string, html: string, files: ReadonlyMap<string, Uint8Array>) => Promise<string>) {
  const files = new Map(captured)
  const warnings: string[] = []
  const missingLinks = new Set<string>()
  let plan
  for (;;) {
    plan = inspectWebPackage(html, files)
    const missingRequired = [...plan.paths].filter(p => !files.has(p))
    const missingOptional = [...plan.optionalLinks].filter(p => !files.has(p) && !missingLinks.has(p) && p !== 'index.html')
    if (!missingRequired.length && !missingOptional.length) break
    for (const p of missingRequired) {
      const bytes = await read(safeSourceRelative(p))
      if (!bytes) throw new Error('网页包缺少文件 ' + p)
      files.set(p, bytes)
    }
    for (const p of missingOptional) {
      const bytes = await read(safeSourceRelative(p)).catch(() => undefined)
      if (!bytes) {
        missingLinks.add(p)
        warnings.push('链接目标未纳入网页包（缺失或不在授权范围内）：' + p)
      } else {
        files.set(p, bytes)
      }
    }
  }
  if (transformSubpage) {
    for (const [name, bytes] of [...files]) {
      if (!/\.html?$/i.test(name)) continue
      const original = new TextDecoder().decode(bytes)
      const updated = await transformSubpage(name, original, files)
      if (updated !== original) files.set(name, encodePortableHtml(updated))
    }
    plan = inspectWebPackage(html, files)
  }
  const entries: Record<string, Uint8Array> = Object.create(null)
  entries['index.html'] = encodePortableHtml(html)
  const launcher = '启动预览.cmd'
  if (plan.server) entries[launcher] = Buffer.from(previewCommand)
  for (const [name, bytes] of files) {
    if (Object.hasOwn(entries, name.toLowerCase())) throw new Error('网页包入口与依赖重名 ' + name)
    entries[safeSourceRelative(name)] = bytes
  }
  return { bytes: zipSync(entries, { level: 1 }), files, launcher: plan.server ? launcher : undefined, warnings }
}

// Windows PowerShell is built in. An ephemeral loopback socket needs no
// administrator rights, HTTP.sys reservation, or installed development tools.
const server = `
$root = [IO.Path]::GetFullPath((Get-Location).Path + '\\')
$mime = @{'.html'='text/html; charset=utf-8';'.js'='text/javascript';'.mjs'='text/javascript';'.css'='text/css';'.json'='application/json';'.wasm'='application/wasm';'.svg'='image/svg+xml';'.png'='image/png';'.jpg'='image/jpeg';'.jpeg'='image/jpeg';'.webp'='image/webp';'.wav'='audio/wav';'.mp3'='audio/mpeg';'.mp4'='video/mp4';'.webm'='video/webm'}
$server = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$server.Start()
$site = '127.0.0.1:' + $server.LocalEndpoint.Port
$url = 'http://' + $site + '/'
Write-Host $url ' - close this window to stop'
Start-Process $url
try {
  while ($true) {
    $client = $server.AcceptTcpClient()
    try {
      $client.ReceiveTimeout = 2000
      $stream = $client.GetStream()
      $reader = [IO.StreamReader]::new($stream)
      $method,$target = $reader.ReadLine().Split(' ')
      $valid = $false
      while ($line = $reader.ReadLine()) { if ($line -eq ('Host: ' + $site)) { $valid = $true } }
      $path = [Uri]::UnescapeDataString($target.Split('?')[0].TrimStart('/'))
      if (!$path) { $path = 'index.html' }
      $file = [IO.Path]::GetFullPath($root + $path)
      $ok = $valid -and $method -in 'GET','HEAD' -and $file.StartsWith($root,[StringComparison]::OrdinalIgnoreCase) -and [IO.File]::Exists($file)
      $status = '404 Not Found'; $size = 0; $type = 'application/octet-stream'
      if ($ok) {
        $status = '200 OK'; $size = [IO.FileInfo]::new($file).Length
        $ext = [IO.Path]::GetExtension($file)
        if ($mime[$ext]) { $type = $mime[$ext] }
      }
      $nl = [Environment]::NewLine
      $header = [Text.Encoding]::ASCII.GetBytes('HTTP/1.1 '+$status+$nl+'Content-Type: '+$type+$nl+'Content-Length: '+$size+$nl+'Connection: close'+$nl+$nl)
      $stream.Write($header,0,$header.Length)
      if ($ok -and $method -eq 'GET') {
        $body = [IO.File]::OpenRead($file)
        try { $body.CopyTo($stream) } finally { $body.Dispose() }
      }
    } catch { Write-Verbose $_ } finally { $client.Close() }
  }
} finally { $server.Stop() }
`.trim().replace(/(?<!\{)\n\s*/g, '; ').replace(/\n\s*/g, ' ')
const previewCommand = ['@echo off', 'pushd "%~dp0" || exit /b', 'powershell.exe -NoProfile -Command "' + server + '"', 'popd', ''].join('\r\n')
