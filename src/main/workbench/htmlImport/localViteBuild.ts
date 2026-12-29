import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'
import { isViteDevScript } from '../htmlPreview/localDevProcess'
import { startProjectProcess } from '../localProjectProcess'

const viteCli = './node_modules/vite/bin/vite.js'
const viteBuild = /^(?:tsc[ \t]+--noEmit[ \t]*&&[ \t]*)?vite[ \t]+build(?:[ \t]+(?:--mode|-m|--config|-c|--configLoader)(?:=|[ \t]+)(?!-)[\p{L}\p{N}._/-]+)*$/u

/** Inspect the manifest without loading any executable project files. */
export async function readViteBuild(root: string, restoringPackages = false): Promise<{ script: string; direct: boolean } | undefined> {
  try {
    const manifest = await fs.readFile(path.join(root, 'package.json'), 'utf8')
    const scripts = JSON.parse(manifest.replace(/^\uFEFF/, '')).scripts
    const script: unknown = scripts?.build
    if (typeof script === 'string' && viteBuild.test(script.trim())) return { script, direct: false }
    // Emitting tsc requires a separate opt-in. Keep the direct CLI as default.
    if (!isViteDevScript(scripts?.dev)) return
    if (script !== undefined && !(typeof script === 'string' && /^tsc[ \t]+-b[ \t]*&&[ \t]*vite[ \t]+build$/.test(script.trim()))) return
    if (restoringPackages || (await fs.stat(path.join(root, viteCli))).isFile()) return { script: script ?? '', direct: true }
  } catch { return undefined }
}

function invocation(outDir: string, direct: boolean) {
  const program = direct ? 'node' : 'npm'
  const args = direct ? [viteCli, 'build'] : ['run', 'build', '--']
  args.push('--outDir', outDir, '--base', './')
  return { program, args } as const
}

export function viteBuildCommand(outDir: string, direct = false): string {
  const { program, args } = invocation(outDir, direct)
  return [program, ...args.map(value => value === outDir ? '"' + value + '"' : value)].join(' ')
}

export function viteBuildPlan(spec: { script: string; direct: boolean }, out: string) {
  const optional = spec.direct && !!spec.script
  const checked = !spec.direct && /^tsc\s/.test(spec.script.trim())
  return {
    detail: [
      '项目脚本　' + (spec.script || '未设置 build'),
      (checked ? '项目类型检查并构建' : '仅转译构建，未运行项目类型检查') + '　' + viteBuildCommand(out, spec.direct),
      ...(optional ? ['勾选后改用　' + viteBuildCommand(out),
        'tsc -b 会按项目配置写入编译结果，绝对路径可能指向临时副本以外。'] : []),
    ],
    options: optional ? { checkboxLabel: '运行项目脚本（含 tsc -b 类型检查）', checkboxChecked: false } : {},
    select(optIn?: boolean) {
      const compile = optional && !!optIn
      return { direct: spec.direct && !compile, status: checked || compile
        ? '项目 tsc 命令通过（检查范围依项目配置）。' : '仅转译构建，未运行项目类型检查。' }
    },
  }
}

/** Main owns the confirmation, selected version and temporary output directory. */
export async function runViteBuild(root: string, outDir: string, signal: AbortSignal, direct = false): Promise<void> {
  signal.throwIfAborted()
  const { program, args } = invocation(outDir, direct)
  const { child, stop } = startProjectProcess(root, program, args)
  let reason = '', fallback = '', location = '', typeError = ''
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line: string) => {
      const text = stripVTControlCharacters(line).trim()
      if (!typeError && /error TS\d+:/i.test(text)) typeError = text.slice(0, 400)
      if (!location && !/^at /.test(text) && /\.\w+:\d+:\d+/.test(text))
        location = text.replace(/^╭─\[\s*|\s*\]$/g, '').slice(0, 300)
      if (!reason && /error TS\d+|error: .|could not resolve|cannot find module|failed to resolve|could not load/i.test(text))
        reason = text.slice(0, 260)
      if (!fallback && stream === child.stderr && text && !/^(at |npm |error during build|.*build failed|warning|warn\b)/i.test(text))
        fallback = text.slice(0, 260)
    })
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const abort = () => { void stop().then(() => { if (!settled) { settled = true; reject(signal.reason) } }, error => { if (!settled) { settled = true; reject(error) } }) }
    const cleanup = () => { signal.removeEventListener('abort', abort) }
    signal.addEventListener('abort', abort, { once: true })
    child.once('error', () => {
      cleanup()
      if (!settled) { settled = true; reject(new Error(`无法启动 ${program}，请检查 Node.js 和项目目录。`)) }
    })
    child.once('close', code => {
      cleanup()
      if (settled || signal.aborted) return
      settled = true
      if (code === 0) return resolve()
      if (typeError) return reject(new Error('TypeScript 检查失败，' + typeError))
      const message = reason || fallback || '请检查项目依赖和构建脚本。'
      reject(new Error('Vite 构建失败，' + (location && !message.includes(location) ? location + '　' : '') + message))
    })
  })
}
