import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const script = fileURLToPath(new URL('../execution-checkpoint.mjs', import.meta.url))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guoling-checkpoint-'))
  const file = path.join(root, 'docs/development-plan/EXECUTION_CHECKPOINT.json')
  const execute = (env, ...args) => spawnSync(process.execPath, [script, '--root', root, ...args], { env, encoding: 'utf8', timeout: 15000, windowsHide: true })
  const invokeWithEnv = (env, ...args) => {
    const result = execute(env, ...args)
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr || result.error?.message)
    return JSON.parse(result.stdout.trim())
  }
  const invoke = (...args) => invokeWithEnv(process.env, ...args)
  const write = (name, value) => { const file = path.join(root, name); fs.writeFileSync(file, JSON.stringify(value)); return name }
  invoke('init', 'recovery-smoke')
  return { root, file, execute, invoke, invokeWithEnv, write, state: () => JSON.parse(fs.readFileSync(file, 'utf8')) }
}

function renameFault(f, { failures, supervisorOnly = false, code = 'EPERM' }) {
  const preload = path.join(f.root, 'rename-fault.mjs')
  const faultLog = path.join(f.root, 'rename-faults.txt')
  fs.writeFileSync(preload, `
import fs from 'node:fs'
if (!${supervisorOnly} || process.argv.includes('_supervise')) {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const rename = fs.renameSync
  let remaining = ${failures}
  fs.renameSync = function (source, destination) {
    if (destination === ${JSON.stringify(f.file)} && remaining-- > 0) {
      fs.appendFileSync(${JSON.stringify(faultLog)}, 'fault\\n')
      throw Object.assign(new Error('injected checkpoint rename ${code}'), { code: '${code}' })
    }
    return rename.call(this, source, destination)
  }
}
`)
  return {
    env: { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + pathToFileURL(preload).href].filter(Boolean).join(' ') },
    faults: () => fs.readFileSync(faultLog, 'utf8').trim().split('\n').length,
  }
}
async function awaitRun(f, jobId) {
  const deadline = Date.now() + 18000
  while (Date.now() < deadline) {
    const run = f.state().runs[jobId]
    if (['passed', 'failed', 'timed_out'].includes(run?.status)) return f.invoke('expand', jobId)
    await pause(80)
  }
  throw new Error(`Timed out reading persisted result: ${f.file}`)
}

test('detached command finishes after launch client exits; recovery never replays it', async () => {
  const f = fixture()
  const spec = f.write('run.json', { taskId: 'success', command: [process.execPath, '-e', "setTimeout(()=>{require('fs').appendFileSync('effects.txt','once\\n');console.log('finished')},350)"], timeoutMs: 10000 })
  const launch = f.invoke('run', spec)
  // invoke has exited. Only its detached supervisor and child remain.
  const run = await awaitRun(f, launch.jobId)
  assert.equal(run.status, 'passed')
  assert.equal(run.exitCode, 0)
  assert.match(fs.readFileSync(path.join(f.root, run.log), 'utf8'), /finished/)
  assert.equal(f.state().tasks.success.status, 'in_progress', 'command success is not semantic acceptance')
  f.invoke('reconcile'); f.invoke('reconcile')
  assert.equal(fs.readFileSync(path.join(f.root, 'effects.txt'), 'utf8'), 'once\n')
  f.invoke('task', f.write('done.json', { id: 'success', status: 'verified', evidence: [run.statusFile] }))
  assert.equal(f.state().tasks.success.status, 'verified')
})

test('transient Windows checkpoint rename EPERM retries the same atomic write', () => {
  const f = fixture()
  const fault = renameFault(f, { failures: 2 })
  f.invokeWithEnv(fault.env, 'task', f.write('patch.json', { id: 'retained', status: 'pending' }))
  assert.equal(fault.faults(), 2)
  assert.equal(f.state().tasks.retained.status, 'pending')
})

