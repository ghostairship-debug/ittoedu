import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

// Only the integrator's current verification patch can nominate whole files.
// Stored task data and recovery snapshots may contain directories or other sessions' edits.
function taskFiles(root, files) {
  if (!Array.isArray(files)) throw new Error('Expected a list of repository-relative files.')
  return [...new Set(files.map(value => {
    const file = typeof value === 'string' ? value.replaceAll('\\', '/') : ''
    if (!file || /[:*?\0\r\n]/.test(file) || file.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
      || fs.lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('List individual files in gitFiles, not directories or patterns: ' + value)
    }
    return file
  }))]
}

function gitAt(root) {
  return (...args) => {
    const result = spawnSync('git', ['--literal-pathspecs', ...args], {
      cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    if (result.error) throw result.error
    if (result.status === 1 && args[0] === 'config') return ''
    if (result.status !== 0) throw new Error('git ' + args[0] + ': ' + (result.stderr || result.stdout).trim())
    return result.stdout.trimEnd()
  }
}

export function publishVerifiedTask(root, patch, task) {
  const files = patch.gitFiles === undefined ? (task.supportOnly ? [] : patch.modifiedFiles ?? []) : patch.gitFiles
  if (Array.isArray(files) && !files.length) return { status: 'no-files' }
  if (!fs.existsSync(path.join(root, '.git'))) return { status: 'disabled' }
  const git = gitAt(root)
  const target = git('config', '--local', '--get', 'guoling.autoPush')
  if (!target) return { status: 'disabled' }
  if (process.env.GIT_INDEX_FILE || path.relative(root, git('rev-parse', '--show-toplevel'))) {
    throw new Error('Run task verification directly in the configured repository with its normal index.')
  }
  const paths = taskFiles(root, files)
  const selected = new Set(paths)
  const changes = git('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', ...paths).split('\0').filter(Boolean)
  const tracked = new Set(git('ls-files', '--cached', '-z', '--', ...paths).split('\0'))
  const changed = new Set()
  const additions = []
  for (const entry of changes) {
    const file = entry.slice(3)
    if (!selected.has(file)) throw new Error('Selection extends beyond a named file: ' + file)
    if (entry.startsWith('??')) additions.push(file)
    else if (entry[0] !== ' ' && entry[1] !== ' ') throw new Error('Resolve partial staging or conflicts before committing: ' + file)
    if (changed.has(file)) throw new Error('Conflicting index and working tree entries: ' + file)
    changed.add(file)
  }
  for (const file of paths) {
    if (!tracked.has(file) && !changed.has(file)) throw new Error('Missing or ignored task file: ' + file)
  }
  if (!changed.size) return { status: 'unchanged' }

  const branch = git('branch', '--show-current')
  if (target !== 'origin/' + branch || git('rev-parse', '--symbolic-full-name', '@{upstream}') !== 'refs/remotes/' + target
    || git('remote', 'get-url', '--push', '--all', 'origin').includes('\n')) {
    throw new Error('Current branch must track the configured target with one push destination: ' + target)
  }
  const base = git('rev-parse', 'HEAD')
  if (base !== git('rev-parse', '@{upstream}')) throw new Error('Resolve existing local or upstream commits before publishing this task.')
  // --only excludes other staged files. New paths need an index entry first.
  if (additions.length) git('add', '--intent-to-add', '--', ...additions)
  const title = String(patch.commitMessage || patch.changes?.[0] || 'Complete ' + patch.id).split(/[\r\n]/)[0]
  git('commit', '--only', '-m', title, '-m', 'Task: ' + patch.id, '--', ...changed)
  const commit = git('rev-parse', 'HEAD')
  const actual = git('diff', '--name-only', '--no-renames', '-z', base, commit).split('\0').filter(Boolean)
  if (git('rev-parse', 'HEAD^') !== base || actual.length !== changed.size || actual.some(file => !changed.has(file))) {
    throw new Error('Unexpected commit parent or file scope. Review locally before pushing ' + commit)
  }
  const ref = 'refs/heads/' + branch
  const refspec = commit + ':' + ref
  try {
    git('push', '--no-follow-tags', '--no-recurse-submodules', 'origin', refspec)
    if (git('ls-remote', '--exit-code', 'origin', ref).split('\t')[0] !== commit) throw new Error('Remote tip differs from task commit.')
  } catch (error) {
    throw new Error('Local commit retained: ' + commit + '. Check the remote before retrying git push --no-follow-tags --no-recurse-submodules origin ' + refspec + '\n' + error.message)
  }
  return { status: 'pushed', target, commit, files: actual }
}
