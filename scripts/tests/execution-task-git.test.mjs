import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../execution-checkpoint.mjs', import.meta.url))

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'guoling-task-git-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }))
  const root = path.join(folder, 'work')
  const remote = path.join(folder, 'origin.git')
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  // A caller's index, repository, hooks and URL rewrites must not affect this local pair.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
  Object.assign(env, {
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(folder, 'empty.gitconfig'),
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  })
  const options = { cwd: root, env, encoding: 'utf8', timeout: 15000, windowsHide: true }
  const git = (...args) => execFileSync('git', args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
  const write = (name, text) => fs.writeFileSync(path.join(root, name), text)
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [script, '--root', root, ...args], options)
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    return result
  }
  const task = (patch, { reject = false } = {}) => {
    write('patch.json', JSON.stringify({ status: 'verified', evidence: ['evidence.txt'], ...patch }))
    const result = cli('task', 'patch.json')
    if (reject) assert.notEqual(result.status, 0, result.stdout)
    else assert.equal(result.status, 0, result.stderr)
  }
  git('init', '-b', 'main')
  git('init', '--bare', '-b', 'main', remote)
  git('remote', 'add', 'origin', remote)
  for (const file of ['src/edit.txt', 'src/remove.txt', 'other.txt']) write(file, 'original\n')
  git('add', 'src', 'other.txt')
  git('commit', '-m', 'initial')
  git('push', '-u', 'origin', 'main')
  const head = () => git('rev-parse', 'HEAD')
  const origin = () => git('--git-dir', remote, 'rev-parse', 'refs/heads/main')
  const enable = () => git('config', '--local', 'guoling.autoPush', 'origin/main')
  write('evidence.txt', 'checked\n')
  const init = cli('init', 'task-git')
  assert.equal(init.status, 0, init.stderr)
  return { root, remote, write, git, task, head, origin, enable, initial: head() }
}

test('first verification pushes only listed additions, edits and deletions and preserves other work', t => {
  const f = fixture(t)
  f.enable()
  f.write('other.txt', 'staged\n')
  f.git('add', 'other.txt')
  f.write('other.txt', 'still editing\n')
  f.write('src/edit.txt', 'updated\n')
  f.write('src/新增 文件.txt', 'new\n')
  fs.unlinkSync(path.join(f.root, 'src/remove.txt'))
  const patch = { id: 'change', modifiedFiles: ['src/edit.txt', 'src/新增 文件.txt', 'src/remove.txt'] }
  f.task(patch)
  const commit = f.head()
  assert.notEqual(commit, f.initial)
  assert.equal(f.origin(), commit)
  assert.deepEqual(f.git('diff', '--no-renames', '--name-status', '-z', f.initial, commit).split('\0'),
    ['M', 'src/edit.txt', 'D', 'src/remove.txt', 'A', 'src/新增 文件.txt', ''])
  assert.equal(f.git('status', '--porcelain=v1', '-z', '--untracked-files=no'), 'MM other.txt\0')
  assert.equal(f.git('show', ':other.txt'), 'staged')
  assert.equal(fs.readFileSync(path.join(f.root, 'other.txt'), 'utf8'), 'still editing\n')

  f.write('src/edit.txt', 'later work\n')
  f.task(patch)
  assert.equal(f.head(), commit)
  assert.equal(f.origin(), commit)
  assert.equal(fs.readFileSync(path.join(f.root, 'src/edit.txt'), 'utf8'), 'later work\n')
})

test('a file list exceeding 190k characters is published in one exact commit with unrelated staging intact', t => {
  const f = fixture(t)
  f.enable()
  f.write('other.txt', 'staged\n')
  f.git('add', 'other.txt')
  f.write('other.txt', 'still editing\n')
  f.write('src/not-selected.txt', 'unrelated\n')
  const additions = Array.from({ length: 1800 }, (_, i) =>
    `src/[单项] ${'long-name-'.repeat(9)}${String(i).padStart(4, '0')}.txt`)
  assert.ok(additions.join('\0').length > 190_000)
  for (const file of additions) f.write(file, 'new\n')
  fs.unlinkSync(path.join(f.root, 'src/remove.txt'))
  // Keep an unchanged tracked file at the end to exercise all ls-files batches.
  f.task({ id: 'large-task', modifiedFiles: [...additions, 'src/remove.txt', 'src/edit.txt'] })
  const commit = f.head()
  assert.equal(f.git('rev-parse', 'HEAD^'), f.initial)
  assert.equal(f.origin(), commit)
  assert.deepEqual(f.git('diff', '--name-only', '--no-renames', '-z', f.initial, commit).split('\0').filter(Boolean).sort(),
    [...additions, 'src/remove.txt'].sort())
  assert.equal(f.git('status', '--porcelain=v1', '-z', '--untracked-files=no'), 'MM other.txt\0')
  assert.equal(f.git('show', ':other.txt'), 'staged')
  assert.equal(fs.readFileSync(path.join(f.root, 'other.txt'), 'utf8'), 'still editing\n')
})

