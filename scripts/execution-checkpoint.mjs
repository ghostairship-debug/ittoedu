import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { auditLayer, checkTaskFocus, goalSummary, mergeGoals, requireTaskEvidence, validateGoals } from './execution-goals.mjs'
import { checkpointArchive } from './execution-archive.mjs'
import { publishVerifiedTask } from './execution-task-git.mjs'

// Development state only. Recovery never replays commands or publishes changes.
const script = fileURLToPath(import.meta.url)
const argv = process.argv.slice(2)
const rootFlag = argv.indexOf('--root')
const root = rootFlag < 0 ? path.resolve(path.dirname(script), '..') : path.resolve(argv.splice(rootFlag, 2)[1])
const stateFile = path.join(root, 'docs/development-plan/EXECUTION_CHECKPOINT.json')
const previousFile = path.join(root, 'output/execution-checkpoints/previous.json')
const previousArchive = path.join(path.dirname(previousFile), 'previous.archive.jsonl')
const lockFile = `${stateFile}.lock`
const states = new Set(['pending', 'in_progress', 'verified', 'blocked'])
const now = () => new Date().toISOString()
const relative = (file) => path.relative(root, file).replaceAll('\\', '/')
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }
const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))

function atomicJson(file, value) { atomicText(file, JSON.stringify(value, null, 2) + '\n') }

// Keep one line per cold index entry in diffs. Live work and goals stay expanded.
function checkpointText(state) {
  function fields(object, indent = '') {
    const pad = indent + '  '
    const lines = []
    for (const [key, value] of Object.entries(object)) {
      if (value === undefined) continue
      const index = object === state && (key === 'tasks' || key === 'runs')
      const compact = object !== state && value?.archiveRef !== undefined
      const text = index ? fields(value, pad) : JSON.stringify(value, null, compact ? 0 : 2).replaceAll('\n', '\n' + pad)
      lines.push(pad + JSON.stringify(key) + ': ' + text)
    }
    return lines.length ? '{\n' + lines.join(',\n') + '\n' + indent + '}' : '{}'
  }
  return fields(state) + '\n'
}

function atomicText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  let fd
  try {
    fd = fs.openSync(temporary, 'wx')
    fs.writeFileSync(fd, text)
    fs.fsyncSync(fd)
    fs.closeSync(fd); fd = undefined
    // Windows can briefly deny replacement while another reader holds the file.
    // Retry only the same flushed temporary file, never the state change or command.
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(temporary, file); break }
      catch (error) {
        if (process.platform !== 'win32' || error.code !== 'EPERM' || attempt >= 5) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1))
      }
    }
    if (process.platform !== 'win32') {
      const dir = fs.openSync(path.dirname(file), 'r')
      try { fs.fsyncSync(dir) } finally { fs.closeSync(dir) }
    }
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
}

function readState(raw) {
  if (!fs.existsSync(stateFile)) throw new Error('Checkpoint missing; run init first.')
  const state = raw ? JSON.parse(raw.replace(/^\uFEFF/, '')) : json(stateFile)
  if (![1, 2].includes(state.schemaVersion) || !state.tasks || !state.runs) throw new Error('Unsupported checkpoint shape.')
  return state
}

