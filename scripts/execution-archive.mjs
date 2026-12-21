import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

// One append-only table beside the checkpoint. Logical row numbers survive Git
// newline conversion. The previous hot snapshot names an immutable prefix.
const filename = 'EXECUTION_CHECKPOINT.archive.jsonl'
const hash = text => createHash('sha256').update(text).digest('hex')
const criteria = goals => Object.values(goals ?? {}).flatMap(goal => goal.criteria ?? [])
const terminal = new Set(['passed', 'failed', 'timed_out'])

export function checkpointArchive(stateFile, index, sourceFile) {
  const file = path.join(path.dirname(stateFile), filename)
  let rows, ids
  function load() {
    if (rows) return
    if (!index) { rows = []; return }
    if (index.file !== filename || !Number.isSafeInteger(index.rows) || index.rows < 1) throw new Error('Invalid checkpoint archive index')
    const lines = fs.readFileSync(sourceFile ?? file, 'utf8').trimEnd().split(/\r?\n/).slice(0, index.rows)
    if (lines.length !== index.rows || hash(lines.join('\n') + '\n') !== index.sha256) throw new Error('Checkpoint archive missing or changed')
    rows = lines
  }
  function get(kind, ref) {
    load()
    if (!Number.isSafeInteger(ref) || !rows[ref]) throw new Error('Missing archived ' + kind + ' at row ' + ref)
    const [type, value] = JSON.parse(rows[ref])
    if (type !== kind) throw new Error('Wrong archived record at row ' + ref)
    return value
  }
  function put(kind, value) {
    load()
    ids ??= new Map(rows.map((row, i) => [row, i]))
    const row = JSON.stringify([kind, value])
    if (!ids.has(row)) { ids.set(row, rows.length); rows.push(row) }
    return ids.get(row)
  }
  function restore(kind, item, id) {
    if (item?.archiveRef === undefined) return item
    const value = get(kind, item.archiveRef)
    if ((kind === 'task' ? value.id : value.jobId) !== id) throw new Error('Archived ' + kind + ' identity mismatch: ' + id)
    return value
  }
  function packSubjects(subjects) {
    if (!Array.isArray(subjects)) return subjects
    const refs = subjects.map(subject => {
      const { path, sha256, ...extra } = subject
      return put('subject', { path, sha256, ...extra })
    })
    return { archiveRef: put('subjects', refs) }
  }
  function expandSubjects(subjects) {
    if (subjects?.archiveRef === undefined) return subjects
    return get('subjects', subjects.archiveRef).map(ref => get('subject', ref))
  }
  function packProof(proof) {
    return { ...proof, subjects: packSubjects(proof.subjects) }
  }
  function expandProof(proof) {
    return { ...proof, subjects: expandSubjects(proof.subjects) }
  }
  function remember(proof) {
    return put('evidence', packProof(proof))
  }

  // A patch can come from the hot file or from an expanded legacy view.
  // Only the current proofs are needed during audit and registration.
  function openGoals(goals, history = false) {
    for (const c of criteria(goals)) {
      if (c.evidence) c.evidence = c.evidence.map(expandProof)
      if (history && c.historyRefs) {
        c.historicalEvidence = c.historyRefs.map(ref => expandProof(get('evidence', ref)))
        delete c.historyRefs
      }
    }
  }
  function preserveHistory(previous, goals) {
    for (const goal of goals) {
      for (const c of goal.criteria ?? []) {
        const prior = previous[goal.id]?.criteria.find(item => item.id === c.id)
        const history = new Set(prior?.historyRefs ?? prior?.historicalEvidence?.map(remember))
        for (const proof of c.historicalEvidence ?? []) history.add(remember(proof))
        const current = new Set((c.evidence ?? []).map(proof => JSON.stringify(packProof(proof))))
        for (const proof of prior?.evidence ?? []) {
          if (!current.has(JSON.stringify(packProof(proof)))) history.add(remember(proof))
        }
        delete c.historicalEvidence
        delete c.historyRefs
        if (history.size || prior?.historyRefs) c.historyRefs = [...history]
      }
    }
  }

  function compact(state, write) {
    const hot = { ...state, schemaVersion: 2, tasks: { ...state.tasks }, runs: { ...state.runs } }
    for (const [id, task] of Object.entries(state.tasks)) {
      if (task.status !== 'verified' || task.archiveRef !== undefined) continue
      hot.tasks[id] = { id, status: task.status, goalRefs: task.goalRefs, criterionRef: task.criterionRef, archiveRef: put('task', task) }
    }
    for (const [id, run] of Object.entries(state.runs)) {
      if (!terminal.has(run.status) || run.archiveRef !== undefined) continue
      hot.runs[id] = { taskId: run.taskId, status: run.status, archiveRef: put('run', run) }
    }
    for (const c of criteria(hot.goals)) {
      if (c.evidence) c.evidence = c.evidence.map(packProof)
      if (c.historicalEvidence) {
        c.historyRefs = c.historicalEvidence.map(remember)
        delete c.historicalEvidence
      }
    }
    if (rows && rows.length > (index?.rows ?? 0)) {
      const content = rows.join('\n') + '\n'
      hot.cold = { file: filename, rows: rows.length, sha256: hash(content) }
      write(file, content)
    }
    return hot
  }
  function expand(state) {
    load()
    for (const [id, task] of Object.entries(state.tasks)) state.tasks[id] = restore('task', task, id)
    for (const [id, run] of Object.entries(state.runs)) state.runs[id] = restore('run', run, id)
    openGoals(state.goals, true)
    delete state.cold
    state.schemaVersion = 1
    return state
  }
  return { file, compact, expand, restore, openGoals, preserveHistory }
}
