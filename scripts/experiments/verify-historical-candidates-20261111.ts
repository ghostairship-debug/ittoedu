import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { recoverCreationCandidate } from '../../src/main/workbench/execution/creationWorkflow'
import { delegationArtifactSource, resolveJobArtifactSource } from '../../src/core/tools/HostArtifactTools'

const hash = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex')
async function main() {
  const originalRoot = path.resolve('output/limited-creation-20261110-v2/24pages-YGQsyF/creation-X5e7nm')
  const recordsPath = path.join(originalRoot, 'limited-original-records.json'), recordsBytes = await fs.readFile(recordsPath)
  assert.equal(hash(recordsBytes), '6d3933cf967a466f9bc9b4e7696d8477a04e8bc2826db2eea7e8647164fe862a')
  const records = JSON.parse(recordsBytes.toString())
  const directory = path.join(originalRoot, 'profile/workbench-v2/delegation/jobs')
  const jobs = new DelegationJobService({ directory, copyRootBase: path.join(originalRoot, 'profile/workbench-v2/delegation/copies') })
  const calls = records.runs.flatMap((run: any) => run.tools).filter((tool: any) => tool.call.name === 'workflow.candidate' && tool.result?.data?.candidate)
  assert.equal(calls.length, 5)
  const results = []
  for (const call of calls) {
    const original = call.result.data.candidate, owner = resolveJobArtifactSource(original.files[0].source)!
    const stateFile = path.join(directory, hash(owner.job), 'state.json'), stateBefore = await fs.readFile(stateFile)
    const stored = JSON.parse(stateBefore.toString()); assert.equal(stored.status, 'ready')
    const status = await jobs.status(records.rootRunId, owner.job)
    const manifest = await jobs.readArtifact(records.rootRunId, owner.job, '__creation_candidate.json')
    const recovered = recoverCreationCandidate(manifest.bytes, status.artifacts.map(file => ({ ...file, source: delegationArtifactSource(owner.job, file.name) }))) as any
    assert.deepEqual(recovered.data.candidate, original)
    let bytes = 0
    for (const file of original.files) {
      const read = await jobs.readArtifact(records.rootRunId, owner.job, file.name)
      assert.equal(hash(read.bytes), file.digest); assert.equal(read.bytes.byteLength, file.byteLength); bytes += read.bytes.byteLength
    }
    await assert.rejects(jobs.readArtifact('unrelated-run', owner.job, original.files[0].name), (error: any) => error.code === 'job-not-authorized')
    assert.equal(hash(await fs.readFile(stateFile)), hash(stateBefore))
    results.push({ candidateId: original.id, jobId: owner.job, logicalFiles: original.files.length, verifiedBytes: bytes,
      coldRecoveryEqual: true, forbiddenReadRejected: true, originalStateUnchanged: true, stateSha256: hash(stateBefore) })
    process.stdout.write(JSON.stringify(results.at(-1)) + '\n')
  }
  assert.equal(hash(await fs.readFile(recordsPath)), hash(recordsBytes))
  const result = { modelRequests: 0, originalInputsUnchanged: true, originalJobsReexecuted: 0,
    boundary: 'Read-only current DelegationJobService and manifest recovery of all five original 24-page candidate Jobs; no source recapture, migration or model requests.', results }
  await fs.writeFile('output/creation-remediation-20261111/performance/historical-candidates.json', JSON.stringify(result, null, 2))
}
void main().catch(error => { process.stderr.write(String(error.stack ?? error) + '\n'); process.exitCode = 1 })