async function update(change) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true })
  const owner = { pid: process.pid, nonce: crypto.randomUUID(), createdAt: now() }
  const deadline = Date.now() + 10000
  while (true) {
    try { fs.writeFileSync(lockFile, JSON.stringify(owner), { flag: 'wx' }); break }
    catch (e) {
      if (e.code !== 'EEXIST') throw e
      try {
        const previous = json(lockFile)
        if (!alive(previous.pid)) {
          const abandoned = `${lockFile}.abandoned-${crypto.randomUUID()}`
          fs.renameSync(lockFile, abandoned)
          fs.unlinkSync(abandoned)
          continue
        }
      } catch (lockError) {
        if (lockError.code === 'ENOENT') continue
        // A partially written live lock is never removed based on its age.
      }
      if (Date.now() >= deadline) throw new Error(`Checkpoint lock busy: ${lockFile}`)
      await pause(40)
    }
  }
  try {
    const before = fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : null
    const state = before === null ? null : readState(before)
    const archive = checkpointArchive(stateFile, state?.cold)
    const next = change(state, archive)
    if (command !== 'migrate') next.lastSavedAt = now()
    if (json(lockFile).nonce !== owner.nonce) throw new Error('Checkpoint writer lost its lock.')
    // New rows retain the complete previous prefix. A heartbeat never copies
    // the archive. Seed the recovery copy once on a fresh checkout.
    const hot = archive.compact(next, (file, content) => {
      atomicText(previousArchive, content)
      atomicText(file, content)
    })
    if (hot.cold && !fs.existsSync(previousArchive)) atomicText(previousArchive, fs.readFileSync(archive.file, 'utf8'))
    if (before !== null) atomicText(previousFile, before)
    atomicText(stateFile, checkpointText(hot))
    return next
  } finally {
    try { if (json(lockFile).nonce === owner.nonce) fs.unlinkSync(lockFile) } catch { /* preserve another writer */ }
  }
}

