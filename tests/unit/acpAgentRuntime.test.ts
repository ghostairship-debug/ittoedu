import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it, vi } from 'vitest';
import { AcpRepairRequired, prepareAcpAgent, rollbackAcpAgent } from '../../src/main/workbench/external/acp/AcpAgentRuntime';
import { readManagedPair } from '../../src/main/workbench/external/acp/AcpAgentDiscovery';
import { checkCommand } from '../../src/main/workbench/external/acp/AcpRuntimeInstall';

const windows = process.platform === 'win32';
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 });
});

async function fixture() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'acp launch '));
  roots.push(cwd);
  const bin = path.join(cwd, 'bin'), runtimeDirectory = path.join(cwd, 'managed');
  const env: NodeJS.ProcessEnv = { PATH: windows ? bin + ';' + path.dirname(process.env.ComSpec!) : bin,
    PATHEXT: '.EXE;.CMD', SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
    LOG: path.join(cwd, 'commands'), LATEST: '2.5.0', OPENAI_API_KEY: 'isolated-test-only' };
  await mkdir(bin);
  const wrapper = windows ? '@echo off\r\n' : '#!/bin/sh\n';
  const launcher = async (name: string, body: string) => {
    const file = path.join(bin, name + (windows ? '.cmd' : ''));
    await writeFile(file, wrapper + body + '\n', { mode: 0o755 });
    return file;
  };
  const server = path.join(cwd, 'server.cjs'), events = path.join(cwd, 'events');
  await writeFile(server, `
    const fs = require('node:fs'), readline = require('node:readline');
    const [version, protocol, flag] = process.argv.slice(2);
    if (flag === '--version') { console.log(version); process.exit(0) }
    if (process.env.OPENAI_API_KEY || process.env.HOME !== process.cwd()) process.exit(2);
    readline.createInterface({input:process.stdin}).on('line', line => {
      const {id,method} = JSON.parse(line);
      fs.appendFileSync(${JSON.stringify(events)}, method + ':' + version + '\\n');
      const result = {protocolVersion:Number(protocol), capabilities:{session:{}}};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });
  `);
  const script = path.join(cwd, 'npm.cjs');
  const invoke = (file: string) => `"${process.execPath}" "${file}"`;
  const args = windows ? '%*' : '"$@"';
  await writeFile(script, `
    const fs = require('node:fs'), path = require('node:path');
    const args = process.argv.slice(2), env = process.env;
    fs.appendFileSync(env.LOG, args[0] + ' ' + (args[0] === 'view' ? args[1] : args.at(-1)) + '\\n');
    if (env.HOLD === args[0]) {
      const start = Date.now();
      while (!fs.existsSync(env.LOG+'.release') && Date.now() - start < 6000) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
    }
    if (args[0] === '--version') {
      process.stdout.write(env.LATEST.padEnd(Number(env.VERSION_BYTES), ' '));
      return;
    }
    if (args[0] === 'view') {
      if (env.FAIL_VIEW === args[1]) process.exit(3);
      console.log(JSON.stringify(env.LATEST)); process.exit(0);
    }
    if (env.FAIL_INSTALL && args.includes('--json')) {
      console.log(JSON.stringify({error:{code:'ENOTFOUND',summary:'offline npm fixture'}})); process.exit(1);
    }
    const root = args[args.indexOf('--prefix') + 1];
    if (args[0] !== 'install' || !args.includes('--global=false') || root !== process.cwd()) process.exit(2);
    const adapter = args.at(-1).startsWith('@agentclientprotocol/');
    const command = adapter ? args.at(-1).split('/')[1].split('@')[0] : args.at(-1) === 'opencode-ai' ? 'opencode' : 'codex';
    const dir = path.join(root, 'node_modules', '.bin');
    fs.mkdirSync(dir, {recursive: true});
    const version = adapter || command === 'opencode' ? env.LATEST : '0.170.0';
    fs.writeFileSync(path.join(dir, command + ${JSON.stringify(windows ? '.cmd' : '')}),
      ${JSON.stringify(wrapper + invoke(server))} + ' ' + version + ' ' + (env.PROTOCOL || '2') + ' ' + ${JSON.stringify(args)} + '\\n', {mode: 0o755});
  `);
  const npm = await launcher('npm', invoke(script) + ' ' + args);
  const root = path.join(runtimeDirectory, 'codex');
  return { cwd, runtimeDirectory, root, env, launcher, npm, repair: true, calls: () => readFile(env.LOG!, 'utf8'), events: () => readFile(events, 'utf8'),
    release: () => writeFile(env.LOG! + '.release', ''), adapter: invoke(server) + ' 2.5.0 2 ' + args,
    expireAdapter: () => utimes(path.join(root, 'adapter.checked'), 0, 0) };
}

