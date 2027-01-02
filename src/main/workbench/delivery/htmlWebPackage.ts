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

// Inspect executable code only. Ordinary relative media, including images in
// a page with a canvas, can be opened directly without a local server.
export function webPackageRequirements(html: string, files: ReadonlyMap<string, Uint8Array>) {
  const { tokens } = scanHtmlSource(html)
  const base = resolveHtmlBase('', baseAttribute(tokens)?.decodedValue ?? '')
  let firstImage: string | null = null
  const paths = new Set<string>(), scripts = new Set<string>(), images = new Map<string, string>()
  const local = (url?: string | null, dir = base) => url && dir !== null ? resolveSitePath(dir, url) : null
  function requireFile(path: string | null, script = false) {
    if (!path) return
    paths.add(path)
    if (script) scripts.add(path)
  }
  function inspect(code: string, dir = base) {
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
        return local(literal(path), owner && propertyName(owner) === 'url' ? dir : base)
      }
      return local(literal(node))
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
        if (ref && /^\.{0,2}\//.test(ref)) requireFile(local(ref, dir), true)
      }
      if (node.type !== 'CallExpression' && node.type !== 'NewExpression') continue
      const callee = node.callee as Node, args = node.arguments as Node[], fn = name(callee)
      const receiver = callee.object as Node
      const global = receiver ? ['window', 'self', 'globalThis'].includes(String(receiver.name)) && !bindingOf(receiver) : !bindingOf(callee)
      if (fn === 'fetch' && global) requireFile(url(args[0]))
      if (fn === 'open' && receiver && name(value(receiver).callee as Node) === 'XMLHttpRequest') requireFile(url(args[1]))
      if (node.type === 'NewExpression' && global && (fn === 'Worker' || fn === 'SharedWorker')
        || fn === 'addModule' && name(receiver) === 'audioWorklet') requireFile(url(args[0]), true)
      if (fn === 'importScripts' && global) for (const arg of args) requireFile(local(literal(arg), dir), true)
      if (fn === 'drawImage' || fn === 'createPattern') requireFile(imagePath(args[0]))
      if (fn === 'texImage2D' || fn === 'texSubImage2D') requireFile(imagePath(args.at(-1)!))
    }
  }
  const inline: string[] = []
  let templates = 0
  for (const [index, token] of tokens.entries()) {
    if (token.name === 'template') templates += token.kind === 'start-tag' ? 1 : -1
    if (templates || token.kind !== 'start-tag') continue
    const attr = (name: string) => token.attributes?.find(a => a.name === name)?.decodedValue
    const src = local(attr('src'))
    if (token.name === 'img' && src) {
      firstImage ??= src
      if (attr('id')) images.set(attr('id')!, src)
    }
    if (token.name !== 'script') continue
    const type = javascriptKind(attr('type') ?? null)
    if (type === 'other') continue
    if (src) {
      scripts.add(src)
      if (type === 'module') requireFile(src)
    } else if (!attr('src') && tokens[index + 1]?.rawKind === 'script') {
      const span = tokens[index + 1].span
      inline.push(html.slice(span.start, span.end))
    }
  }
  for (const code of inline) inspect(code)
  for (const path of scripts) {
    const bytes = files.get(path)
    if (bytes) inspect(new TextDecoder().decode(bytes), path.slice(0, Math.max(0, path.lastIndexOf('/'))))
  }
  return { server: paths.size > 0, paths }
}

export async function htmlWebPackage(html: string, captured: ReadonlyMap<string, Uint8Array>,
  read: (path: string) => Promise<Uint8Array | undefined>) {
  const files = new Map(captured)
  let plan
  for (;;) {
    plan = webPackageRequirements(html, files)
    const missing = [...plan.paths].filter(path => !files.has(path))
    if (!missing.length) break
    for (const path of missing) {
      const bytes = await read(safeSourceRelative(path))
      if (!bytes) throw new Error('网页包缺少文件 ' + path)
      files.set(path, bytes)
    }
  }
  const entries: Record<string, Uint8Array> = Object.create(null)
  entries['index.html'] = encodePortableHtml(html)
  const launcher = '启动预览.cmd'
  if (plan.server) entries[launcher] = Buffer.from(previewCommand)
  for (const [name, bytes] of files) {
    if (Object.hasOwn(entries, name.toLowerCase())) throw new Error('网页包入口与依赖重名 ' + name)
    entries[safeSourceRelative(name)] = bytes
  }
  return { bytes: zipSync(entries, { level: 1 }), files, launcher: plan.server ? launcher : undefined }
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
