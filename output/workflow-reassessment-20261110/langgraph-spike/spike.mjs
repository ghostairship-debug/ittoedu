import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { Annotation, StateGraph, START, END, Send, MemorySaver, interrupt, Command } from '@langchain/langgraph';

const directory = path.dirname(fileURLToPath(import.meta.url));
const started = performance.now();
const timeline = [];
const mark = (event, detail = {}) => timeline.push({ sequence: timeline.length, event, ...detail, ms: +(performance.now() - started).toFixed(3) });
function gate() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}
async function deadline(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out: ' + label)), 10_000); })]);
  } finally { clearTimeout(timer); }
}
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

class InjectedHostAdapter {
  constructor() {
    this.calls = [];
    this.bothStarted = gate();
    this.slowRelease = gate();
    this.active = 0;
    this.maximumActive = 0;
  }
  async worker(input) {
    assert.deepEqual(Object.keys(input).sort(), ['id', 'number', 'skills', 'task']);
    assert.deepEqual(input.skills, [input.id === 'fast' ? 'numbers/fast' : 'numbers/slow']);
    assert.equal(Object.hasOwn(input, 'parentSecret'), false);
    assert.equal(input.task, input.id === 'fast' ? 'double seven' : 'double thirteen');
    this.calls.push({ kind: 'isolated-worker-fixture', input: structuredClone(input) });
    this.active++;
    this.maximumActive = Math.max(this.maximumActive, this.active);
    mark(input.id + '.work.start', { keys: Object.keys(input), skills: input.skills });
    if (this.active === 2) this.bothStarted.release();
    await this.bothStarted.promise;
    if (input.id === 'slow') await this.slowRelease.promise;
    const result = { id: input.id, value: input.number * 2 };
    this.active--;
    mark(input.id + '.work.finish');
    return result;
  }
  async check(result) {
    mark(result.id + '.check.start');
    assert.equal(result.value, result.id === 'fast' ? 14 : 26);
    if (result.id === 'fast') this.slowRelease.release();
    return { ...result, checked: true };
  }
  async mechanical(values) {
    this.calls.push({ kind: 'actual-process', executable: process.execPath, script: 'mechanical-worker.mjs', values });
    return await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(directory, 'mechanical-worker.mjs')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      let stdout = '', stderr = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', code => {
        if (code !== 0) return reject(new Error('Child exit ' + code + ': ' + stderr));
        try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
      });
      child.stdin.end(JSON.stringify({ values }));
    });
  }
}

async function independentSubgraphs() {
  const host = new InjectedHostAdapter();
  const Branch = Annotation.Root({
    id: Annotation(), number: Annotation(), skills: Annotation(), task: Annotation(),
    result: Annotation(),
    results: Annotation({ reducer: (left, right) => left.concat(right), default: () => [] }),
  });
  const branch = new StateGraph(Branch)
    .addNode('work', async state => ({ result: await host.worker({ id: state.id, number: state.number, skills: state.skills, task: state.task }) }))
    .addNode('check', async state => ({ results: [await host.check(state.result)] }))
    .addEdge(START, 'work').addEdge('work', 'check').addEdge('check', END).compile();
  const Overall = Annotation.Root({
    workers: Annotation(), parentSecret: Annotation(),
    results: Annotation({ reducer: (left, right) => left.concat(right), default: () => [] }),
    mechanical: Annotation(), accepted: Annotation(),
  });
  const graph = new StateGraph(Overall)
    .addNode('dispatch', async () => ({}))
    .addNode('branch', branch)
    .addNode('runMechanical', async state => ({ mechanical: await host.mechanical(state.results.map(value => value.value)) }))
    .addNode('acceptResult', async () => ({ accepted: true }))
    .addNode('rejectResult', async () => ({ accepted: false }))
    .addEdge(START, 'dispatch')
    .addConditionalEdges('dispatch', state => state.workers.map(worker => new Send('branch', worker)), ['branch'])
    .addEdge('branch', 'runMechanical')
    .addConditionalEdges('runMechanical', state => state.mechanical.sum === 40 ? 'acceptResult' : 'rejectResult')
    .addEdge('acceptResult', END).addEdge('rejectResult', END)
    .compile({ checkpointer: new MemorySaver() });
  const result = await deadline(graph.invoke({
    parentSecret: 'not-a-worker-input',
    workers: [
      { id: 'fast', number: 7, skills: ['numbers/fast'], task: 'double seven' },
      { id: 'slow', number: 13, skills: ['numbers/slow'], task: 'double thirteen' },
    ],
  }, { configurable: { thread_id: 'isolated-branches' }, durability: 'sync' }), 'isolated branches');
  const index = event => timeline.find(value => value.event === event).sequence;
  assert.equal(host.maximumActive, 2);
  assert.ok(index('fast.check.start') < index('slow.work.finish'));
  assert.equal(result.results.length, 2);
  assert.equal(result.accepted, true);
  assert.equal(host.calls.filter(call => call.kind === 'actual-process').length, 1);
  return { passed: true, maximumConcurrentWorkers: host.maximumActive,
    fastCheckBeforeSlowWorkFinished: true, workerInputs: host.calls.filter(call => call.kind === 'isolated-worker-fixture'),
    processResult: result.mechanical, graphResultAccepted: result.accepted,
    qualification: 'Workers are deterministic async fixtures, not real agents. Only the mechanical child is an actual OS process. Skill lists are explicit per-worker input, not a production skill resolver.' };
}