test('post-spawn checkpoint failure preserves the actual child exit without replay', async () => {
  const f = fixture()
  // Exhaust all rename attempts for the initial running metadata, then allow final persistence.
  const fault = renameFault(f, { failures: 6, supervisorOnly: true })
  const spec = f.write('run.json', { taskId: 'metadata', command: [process.execPath, '-e', "require('fs').appendFileSync('effects.txt','once\\n');setTimeout(()=>console.log('real child completed'),1200)"], timeoutMs: 10000 })
  const launch = f.invokeWithEnv(fault.env, 'run', spec)
  const run = await awaitRun(f, launch.jobId)
  assert.equal(fault.faults(), 6)
  assert.equal(run.status, 'passed')
  assert.equal(run.exitCode, 0)
  assert.equal(run.error, undefined)
  const log = fs.readFileSync(path.join(f.root, run.log), 'utf8')
  assert.match(log, /Checkpoint start metadata: injected checkpoint rename EPERM; continuing to observe child/)
  assert.match(log, /real child completed/)
  assert.equal(fs.readFileSync(path.join(f.root, 'effects.txt'), 'utf8'), 'once\n')
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, run.statusFile), 'utf8')).exitCode, 0)
})

test('checkpoint failure before spawn prevents the command and keeps prior state', () => {
  for (const code of ['EPERM', 'EIO']) {
    const f = fixture()
    const before = f.state()
    const fault = renameFault(f, { failures: 100, code })
    const spec = f.write('run.json', { taskId: 'blocked', command: [process.execPath, '-e', "require('fs').appendFileSync('effects.txt','unexpected\\n')"], timeoutMs: 1000 })
    const result = f.execute(fault.env, 'run', spec)
    assert.ifError(result.error)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, new RegExp('injected checkpoint rename ' + code))
    assert.equal(fault.faults(), code === 'EPERM' ? 6 : 1)
    assert.deepEqual(f.state(), before)
    assert.equal(fs.existsSync(path.join(f.root, 'effects.txt')), false)
  }
})

test('explicitly unbounded work keeps the supervisor and records the actual child exit', async () => {
  const f = fixture()
  f.invoke('task', f.write('later.json', { id: 'later', status: 'pending' }))
  const command = [process.execPath, '-e', 'setTimeout(() => console.log("completed"), 350)']
  const job = f.invoke('run', f.write('open.json', { taskId: 'open', command, timeoutMs: null, nextAction: 'Inspect output.' }))
  const run = await awaitRun(f, job.jobId)
  assert.equal(run.status, 'passed')
  assert.match(fs.readFileSync(path.join(f.root, run.log), 'utf8'), /completed/)
  assert.equal(f.state().tasks.open.status, 'in_progress')
  const [current, later] = f.invoke('status').tasks
  assert.equal(current.id, 'open')
  assert.equal(later.id, 'later')
  assert.equal(current.nextAction, 'Inspect output.')
  assert.equal(f.state().tasks.open.nextAction, '', 'command hint stays separate from the task')
})

test('nonzero exit and timeout leave work in progress and preserve the return point', async () => {
  const f = fixture()
  f.invoke('task', f.write('work.json', { id: 'failure', status: 'in_progress', goalRefs: ['G'], criterionRef: 'G.edit', nextAction: 'Check the edit.' }))
  const failure = f.invoke('run', f.write('fail.json', { taskId: 'failure', command: [process.execPath, '-e', "console.error('expected failure');process.exit(7)"], timeoutMs: 10000 }))
  assert.equal((await awaitRun(f, failure.jobId)).exitCode, 7)
  const [work] = f.invoke('reconcile').tasks
  assert.equal(work.status, 'in_progress')
  assert.equal(work.nextAction, 'Check the edit.')
  assert.equal(work.criterionRef, 'G.edit')
  assert.deepEqual(work.goalRefs, ['G'])
  assert.equal(work.lastTest.status, 'failed')
  assert.equal(work.lastTest.log, failure.log)
  const timeout = f.invoke('run', f.write('timeout.json', { taskId: 'timeout', command: [process.execPath, '-e', 'setInterval(()=>{},1000)'], timeoutMs: 400 }))
  assert.equal((await awaitRun(f, timeout.jobId)).status, 'timed_out')
  assert.equal(f.state().tasks.timeout.status, 'in_progress')
})

test('parallel writers keep both task updates and all checkpoints parse', async () => {
  const f = fixture()
  const patches = ['a', 'b', 'c', 'd'].map(id => f.write(`${id}.json`, { id, status: 'pending', nextAction: `Do ${id}` }))
  await Promise.all(patches.map(patch => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, '--root', f.root, 'task', patch], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''; child.stderr.on('data', b => stderr += b)
    child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(stderr)))
  })))
  assert.deepEqual(Object.keys(f.state().tasks).sort(), ['a', 'b', 'c', 'd'])
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(f.root, 'output/execution-checkpoints/previous.json'), 'utf8')))
})

