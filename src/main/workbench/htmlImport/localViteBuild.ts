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
    // tsc -b can write to the original output directory independently of Vite.
    // Only offer a separately confirmed local CLI in this known case or when
    // there is no build script. Never silently skip a custom build step.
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

/** Main owns the confirmation, selected version and temporary output directory. */
export async function runViteBuild(root: string, outDir: string, signal: AbortSignal, direct = false): Promise<void> {
  signal.throwIfAborted()
  const { program, args } = invocation(outDir, direct)
  const { child, stop } = startProjectProcess(root, program, args)
  let reason = '', fallback = ''
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line: string) => {
      const text = stripVTControlCharacters(line).trim()
      if (!reason && /error TS\d+|error: .|could not resolve|cannot find module|failed to resolve|could not load/i.test(text))
        reason = text.slice(0, 260)
      if (!fallback && stream === child.stderr && text && !/^(at |npm |error during build|warning|warn\b)/i.test(text))
        fallback = text.slice(0, 260)
    })
  }
  return new Promise<void>((resolve, reject) => {
    const abort = () => { void stop().then(() => reject(signal.reason), reject) }
    signal.addEventListener('abort', abort, { once: true })
    child.once('error', () => reject(new Error(`无法启动 ${program}，请检查 Node.js 和项目目录。`)))
    child.once('close', code => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) return
      if (code === 0) return resolve()
      reject(new Error(`Vite 构建失败，${reason || fallback || '请检查项目依赖和构建脚本。'}`))
    })
  })
}