async function flatSuperstepBarrier() {
  const State = Annotation.Root({ fast: Annotation(), slow: Annotation(), checked: Annotation() });
  const fastReturned = gate(), slowRelease = gate();
  let checked = false, slowFinished = false;
  const events = [];
  const graph = new StateGraph(State)
    .addNode('fastNode', async () => { events.push('fast-returned'); fastReturned.release(); return { fast: true }; })
    .addNode('slowNode', async () => { events.push('slow-started'); await slowRelease.promise; slowFinished = true; events.push('slow-returned'); return { slow: true }; })
    .addNode('fastCheck', async () => { checked = true; events.push('fast-check'); return { checked: true }; })
    .addEdge(START, 'fastNode').addEdge(START, 'slowNode').addEdge('fastNode', 'fastCheck')
    .addEdge('slowNode', END).addEdge('fastCheck', END).compile();
  const running = graph.invoke({});
  await deadline(fastReturned.promise, 'flat fast worker');
  await nextTurn();
  const observed = { checkStartedBeforeSlowFinished: checked, slowFinished };
  slowRelease.release();
  await deadline(running, 'flat graph');
  assert.equal(observed.checkStartedBeforeSlowFinished, false);
  assert.equal(observed.slowFinished, false);
  return { passed: true, ...observed, events,
    interpretation: 'A flat graph has a superstep barrier. Independent compiled subgraphs above permit each branch to advance internally before the slow sibling finishes.' };
}

async function memoryInterruptResume() {
  const saver = new MemorySaver();
  const calls = { prepare: 0, decisionEntries: 0, apply: 0 };
  const State = Annotation.Root({ prepared: Annotation(), approved: Annotation(), applied: Annotation() });
  const build = () => new StateGraph(State)
    .addNode('prepare', async () => { calls.prepare++; return { prepared: 'existing-host-receipt:prepare-1' }; })
    .addNode('decision', async () => {
      calls.decisionEntries++;
      const answer = interrupt({ request: 'approve fixture effect', artifactVersion: 1 });
      return { approved: answer.approved };
    })
    .addNode('apply', async () => { calls.apply++; return { applied: 'existing-host-receipt:apply-1' }; })
    .addEdge(START, 'prepare').addEdge('prepare', 'decision')
    .addConditionalEdges('decision', state => state.approved ? 'apply' : END)
    .addEdge('apply', END).compile({ checkpointer: saver });
  const config = { configurable: { thread_id: 'interrupt-resume' }, durability: 'sync' };
  const firstGraph = build();
  await firstGraph.invoke({}, config);
  const snapshot = await firstGraph.getState(config);
  assert.deepEqual(snapshot.next, ['decision']);
  assert.equal(calls.apply, 0);
  const secondGraph = build();
  const result = await secondGraph.invoke(new Command({ resume: { approved: true } }), config);
  assert.equal(result.applied, 'existing-host-receipt:apply-1');
  assert.deepEqual(calls, { prepare: 1, decisionEntries: 2, apply: 1 });
  return { passed: true, calls, interruptedNext: snapshot.next,
    graphInstanceRecreated: true, processRestarted: false, persistedToDisk: false,
    qualification: 'MemorySaver demonstrates node checkpoint/resume semantics only. The interrupted node restarts from its beginning; completed predecessor does not rerun. This is not crash durability or a RunStore adapter.' };
}