test('lost supervisor prevents replay without changing the task or return point', () => {
  const f = fixture()
  const state = f.state()
  state.tasks.orphan = { id: 'orphan', status: 'in_progress', tests: [], blockers: [], nextAction: 'Check the edit.' }
  state.runs.lost = { jobId: 'lost', taskId: 'orphan', status: 'running', statusFile: 'missing-result.json', log: 'old.log' }
  fs.writeFileSync(f.file, JSON.stringify(state))
  const [work] = f.invoke('reconcile').tasks
  assert.equal(f.state().runs.lost.status, 'orphaned')
  assert.equal(work.unknownRun.commandOutcome, 'unknown')
  assert.equal(work.unknownRun.status, 'orphaned')
  assert.deepEqual(f.state().tasks.orphan, state.tasks.orphan)
  const spec = f.write('retry.json', { taskId: 'orphan', command: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 1000 })
  const replay = spawnSync(process.execPath, [script, '--root', f.root, 'run', spec], { encoding: 'utf8', windowsHide: true })
  assert.notEqual(replay.status, 0)
  assert.match(replay.stderr, /unresolved process/)
})

test('explicit resolution survives checkpoint recovery without replay or claiming success', async () => {
  const f = fixture()
  const state = f.state()
  state.tasks.orphan = { id: 'orphan', status: 'in_progress', tests: [], blockers: [], nextAction: 'Confirm the source.' }
  state.runs.lost = { jobId: 'lost', taskId: 'orphan', status: 'orphaned', exitCode: null, statusFile: 'output/execution-checkpoints/lost/result.json', log: 'old.log' }
  fs.writeFileSync(f.file, JSON.stringify(state))
  const evidence = f.write('inspection.json', { processesStopped: true, effectsReviewed: true })
  f.invoke('resolve-run', f.write('resolution-input.json', { jobId: 'lost', note: 'Inspected logs, files and stopped processes; original exit remains unknown.', evidence: [evidence] }))
  let resolved = f.state()
  assert.equal(resolved.runs.lost.status, 'resolved')
  assert.equal(resolved.runs.lost.exitCode, null)
  assert.equal(resolved.runs.lost.resolution.commandOutcome, 'unknown')
  assert.equal(resolved.runs.lost.resolution.originalStatus, 'orphaned')
  assert.deepEqual(resolved.runs.lost.resolution.evidence, [evidence])
  assert.deepEqual(resolved.tasks.orphan, state.tasks.orphan)
  assert.deepEqual(resolved.tasks.orphan.tests, [])
  assert.equal(resolved.lastSuccessfulOperation, null)
  assert.equal(fs.existsSync(path.join(f.root, state.runs.lost.statusFile)), false, 'manual resolution must not fabricate a command result')
  // Model a lost checkpoint write after the independent resolution receipt was saved.
  fs.writeFileSync(f.file, JSON.stringify(state))
  f.invoke('reconcile')
  const [work] = f.invoke('reconcile').tasks
  resolved = f.state()
  assert.equal(resolved.runs.lost.status, 'resolved')
  assert.equal(work.unknownRun.commandOutcome, 'unknown')
  assert.equal(work.unknownRun.resolutionFile, resolved.runs.lost.resolutionFile)
  assert.deepEqual(resolved.tasks.orphan, state.tasks.orphan)
  assert.equal(resolved.lastSuccessfulOperation, null)
  assert.equal(fs.existsSync(path.join(f.root, 'effects.txt')), false)
  f.invoke('task', f.write('blocked.json', { id: 'orphan', status: 'blocked', blockers: ['Source unavailable'] }))
  const retry = f.invoke('run', f.write('explicit-retry.json', { taskId: 'orphan', command: [process.execPath, '-e', "require('fs').appendFileSync('effects.txt','explicit\\n')"], timeoutMs: 10000, nextAction: 'Command hint.' }))
  assert.equal((await awaitRun(f, retry.jobId)).status, 'passed')
  assert.equal(fs.readFileSync(path.join(f.root, 'effects.txt'), 'utf8'), 'explicit\n')
  const [blocked] = f.invoke('status').tasks
  assert.equal(blocked.status, 'blocked')
  assert.equal(blocked.nextAction, 'Confirm the source.')
  assert.deepEqual(blocked.blockers, ['Source unavailable'])
  assert.equal(blocked.unknownRun, undefined)
})