describe('ACP new connection runtime', () => {
  it('keeps the output limit reason and code when a version command writes more than one MiB', async () => {
    const f = await fixture();
    f.env.VERSION_BYTES = String(1024 * 1024 + 1);
    await assert.rejects(checkCommand(f.npm, f.env), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', message: /输出过长/ });
  });

  it('keeps the timeout reason and code when a running version command stalls', async () => {
    const f = await fixture();
    f.env.HOLD = '--version';
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      const version = checkCommand(f.npm, f.env);
      // Trigger only the version deadline once the actual child is running.
      const expire = timers.mock.calls.find(([, delay]) => delay === 10_000)?.[0];
      assert.ok(typeof expire === 'function');
      await vi.waitFor(async () => assert.match(await f.calls(), /--version/));
      expire();
      await assert.rejects(version, { code: 'ETIMEDOUT', message: /超时/ });
    } finally { timers.mockRestore(); await f.release(); }
  });

  it('serves the working pair during a deduplicated background update and switches only new connections after initialize', async () => {
    const f = await fixture();
    const local = await f.launcher('codex', 'echo codex-cli 0.170.0');
    const prepare = async () => (await prepareAcpAgent('codex', f)).launch;
    const [first, concurrent] = await Promise.all([prepare(), prepare()]);
    assert.equal(first.command, concurrent.command);
    assert.equal(first.nativeCommand, local);
    assert.equal(first.nativeVersion, 'codex-cli 0.170.0');
    assert.equal(first.adapterVersion, '2.5.0');
    assert.equal(await f.calls(), 'install @agentclientprotocol/codex-acp\n');
    f.env.LATEST = '2.6.0'; f.env.HOLD = 'view';
    await f.expireAdapter();
    const [during, second] = await Promise.all([prepare(), prepare()]);
    assert.equal(during.command, first.command);
    assert.equal(second.command, first.command);
    await vi.waitFor(async () => assert.match(await f.calls(), /view /));
    await f.release();
    // As with the native update below, wait for publication after the child process initializes.
    await vi.waitFor(async () => assert.ok((await readManagedPair(f.root)).previous), { timeout: 5000 });
    const next = await prepare();
    assert.notEqual(next.command, first.command);
    assert.equal(next.adapterVersion, '2.6.0');
    assert.match(await readFile(first.command, 'utf8'), /2\.5\.0/);
    assert.equal(await f.events(), 'initialize:2.5.0\ninitialize:2.6.0\n');
    assert.equal((await f.calls()).match(/view /g)?.length, 1);
    assert.equal((await f.calls()).includes('@openai/codex'), false);
    assert.equal(await rollbackAcpAgent(first, f), undefined);
    assert.equal((await rollbackAcpAgent(next, f))?.command, first.command);
    assert.equal((await prepare()).command, first.command);
  });

  it('uses installed Antigravity only, even when repair is enabled or ACP is incompatible', async () => {
    const f = await fixture();
    const manual = (error: unknown) => error instanceof AcpRepairRequired && error.action === 'manual' && error.message.includes('agy');
    await assert.rejects(prepareAcpAgent('antigravity', f), manual);
    const agy = await f.launcher('agy', 'echo 1.6.3');
    const { launch } = await prepareAcpAgent('antigravity', f);
    assert.deepEqual(launch, { id: 'antigravity', command: agy, nativeCommand: agy,
      nativeVersion: '1.6.3', adapterVersion: '1.6.3', args: ['acp'] });
    await assert.rejects(prepareAcpAgent('antigravity', { ...f, incompatible: launch }), manual);
    assert.equal(await rollbackAcpAgent(launch, f), undefined);
    await assert.rejects(f.calls(), { code: 'ENOENT' });
    await assert.rejects(readdir(f.runtimeDirectory), { code: 'ENOENT' });
  });

  it('updates OpenCode as one native acp executable and can restore it without an adapter', async () => {
    const f = await fixture();
    const prepare = async () => (await prepareAcpAgent('opencode', f)).launch;
    const first = await prepare();
    assert.deepEqual(first.args, ['acp']);
    assert.equal(first.command, first.nativeCommand);
    const root = path.join(f.runtimeDirectory, 'opencode');
    await utimes(path.join(root, 'native.checked'), 0, 0);
    f.env.LATEST = '2.6.0';
    assert.equal((await prepare()).command, first.command);
    await vi.waitFor(async () => assert.ok((await readManagedPair(root)).previous), { timeout: 5000 });
    const next = await prepare();
    assert.notEqual(next.command, first.command);
    assert.equal(next.nativeVersion, '2.6.0');
    assert.equal((await rollbackAcpAgent(next, f))?.command, first.command);
    assert.equal(await f.calls(), 'install opencode-ai\nview opencode-ai\ninstall opencode-ai\n');
  });

  it('discards an incompatible adapter even if its version query succeeds', async () => {
    const f = await fixture();
    await f.launcher('codex', 'echo codex-cli 0.170.0');
    const prepare = async () => (await prepareAcpAgent('codex', f)).launch;
    const first = await prepare();
    f.env.LATEST = '2.7.0'; f.env.PROTOCOL = '82';
    await f.expireAdapter();
    assert.equal((await prepare()).command, first.command);
    await vi.waitFor(async () => {
      assert.match(await f.events(), /initialize:2.7.0/);
      assert.equal((await readdir(f.root)).filter(name => name.startsWith('adapter-')).length, 1);
    }, { timeout: 5000 });
    assert.equal((await prepare()).command, first.command);
  });

  it('continues checking the adapter against the current managed CLI when the native registry lookup fails', async () => {
    const f = await fixture();
    const prepare = async () => (await prepareAcpAgent('codex', f)).launch;
    const first = await prepare();
    f.env.FAIL_VIEW = '@openai/codex'; f.env.LATEST = '2.6.0';
    await utimes(path.join(f.root, 'native.checked'), 0, 0);
    await f.expireAdapter();
    assert.equal((await prepare()).command, first.command);
    await vi.waitFor(async () => assert.ok((await readManagedPair(f.root)).previous), { timeout: 3000 });
    const next = await prepare();
    assert.equal(next.nativeCommand, first.nativeCommand);
    assert.equal(next.adapterVersion, '2.6.0');
    assert.match(await f.calls(), /view @openai\/codex\nview @agentclientprotocol\/codex-acp/);
  });

  it('isolates a damaged pair manifest from other agents and can repair it without removing earlier directories', async () => {
    const f = await fixture();
    const old = path.join(f.root, 'adapter-old');
    await mkdir(old, { recursive: true });
    await writeFile(path.join(f.root, 'pair.json'), '{"current":');
    await f.launcher('opencode', 'echo 1.19.5');
    await f.launcher('codex', 'echo codex-cli 0.170.0');
    const other = await prepareAcpAgent('opencode', f);
    assert.deepEqual(other.launch.args, ['acp']);
    assert.equal(other.agents.length, 4);
    const progress: string[] = [];
    const result = await prepareAcpAgent('codex', { ...f, onProgress: (_, action) => progress.push(action) });
    assert.equal(progress[0], 'update');
    assert.equal(result.launch.adapterVersion, '2.5.0');
    assert.equal((await readManagedPair(f.root)).damaged, undefined);
    assert.deepEqual(await readdir(old), []);
  });

  it('never uses a bundled CLI, repairs a missing managed entry, then picks a newly available system CLI without touching it', async () => {
    const f = await fixture();
    const legacy = path.join(f.runtimeDirectory, 'codex', 'node_modules', '.bin');
    await mkdir(legacy, { recursive: true });
    const file = path.join(legacy, windows ? 'codex.cmd' : 'codex');
    await writeFile(file, windows ? '@echo codex-cli 0.165.0' : '#!/bin/sh\necho codex-cli 0.165.0', { mode: 0o755 });
    const adapter = await f.launcher('codex-acp', f.adapter);
    const prepare = async () => (await prepareAcpAgent('codex', f)).launch;
    const first = await prepare();
    assert.equal(first.command, adapter);
    assert.equal(first.nativeVersion, '0.170.0');
    assert.notEqual(first.nativeCommand, file);
    await rm(first.nativeCommand!);
    assert.notEqual((await prepare()).nativeCommand, first.nativeCommand);
    const local = await f.launcher('codex', 'echo codex-cli 0.171.0');
    assert.equal((await prepare()).nativeCommand, local);
    f.env.CODEX_PATH = path.join(f.cwd, 'missing');
    await assert.rejects(prepare, /CODEX_PATH/);
    assert.equal(await f.calls(), 'install @openai/codex\ninstall @openai/codex\n');
  });

  it('keeps MCP and settings available to an older external Claude, then accepts the current adapter once the CLI supports stdin', async () => {
    const f = await fixture();
    f.env.CLAUDE_CODE_EXECUTABLE = await f.launcher('custom-claude', 'echo 2.1.322');
    const systemAdapter = await f.launcher('claude-agent-acp', 'echo 0.118.1');
    f.env.LATEST = '0.113.0';
    const compatible = await prepareAcpAgent('claude', f);
    assert.equal(compatible.launch.adapterVersion, '0.113.0');
    assert.equal(compatible.launch.nativeCommand, f.env.CLAUDE_CODE_EXECUTABLE);
    await f.launcher('custom-claude', 'echo 2.1.327');
    assert.equal((await prepareAcpAgent('claude', f)).launch.command, systemAdapter);
    assert.equal(await f.calls(), 'install @agentclientprotocol/claude-agent-acp@0.113\n');
  });

  it('reports actual blocking stages and stops the installation on cancellation without publishing a candidate', async () => {
    const f = await fixture();
    await f.launcher('codex', 'echo codex-cli 0.170.0');
    await assert.rejects(prepareAcpAgent('codex', { ...f, repair: false }), error => error instanceof AcpRepairRequired && error.action === 'install');
    f.env.HOLD = 'install';
    const controller = new AbortController(), progress: string[] = [];
    const setup = prepareAcpAgent('codex', { ...f, signal: controller.signal, onProgress: detail => progress.push(detail) });
    await vi.waitFor(async () => assert.match(await f.calls(), /install /));
    const kill = windows ? undefined : vi.spyOn(process, 'kill');
    try {
      controller.abort();
      await assert.rejects(setup, { name: 'AbortError' });
      if (kill) assert.ok(kill.mock.calls.some(([pid, signal]) => pid < -1 && signal === 'SIGKILL'));
    } finally { kill?.mockRestore(); }
    assert.match(progress.join(' '), /下载并安装/);
    assert.equal((await readManagedPair(f.root)).current.adapter, undefined);
    assert.deepEqual((await readdir(f.root)).filter(name => name.startsWith('adapter-')), []);
    delete f.env.HOLD;
    f.env.FAIL_INSTALL = '1';
    await assert.rejects(prepareAcpAgent('codex', f), { code: 'ENOTFOUND',
      message: '未能安装 @agentclientprotocol/codex-acp（ENOTFOUND），offline npm fixture' });
  });
});