async function checkpointBarrier(blockedStep) {
  const blocked = gate(), release = gate();
  let blockedOnce = false, firstNodeEntered = false, effectEntered = false;
  class SlowSaver extends MemorySaver {
    async put(config, checkpoint, metadata, versions) {
      if (!blockedOnce && metadata.step === blockedStep) {
        blockedOnce = true; blocked.release(); await release.promise;
      }
      return super.put(config, checkpoint, metadata, versions);
    }
  }
  const State = Annotation.Root({ key: Annotation(), done: Annotation() });
  const graph = new StateGraph(State)
    .addNode('reserve', async () => { firstNodeEntered = true; return { key: 'stable-effect-identity' }; })
    .addNode('effect', async state => { assert.equal(state.key, 'stable-effect-identity'); effectEntered = true; return { done: true }; })
    .addEdge(START, 'reserve').addEdge('reserve', 'effect').addEdge('effect', END)
    .compile({ checkpointer: new SlowSaver() });
  const running = graph.invoke({}, { configurable: { thread_id: 'barrier-' + blockedStep }, durability: 'sync' });
  await deadline(blocked.promise, 'checkpoint step ' + blockedStep);
  await nextTurn();
  const beforeCommit = { firstNodeEntered, effectEntered };
  release.release();
  await deadline(running, 'checkpoint barrier graph');
  assert.equal(beforeCommit.effectEntered, false);
  if (blockedStep === 0) assert.equal(beforeCommit.firstNodeEntered, false);
  return { passed: true, blockedCheckpointStep: blockedStep, observedBeforeCommit: beforeCommit,
    qualification: 'Slow in-memory saver gate verifies awaited Promise ordering in pinned 1.7.2, not fsync or power-loss behavior.' };
}

const result = { createdAt: new Date().toISOString(), library: {},
  noExternalModelCalls: true, langGraphAgentLoopUsed: false, productSourceChanged: false,
  cases: {}, timeline };
try {
  const pkg = JSON.parse(await readFile(path.join(directory, 'node_modules/@langchain/langgraph/package.json'), 'utf8'));
  result.library = { name: pkg.name, version: pkg.version, license: pkg.license,
    core: JSON.parse(await readFile(path.join(directory, 'node_modules/@langchain/core/package.json'), 'utf8')).version };
  result.cases.independentSubgraphs = await independentSubgraphs();
  result.cases.flatSuperstepBarrier = await flatSuperstepBarrier();
  result.cases.interruptResume = await memoryInterruptResume();
  result.cases.firstUserNodeAdmissionBarrier = await checkpointBarrier(0);
  result.cases.completedSuperstepBarrier = await checkpointBarrier(1);
  result.status = 'passed';
} catch (error) {
  result.status = 'failed';
  result.error = { message: String(error), stack: error?.stack };
  process.exitCode = 1;
} finally {
  result.wallMs = +(performance.now() - started).toFixed(3);
  await writeFile(path.join(directory, 'results.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ status: result.status, library: result.library,
    cases: Object.fromEntries(Object.entries(result.cases).map(([key, value]) => [key, value.passed])), wallMs: result.wallMs, error: result.error?.message }));
}
