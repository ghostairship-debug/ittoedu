const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createRecoveryFault } = require('./g20M12RealRecoveryFault.cjs')
const { MAX_GENERATION_ATTEMPTS } = require('tsx/cjs/api').require('../../../src/main/workbench/execution/modelGenerationRetry.ts', __filename)

for (const [route, url, model] of [
  ['teamorouter', 'https://api.teamorouter.com/v1/chat/completions', 'deepseek-flash'],
  ['official', 'https://api.deepseek.com/v1/chat/completions', 'deepseek-flash'],
  ['oauth', 'https://chatgpt.com/backend-api/codex/responses', 'gpt-6-luna'],
]) test(`${route}: fault and pre-continue block make zero native calls, explicit continuation permits tool turns`, async () => {
  const nativeCalls = []
  const fakeFetch = async (...args) => { nativeCalls.push(args); return { ok: true } }
  const request = { method: 'POST', body: JSON.stringify({ model }) }
  const disconnectRun = async () => {
    const fault = createRecoveryFault(route, fakeFetch, MAX_GENERATION_ATTEMPTS)
    for (let attempt = 1; attempt <= MAX_GENERATION_ATTEMPTS; attempt++) {
      assert.throws(() => fault.allowPaidContinuation(), /preflight is incomplete/)
      await assert.rejects(fault.fetch(url, request), error => error.cause?.code === 'ECONNRESET')
      assert.equal(fault.state().faulted, attempt)
      assert.equal(fault.state().armed, attempt < MAX_GENERATION_ATTEMPTS)
      assert.equal(nativeCalls.length, 0)
    }
    return fault
  }
  const gate = await disconnectRun()
  await assert.rejects(gate.fetch(url, request), /blocked model POST outside explicit continuation/)
  assert.equal(gate.state().blockedBeforeContinue, 1)
  assert.equal(nativeCalls.length, 0)
  assert.throws(() => gate.allowPaidContinuation(), /preflight is incomplete/)
  const clean = await disconnectRun()
  clean.allowPaidContinuation()
  assert.equal((await clean.fetch(url, request)).ok, true)
  assert.equal((await clean.fetch(url, request)).ok, true)
  clean.closePaidContinuation()
  await assert.rejects(clean.fetch(url, request), /blocked model POST outside explicit continuation/)
  assert.equal(nativeCalls.length, 2)
  assert.deepEqual(clean.state(), { route, armed: false, allowPaid: false,
    faulted: MAX_GENERATION_ATTEMPTS, forwarded: 2, blockedBeforeContinue: 0, blockedAfterContinue: 1, unrelated: 0 })
})