test('resolution requires evidence and refuses a live supervisor or child', () => {
  const f = fixture()
  const state = f.state()
  state.tasks.active = { id: 'active', status: 'blocked', tests: [], blockers: [] }
  state.runs.active = { jobId: 'active', taskId: 'active', status: 'orphaned', statusFile: 'output/execution-checkpoints/active/result.json', log: 'active.log' }
  fs.writeFileSync(f.file, JSON.stringify(state))
  const invokeRejected = (input, pattern) => {
    const result = spawnSync(process.execPath, [script, '--root', f.root, 'resolve-run', f.write('resolve.json', input)], { encoding: 'utf8', timeout: 15000, windowsHide: true })
    assert.ifError(result.error)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, pattern)
    assert.equal(f.state().runs.active.status, 'orphaned')
    assert.equal(fs.existsSync(path.join(f.root, 'output/execution-checkpoints/active/resolution.json')), false)
  }
  invokeRejected({ jobId: 'active', note: 'Reviewed', evidence: [] }, /requires jobId/)
  invokeRejected({ jobId: 'active', note: ' ', evidence: ['inspection.json'] }, /requires jobId/)
  for (const field of ['supervisorPid', 'childPid']) {
    state.runs.active[field] = process.pid
    fs.writeFileSync(f.file, JSON.stringify(state))
    invokeRejected({ jobId: 'active', note: 'Reviewed', evidence: ['inspection.json'] }, /supervisor or child is alive/)
    delete state.runs.active[field]
  }
})

test('existing terminal command evidence is reconciled and never replaced by manual resolution', () => {
  const f = fixture()
  const state = f.state()
  state.tasks.known = { id: 'known', status: 'in_progress', tests: [], blockers: [], nextAction: 'Check the edit.' }
  state.runs.known = { jobId: 'known', taskId: 'known', status: 'orphaned', statusFile: 'known-result.json', log: 'known.log' }
  fs.writeFileSync(f.file, JSON.stringify(state))
  f.write('known-result.json', { jobId: 'known', taskId: 'known', status: 'failed', exitCode: 7, log: 'known.log' })
  const before = fs.readFileSync(path.join(f.root, 'known-result.json'), 'utf8')
  const input = f.write('known-resolution.json', { jobId: 'known', note: 'Reviewed', evidence: ['known.log'] })
  const rejected = spawnSync(process.execPath, [script, '--root', f.root, 'resolve-run', input], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.ifError(rejected.error)
  assert.notEqual(rejected.status, 0)
  assert.match(rejected.stderr, /command result exists/)
  assert.equal(fs.readFileSync(path.join(f.root, 'known-result.json'), 'utf8'), before)
  const [work] = f.invoke('reconcile').tasks
  assert.equal(work.status, 'in_progress')
  assert.equal(work.nextAction, 'Check the edit.')
  assert.equal(work.lastTest.exitCode, 7)
  assert.equal(f.state().runs.known.status, 'failed')
  assert.equal(f.invoke('expand').runs.known.exitCode, 7)
})

test('explicit backup restoration recovers the previous state and retains the damaged copy', () => {
  const f = fixture()
  f.invoke('task', f.write('one.json', { id: 'retained', status: 'pending' }))
  const previous = f.state()
  f.invoke('task', f.write('two.json', { id: 'retained', status: 'blocked', nextAction: 'Inspect the latest failure.' }))
  assert.equal(f.state().tasks.retained.status, 'blocked')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root, 'output/execution-checkpoints/previous.json'), 'utf8')), previous)
  fs.writeFileSync(f.file, '{broken')
  f.invoke('restore-previous')
  const restored = f.state()
  assert.deepEqual(restored.tasks, previous.tasks)
  assert.deepEqual(restored.runs, previous.runs)
  assert.equal(restored.recovery.source, 'output/execution-checkpoints/previous.json')
  assert.equal(fs.readFileSync(path.join(f.root, restored.recovery.damaged), 'utf8'), '{broken')
})