function workspace() {
  try {
    const gitOptions = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    return {
      checkedAt: now(),
      head: execFileSync('git', ['rev-parse', 'HEAD'], gitOptions).trim(),
      status: execFileSync('git', ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-z'], { ...gitOptions, maxBuffer: 8 * 1024 * 1024 }).split('\0').filter(Boolean),
    }
  } catch (error) { return { checkedAt: now(), unavailable: String(error.message).slice(0, 500) } }
}

// A Git status scan can take longer than another writer's entire lock wait.
// Capture the advisory snapshot before serializing checkpoint mutations.
function updateWithWorkspace(change) {
  const observed = workspace()
  return update((state, archive) => {
    const next = change(state, archive)
    if (!next.workspace?.checkedAt || next.workspace.checkedAt <= observed.checkedAt) next.workspace = observed
    return next
  })
}

function task(state, id, archive) {
  if (state.tasks[id]?.archiveRef !== undefined) state.tasks[id] = archive.restore('task', state.tasks[id], id)
  state.tasks[id] ??= { id, status: 'pending', modifiedFiles: [], changes: [], tests: [], blockers: [], nextAction: '' }
  return state.tasks[id]
}

// The parent or reconcile may observe a very fast exit before PID writeback.
function writableRun(state, id, archive) {
  return state.runs[id] = archive.restore('run', state.runs[id], id)
}

function summary(state) {
  const runs = Object.values(state.runs)
  const latest = new Map(runs.map(run => [run.taskId, run]))
  const order = { in_progress: 0, blocked: 1, pending: 2, verified: 3 }
  const tasks = Object.values(state.tasks).sort((a, b) => order[a.status] - order[b.status])
  return {
    batchId: state.batchId, lastSavedAt: state.lastSavedAt,
    tasks: tasks.map(({ id, status, goalRefs, criterionRef, nextAction, blockers, tests }) => {
      const run = latest.get(id)
      const unknownRun = ['orphaned', 'resolved'].includes(run?.status)
        ? { jobId: run.jobId, status: run.status, commandOutcome: 'unknown', log: run.log, resolutionFile: run.resolutionFile }
        : undefined
      const hint = status === 'in_progress' && run?.status === 'passed' ? run.nextAction ?? tests?.at(-1)?.nextAction : ''
      return { id, status, goalRefs, criterionRef, nextAction: nextAction || hint || '', blockers,
        lastTest: status === 'verified' ? undefined : tests?.at(-1), unknownRun }
    }),
    processes: runs.filter(r => ['starting', 'running', 'orphaned'].includes(r.status)),
    lastSuccessfulOperation: state.lastSuccessfulOperation,
    checkpoint: relative(stateFile),
    ...goalSummary(state),
  }
}

// Live completion and recovery record command evidence. Task decisions stay with task patches.
function recordResult(state, run, result, archive) {
  Object.assign(run, result)
  const item = task(state, run.taskId, archive)
  item.tests = [...item.tests.filter(t => t.jobId !== run.jobId), result]
  item.updatedAt = now()
}

async function supervise(specFile) {
  const spec = json(specFile)
  const logFile = path.resolve(root, spec.log)
  const statusFile = path.resolve(root, spec.statusFile)
  const log = fs.openSync(logFile, 'a')
  let child, terminal = false, timedOut = false, heartbeat, timeout
  const finish = async (exitCode, signal, error) => {
    if (terminal) return
    terminal = true; clearInterval(heartbeat); clearTimeout(timeout)
    const result = { jobId: spec.jobId, taskId: spec.taskId, label: spec.label, status: timedOut ? 'timed_out' : error ? 'failed' : exitCode === 0 ? 'passed' : 'failed', exitCode, signal, error: error ? String(error.message ?? error) : undefined, finishedAt: now(), log: spec.log }
    if (result.status === 'passed' && spec.nextAction) result.nextAction = spec.nextAction
    atomicJson(statusFile, result)
    await updateWithWorkspace((state, archive) => {
      const run = writableRun(state, spec.jobId, archive)
      recordResult(state, run, result, archive)
      run.lastHeartbeatAt = now()
      if (result.status === 'passed') state.lastSuccessfulOperation = result
      return state
    })
    fs.closeSync(log)
  }
  try {
    child = spawn(spec.command[0], spec.command.slice(1), { cwd: path.resolve(root, spec.cwd ?? '.'), stdio: ['ignore', log, log], windowsHide: true, detached: process.platform !== 'win32', shell: false })
    child.once('error', error => { void finish(null, null, error).catch(e => { fs.writeSync(log, `\nSupervisor: ${e.stack}\n`); process.exitCode = 1 }) })
    child.once('exit', (code, signal) => { void finish(code, signal).catch(e => { fs.writeSync(log, `\nSupervisor: ${e.stack}\n`); process.exitCode = 1 }) })
    try {
      await update(state => {
        if (!terminal) Object.assign(state.runs[spec.jobId], { supervisorPid: process.pid, childPid: child.pid, status: 'running', startedAt: now(), lastHeartbeatAt: now() })
        return state
      })
    } catch (error) {
      // The child already owns the command outcome; metadata failure cannot finish it.
      fs.writeSync(log, `\nCheckpoint start metadata: ${error.message}; continuing to observe child ${child.pid}.\n`)
    }
    // A very fast child may finish while the initial state lock is being acquired.
    if (terminal) return
    heartbeat = setInterval(() => {
      void update(state => { if (!terminal) state.runs[spec.jobId].lastHeartbeatAt = now(); return state }).catch(e => fs.writeSync(log, `\nCheckpoint heartbeat: ${e.message}\n`))
    }, 10000)
    if (spec.timeoutMs === null) return
    timeout = setTimeout(() => {
      timedOut = true
      fs.writeSync(log, `\nCommand exceeded ${spec.timeoutMs} ms; stopping its recorded process tree.\n`)
      if (!child.pid) return
      if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      else { try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') } }
    }, spec.timeoutMs)
  } catch (error) { await finish(null, null, error) }
}

async function run(inputFile) {
  const input = json(path.resolve(root, inputFile))
  if (!input.taskId || !Array.isArray(input.command) || !input.command.length || !input.command.every(v => typeof v === 'string')) throw new Error('Run spec needs taskId and an executable/argument array.')
  if (input.timeoutMs !== null && (!Number.isFinite(input.timeoutMs) || input.timeoutMs < 100 || input.timeoutMs > 3600000)) throw new Error('Specify timeoutMs as null for no deadline or a number from 100 to 3600000.')
  const jobId = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`
  const folder = path.join(root, 'output/execution-checkpoints', jobId)
  fs.mkdirSync(folder, { recursive: true })
  const spec = { ...input, jobId, label: input.label ?? input.taskId, log: relative(path.join(folder, 'command.log')), statusFile: relative(path.join(folder, 'result.json')) }
  const specFile = path.join(folder, 'spec.json')
  atomicJson(specFile, spec)
  await update((state, archive) => {
    const item = task(state, spec.taskId, archive)
    checkTaskFocus(state, root, { ...item, status: 'in_progress' })
    if (Object.values(state.runs).some(r => r.taskId === spec.taskId && ['starting', 'running', 'orphaned'].includes(r.status))) throw new Error(`Task ${spec.taskId} already has an unresolved process; reconcile it first.`)
    if (item.status !== 'blocked') item.status = 'in_progress'
    item.updatedAt = now()
    state.runs[jobId] = { jobId, taskId: spec.taskId, label: spec.label, status: 'starting', requestedAt: now(), specFile: relative(specFile), log: spec.log, statusFile: spec.statusFile }
    return state
  })
  const fd = fs.openSync(path.join(folder, 'supervisor.log'), 'a')
  const worker = spawn(process.execPath, [script, '--root', root, '_supervise', specFile], { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', fd, fd] })
  try {
    await new Promise((resolve, reject) => { worker.once('spawn', resolve); worker.once('error', reject) })
    await update((state, archive) => { writableRun(state, jobId, archive).supervisorPid = worker.pid; return state })
    worker.unref()
  } finally { fs.closeSync(fd) }
  console.log(JSON.stringify({ jobId, supervisorPid: worker.pid, statusFile: spec.statusFile, log: spec.log }))
}

function resolutionPath(run) {
  return path.join(path.dirname(path.resolve(root, run.statusFile)), 'resolution.json')
}

function requireStopped(run) {
  if ((run.supervisorPid && alive(run.supervisorPid)) || (run.childPid && alive(run.childPid))) {
    throw new Error('Cannot resolve a run while its recorded supervisor or child is alive.')
  }
}

function applyResolution(run, resolution) {
  if (resolution.jobId !== run.jobId || resolution.taskId !== run.taskId || resolution.commandOutcome !== 'unknown') {
    throw new Error('Resolution identity or outcome mismatch.')
  }
  requireStopped(run)
  // Keep original exit/error fields and tests. Human acknowledgement is not a command result.
  Object.assign(run, { status: 'resolved', resolution, resolutionFile: relative(resolutionPath(run)) })
}

async function resolveRun(inputFile) {
  const input = json(path.resolve(root, inputFile))
  if (typeof input.jobId !== 'string' || !input.jobId.trim() || typeof input.note !== 'string' || !input.note.trim()
    || !Array.isArray(input.evidence) || !input.evidence.length || !input.evidence.every(value => typeof value === 'string' && value.trim())) {
    throw new Error('Run resolution requires jobId, a nonempty note and evidence references.')
  }
  return updateWithWorkspace(state => {
    const run = state.runs[input.jobId]
    if (!run || !['starting', 'running', 'orphaned'].includes(run.status)) throw new Error('Only an unresolved run can be explicitly resolved.')
    requireStopped(run)
    if (fs.existsSync(path.resolve(root, run.statusFile))) throw new Error('A command result exists; reconcile it instead of resolving an unknown outcome.')
    const resolution = {
      jobId: run.jobId, taskId: run.taskId, commandOutcome: 'unknown', resolvedAt: now(),
      note: input.note.trim(), evidence: input.evidence,
      originalStatus: run.status, originalExitCode: run.exitCode ?? null, originalSignal: run.signal ?? null,
      supervisorPid: run.supervisorPid ?? null, childPid: run.childPid ?? null,
    }
    // Independent receipt survives a failed checkpoint write; never overwrite result.json.
    atomicJson(resolutionPath(run), resolution)
    applyResolution(run, resolution)
    return state
  })
}

async function reconcile() {
  return updateWithWorkspace((state, archive) => {
    for (const run of Object.values(state.runs)) {
      if (!['starting', 'running', 'orphaned'].includes(run.status)) continue
      const resultPath = path.resolve(root, run.statusFile)
      if (fs.existsSync(resultPath)) {
        const result = json(resultPath)
        if (result.jobId !== run.jobId) throw new Error('Result identity mismatch.')
        recordResult(state, run, result, archive)
      } else if (fs.existsSync(resolutionPath(run))) {
        applyResolution(run, json(resolutionPath(run)))
      } else if (!run.supervisorPid || !alive(run.supervisorPid)) {
        // A surviving child is not evidence that the parent is still progressing.
        run.status = 'orphaned'; run.childAlive = !!run.childPid && alive(run.childPid)
      }
    }
    return state
  })
}

const [command, input] = argv
try {
  if (command === 'init') {
    const state = await update(existing => existing ?? { schemaVersion: 1, batchId: input ?? 'development', createdAt: now(), tasks: {}, runs: {}, lastSuccessfulOperation: null, workspace: workspace() })
    console.log(JSON.stringify(summary(state)))
  } else if (command === 'migrate') {
    await update(state => {
      if (!state) throw new Error('Checkpoint missing; run init first.')
      return state
    })
    const { cold, lastSavedAt } = readState()
    console.log(JSON.stringify({ checkpoint: relative(stateFile), bytes: fs.statSync(stateFile).size, lastSavedAt, cold }))
  } else if (command === 'expand') {
    const state = readState()
    const archive = checkpointArchive(stateFile, state.cold)
    const item = !input ? archive.expand(state)
      : state.tasks[input] ? archive.restore('task', state.tasks[input], input)
      : state.runs[input] ? archive.restore('run', state.runs[input], input)
      : state.goals?.[input]
    if (!item) throw new Error('Unknown task, run or goal: ' + input)
    if (input && item.criteria) archive.openGoals([item], true)
    console.log(JSON.stringify(item))
  } else if (command === 'task') {
    const patch = json(path.resolve(root, input))
    if (!patch.id || !states.has(patch.status)) throw new Error('Task patch needs id and pending/in_progress/verified/blocked status.')
    if (patch.status === 'verified') requireTaskEvidence(root, patch.evidence)
    let firstVerification = false
    const state = await updateWithWorkspace((state, archive) => {
      if (patch.status === 'verified' && Object.values(state.runs).some(r => r.taskId === patch.id && ['starting', 'running', 'orphaned'].includes(r.status))) throw new Error('Cannot verify with an unresolved process.')
      if (state.goals && !patch.supportOnly && !(patch.goalRefs ?? state.tasks[patch.id]?.goalRefs)?.length) throw new Error('New task updates must preserve linked goals, or explicitly declare supportOnly.')
      const item = task(state, patch.id, archive)
      checkTaskFocus(state, root, { ...item, ...patch })
      firstVerification = patch.status === 'verified' && item.status !== 'verified'
      Object.assign(item, patch, { updatedAt: now() })
      delete item.archiveRef
      if (state.goals) validateGoals(state, root, { evidence: false })
      if (patch.status === 'verified') state.lastSuccessfulOperation = { taskId: patch.id, status: 'verified', at: now(), evidence: patch.evidence }
      return state
    })
    // Persist the acceptance result and release the checkpoint lock before network I/O.
    const item = state.tasks[patch.id]
    const result = { task: item, lastSavedAt: state.lastSavedAt }
    if (firstVerification) {
      try { result.git = publishVerifiedTask(root, patch, item) }
      catch (error) {
        console.log(JSON.stringify({ ...result, git: { status: 'failed' } }))
        throw new Error('Task verified and saved. Git publication failed: ' + error.message)
      }
    }
    console.log(JSON.stringify(result))
  } else if (command === 'goals') {
    const state = await update((state, archive) => {
      const patch = json(path.resolve(root, input))
      archive.openGoals(state.goals)
      archive.openGoals(patch.goals)
      archive.preserveHistory(state.goals ?? {}, patch.goals)
      return mergeGoals(state, patch, root)
    })
    console.log(JSON.stringify(goalSummary(state)))
  } else if (command === 'goal-audit') {
    const state = readState()
    checkpointArchive(stateFile, state.cold).openGoals(state.goals)
    const checked = input === 'stage' ? auditLayer(state, root) : validateGoals(state, root, { auditHistory: true })
    console.log(JSON.stringify(checked))
    if (checked.layer && !checked.layer.passed) process.exitCode = 1
  } else if (command === 'closeout') {
    if (!['stage', 'product'].includes(input)) throw new Error('closeout needs stage or product')
    let checked
    const state = await updateWithWorkspace((state, archive) => {
      archive.openGoals(state.goals)
      if (Object.values(state.runs).some(r => ['starting', 'running', 'orphaned'].includes(r.status))) throw new Error('Cannot close a stage with an unresolved process.')
      if (!state.goals) throw new Error('Seed confirmed goals before closeout.')
      checked = input === 'stage' && goalSummary(state).currentLayer !== undefined
        ? auditLayer(state, root) : validateGoals(state, root, { auditHistory: true })
      if (checked.layer && !checked.layer.passed) {
        console.log(JSON.stringify(checked))
        throw new Error('Layer remains incomplete: ' + checked.layer.gaps.map(gap => gap.ref).join(', '))
      }
      if (input === 'product' && !checked.productComplete) throw new Error('Product goals remain incomplete: ' +
        [...checked.incompleteGoalIds, ...(checked.currentLayer ? ['layer ' + checked.currentLayer.number] : [])].join(', '))
      const layer = checked.layer ?? state.lastCloseout?.layer
      state.lastCloseout = { at: now(), mode: input, incompleteGoalIds: checked.incompleteGoalIds, ...(layer && { layer }) }
      return state
    })
    console.log(JSON.stringify({ closeout: state.lastCloseout, ...checked, ...goalSummary(state) }))
  } else if (command === 'run') await run(input)
  else if (command === '_supervise') await supervise(input)
  else if (command === 'resolve-run') console.log(JSON.stringify(summary(await resolveRun(input))))
  else if (command === 'reconcile') console.log(JSON.stringify(summary(await reconcile())))
  else if (command === 'status') console.log(JSON.stringify(summary(readState())))
  else if (command === 'restore-previous') {
    // Explicit repair only; do not hide damage or automatically retry work.
    let valid = false
    try {
      const state = readState()
      checkpointArchive(stateFile, state.cold).expand(state)
      valid = true
    } catch { /* repair only after validating the previous pair */ }
    if (valid) throw new Error('Primary checkpoint is valid; no restoration needed.')
    const backup = json(previousFile)
    const damaged = `${stateFile}.damaged-${Date.now()}`
    const archive = checkpointArchive(stateFile, backup.cold)
    try { archive.expand(structuredClone(backup)) }
    catch {
      checkpointArchive(stateFile, backup.cold, previousArchive).expand(structuredClone(backup))
      if (fs.existsSync(archive.file)) fs.copyFileSync(archive.file, damaged + '.archive.jsonl')
      atomicText(archive.file, fs.readFileSync(previousArchive, 'utf8'))
    }
    if (fs.existsSync(stateFile)) fs.renameSync(stateFile, damaged)
    await update(() => ({ ...backup, recovery: { at: now(), source: relative(previousFile), damaged: relative(damaged), instruction: 'Run reconcile and inspect Git/logs; no command has been replayed.' } }))
    console.log(JSON.stringify(summary(await reconcile())))
  } else {
    throw new Error('Usage: node scripts/execution-checkpoint.mjs [--root dir] init <batch> | migrate | expand [id] | task <patch.json> | run <spec.json> | resolve-run <resolution.json> | goals <patch.json> | goal-audit [stage] | closeout stage|product | status | reconcile | restore-previous')
  }
} catch (error) { console.error(error.stack ?? error); process.exitCode = 1 }