test('auto-push is opt-in, uses only the current verification patch and honors gitFiles overrides', t => {
  const f = fixture(t)
  f.write('src/edit.txt', 'changed\n')
  const modifiedFiles = ['src/edit.txt']
  f.task({ id: 'disabled', modifiedFiles })
  assert.equal(f.head(), f.initial)
  f.enable()
  for (const status of ['pending', 'in_progress', 'blocked']) f.task({ id: 'progress', status, modifiedFiles })
  f.task({ id: 'progress' })
  f.task({ id: 'support', supportOnly: true, modifiedFiles })
  f.task({ id: 'empty', modifiedFiles, gitFiles: [] })
  assert.equal(f.head(), f.initial)
  assert.equal(f.origin(), f.initial)

  f.write('chosen.txt', 'explicit\n')
  f.task({ id: 'explicit', supportOnly: true, modifiedFiles, gitFiles: ['chosen.txt'] })
  assert.equal(f.git('diff', '--name-only', f.initial, 'HEAD'), 'chosen.txt')
  assert.equal(f.origin(), f.head())
})

test('directory selection and partly staged files are rejected without changing the index', t => {
  const f = fixture(t)
  f.enable()
  f.write('src/edit.txt', 'staged\n')
  f.task({ id: 'directory', modifiedFiles: ['src'] }, { reject: true })
  assert.equal(f.git('diff', '--cached', '--name-only'), '')
  f.git('add', 'src/edit.txt')
  f.write('src/edit.txt', 'later edit\n')
  f.task({ id: 'partial', modifiedFiles: ['src/edit.txt'] }, { reject: true })
  assert.equal(f.head(), f.initial)
  assert.equal(f.origin(), f.initial)
  assert.equal(f.git('show', ':src/edit.txt'), 'staged')
  assert.equal(fs.readFileSync(path.join(f.root, 'src/edit.txt'), 'utf8'), 'later edit\n')
})

test('verification cannot publish on another target or carry an unrelated local commit', t => {
  const f = fixture(t)
  const modifiedFiles = ['src/edit.txt']
  f.write('src/edit.txt', 'work\n')
  f.git('config', '--local', 'guoling.autoPush', 'origin/other')
  f.task({ id: 'wrong-target', modifiedFiles }, { reject: true })
  assert.equal(f.head(), f.initial)
  f.enable()
  f.task({ id: 'no-evidence', evidence: [], modifiedFiles }, { reject: true })
  assert.equal(f.head(), f.initial)
  f.write('other.txt', 'local only\n')
  f.git('commit', '-m', 'local only', '--', 'other.txt')
  const local = f.head()
  f.task({ id: 'local-ahead', modifiedFiles }, { reject: true })
  assert.equal(f.head(), local)
  assert.equal(f.origin(), f.initial)
  assert.equal(f.git('diff', '--name-only'), 'src/edit.txt')
})

test('a rejected push fails the command but retains local commit and task verification', t => {
  const f = fixture(t)
  f.enable()
  fs.writeFileSync(path.join(f.remote, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  f.write('src/edit.txt', 'verified work\n')
  f.task({ id: 'rejected', modifiedFiles: ['src/edit.txt'] }, { reject: true })
  assert.equal(f.origin(), f.initial)
  assert.equal(f.git('show', 'HEAD:src/edit.txt'), 'verified work')
  const state = JSON.parse(fs.readFileSync(path.join(f.root, 'docs/development-plan/EXECUTION_CHECKPOINT.json'), 'utf8'))
  assert.equal(state.tasks.rejected.status, 'verified')
})

test('an explicitly published checkpoint includes a self-contained hot file and matching archive', t => {
  const f = fixture(t)
  f.enable()
  const files = ['docs/development-plan/EXECUTION_CHECKPOINT.json', 'docs/development-plan/EXECUTION_CHECKPOINT.archive.jsonl']
  const patch = { id: 'handoff', modifiedFiles: files, gitFiles: files }
  f.task(patch)
  const commit = f.origin()
  assert.deepEqual(f.git('diff', '--name-only', f.initial, commit).split('\n').sort(), [...files].sort())
  const hot = JSON.parse(f.git('show', commit + ':' + files[0]))
  assert.equal(hot.tasks.handoff.evidence, undefined)
  const rows = f.git('show', commit + ':' + files[1]).split('\n')
  assert.equal(rows.length, hot.cold.rows)
  const [kind, saved] = JSON.parse(rows[hot.tasks.handoff.archiveRef])
  assert.equal(kind, 'task')
  assert.deepEqual(saved.evidence, ['evidence.txt'])
  f.task(patch)
  assert.equal(f.origin(), commit)
})