test('migration round-trips closed work while failures, unknown operations and live commitments stay recoverable', () => {
  const f = fixture()
  const active = { id: 'open', status: 'blocked', blockers: ['Requires a decision'], nextAction: 'Keep both versions.',
    tests: [{ jobId: 'bad', status: 'failed', exitCode: 7, error: 'conversion failed' }] }
  const done = { id: 'done', status: 'verified', goalRefs: ['G'], criterionRef: 'G.edit', evidence: ['review.txt'], tests: [] }
  const state = { ...f.state(), schemaVersion: 1, tasks: { done, open: active }, runs: {
    bad: { jobId: 'bad', taskId: 'open', status: 'failed', exitCode: 7, error: 'conversion failed' },
    past: { jobId: 'past', taskId: 'done', status: 'resolved', resolutionFile: 'resolved.json', resolution: { commandOutcome: 'unknown' } },
    lost: { jobId: 'lost', taskId: 'open', status: 'orphaned', statusFile: 'lost/result.json', log: 'lost/log' },
  }, lastSuccessfulOperation: { taskId: 'done', status: 'verified' }, archive: 'older:index.json' }
  fs.writeFileSync(f.file, JSON.stringify(state))
  f.invoke('migrate')
  const hot = f.state()
  const text = fs.readFileSync(f.file, 'utf8')
  assert.match(text, /^    "done": \{.*"archiveRef":\s*\d+\},?$/m)
  assert.match(text, /^    "bad": \{.*"archiveRef":\s*\d+\},?$/m)
  assert.match(text, /^    "open": \{\n/m)
  assert.deepEqual(f.invoke('expand'), state)
  assert.deepEqual(hot.tasks.open, active)
  assert.deepEqual(hot.runs.lost, state.runs.lost)
  assert.deepEqual(hot.runs.past, state.runs.past)
  assert.equal(hot.tasks.done.evidence, undefined)
  assert.deepEqual(f.invoke('expand', 'done'), done)
  assert.deepEqual(f.invoke('expand', 'bad'), state.runs.bad)
  const status = f.invoke('status')
  assert.equal(status.processes[0].jobId, 'lost')
  assert.equal(status.tasks[0].lastTest.error, 'conversion failed')
  assert.equal(status.tasks[0].unknownRun.commandOutcome, 'unknown')
  const denied = f.execute(process.env, 'run', f.write('retry.json', { taskId: 'open', command: [process.execPath, '-v'], timeoutMs: 3000 }))
  assert.match(denied.stderr, /unresolved process/)
  f.invoke('task', f.write('reopen.json', { id: 'done', status: 'in_progress' }))
  assert.deepEqual(f.state().cold, hot.cold)
  assert.deepEqual(f.state().tasks.done.evidence, done.evidence)
  assert.deepEqual(f.state().tasks.done.goalRefs, done.goalRefs)
  fs.writeFileSync(f.file, 'broken')
  f.invoke('restore-previous')
  const restored = f.invoke('expand')
  assert.deepEqual(restored.tasks, state.tasks)
  assert.deepEqual(restored.runs.past, state.runs.past)
  assert.deepEqual(restored.runs.bad, state.runs.bad)
  assert.equal(restored.runs.lost.status, 'orphaned')
  assert.deepEqual(restored.lastSuccessfulOperation, state.lastSuccessfulOperation)
})

test('a previous hot snapshot owns its archive prefix even after another verification or a damaged cold file', () => {
  const f = fixture()
  const proof = f.write('proof.json', { actual: true })
  const accept = id => f.invoke('task', f.write('verified.json', { id, status: 'verified', evidence: [proof] }))
  accept('a')
  const previous = f.state()
  accept('b')
  const file = path.join(path.dirname(f.file), previous.cold.file)
  assert.ok(f.state().cold.rows > previous.cold.rows)
  fs.writeFileSync(file, 'damaged archive')
  f.invoke('restore-previous')
  assert.deepEqual(f.invoke('expand', 'a').evidence, [proof])
  assert.equal(f.state().tasks.b, undefined)
  assert.equal(fs.readFileSync(path.join(f.root, f.state().recovery.damaged + '.archive.jsonl'), 'utf8'), 'damaged archive')
  assert.equal(f.invoke('expand').lastSuccessfulOperation.taskId, 'a')
})

