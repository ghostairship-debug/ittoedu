import type { DocumentModel } from '../../shared/workbench/document'
import { isSourcePath } from '../v2/projectPaths'

/** A project tool is a regular source asset. */
export function isProjectPythonScript(path: string): boolean {
  return /^tools\/(?:[^/\\]+\/)*[^/\\]+\.py$/i.test(path)
    && isSourcePath(path)
}

/** A module docstring is authored data, not a command. Ignore executable code,
 * comments and dependency metadata. No Python or package manager at discovery. */
function scriptSummary(bytes: Uint8Array): string | undefined {
  const head = new TextDecoder().decode(bytes.subarray(0, 4096))
  const source = head.split(/\r?\n/).filter(line => line.trim() && !line.trimStart().startsWith('#')).join('\n')
  const start = /^(?:r|u)?("""|'''|"|')/i.exec(source)
  if (!start) return
  const first = source.slice(start[0].length).trimStart().split('\n', 1)[0]!.split(start[1]!, 1)[0]!.trim()
  if (first) return first.length > 120 ? first.slice(0, 119) + '…' : first
}

export function projectScriptDirectory(model: DocumentModel) {
  if (model.kind !== 'text' || !model.resources.glx) return {}
  const { assets } = model.resources
  const paths = Object.keys(assets)
  const scripts = paths.filter(isProjectPythonScript)
  if (!scripts.length) return {}
  const scriptDocs: Record<string, string> = {}
  for (const path of scripts) {
    const summary = scriptSummary(assets[path])
    if (summary) scriptDocs[path] = summary
  }
  const tables = paths.filter(path => /\.(xlsx|csv|tsv)$/i.test(path) && isSourcePath(path))
  return { projectScripts: scripts,
    ...(Object.keys(scriptDocs).length && { scriptDocs }),
    ...(tables.length && { projectTables: tables.slice(0, 8).map(path => ({ path, filename: path.split('/').at(-1)! })) }),
    ...(tables.length > 8 && { moreTables: tables.length - 8 }) }
}

/** Read only an ordinary PEP 723 dependencies array in the script header.
 * No interpreter, download, or script execution during discovery. Other TOML
 * forms can use explicit dependencies on compute.run. */
export function scriptDependencies(code: string): string[] | undefined {
  const lines = code.split(/\r?\n/)
  const start = lines.findIndex(line => line.trimEnd() === '# /// script')
  if (start < 0 || lines.slice(0, start).some(line => line.trim() && !line.startsWith('#'))) return
  const end = lines.findIndex((line, i) => i > start && line.trimEnd() === '# ///')
  const invalid = () => new Error('请将脚本头的 dependencies 写成引号包裹的普通包名数组，或在 compute.run 显式传入 dependencies。')
  if (end === -1) throw invalid()
  const header = lines.slice(start + 1, end).map(line => {
    if (!line.startsWith('#')) throw invalid()
    return line.slice(1).split('#')[0]
  }).join('\n')
  const match = /^\s*dependencies\s*=\s*/m.exec(header)
  if (!match) return
  const dependencies = header.slice(match.index + match[0].length).match(/^\[[\s\S]*?\][ \t]*$/m)
  if (!dependencies || dependencies.index !== 0) throw invalid()
  // Ordinary package requirements cannot contain quotes or escapes. Support
  // TOML's literal strings and trailing comma without evaluating any code.
  let parsed: unknown
  try { parsed = JSON.parse(dependencies[0].replaceAll("'", '"').replace(/,\s*\]$/, ']')) }
  catch { throw invalid() }
  if (!Array.isArray(parsed) || !parsed.every(item => typeof item === 'string')) throw invalid()
  return parsed
}
