import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'vitest';
import { prepareAcpAgent } from '../../src/main/workbench/external/acp/AcpAgentRuntime';

const windows = process.platform === 'win32';
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'acp launch '));
  roots.push(cwd);
  const bin = path.join(cwd, 'bin'), runtimeDirectory = path.join(cwd, 'managed');
  const env: NodeJS.ProcessEnv = { PATH: windows ? bin + ';' + path.dirname(process.env.ComSpec!) : bin,
    PATHEXT: '.EXE;.CMD', SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
    LOG: path.join(cwd, 'commands'), LATEST: '2.5.0' };
  await mkdir(bin);
  const launcher = async (name: string, body: string) => {
    const file = path.join(bin, name + (windows ? '.cmd' : ''));
    await writeFile(file, (windows ? '@echo off\r\n' : '#!/bin/sh\n') + body + '\n', { mode: 0o755 });
    return file;
  };
  const script = path.join(cwd, 'npm.cjs');
  await writeFile(script, `
    const fs = require('node:fs'), path = require('node:path');
    const args = process.argv.slice(2), env = process.env;
    fs.appendFileSync(env.LOG, args[0] + ' ' + (args[0] === 'view' ? args[1] : args.at(-1)) + '\\n');
    if (args[0] === 'view') { console.log(JSON.stringify(env.LATEST)); process.exit(0) }
    const root = args[args.indexOf('--prefix') + 1];
    if (args[0] !== 'install' || !args.includes('--global=false') || root !== process.cwd()) process.exit(2);
    const adapter = args.at(-1).startsWith('@agentclientprotocol/');
    const command = adapter ? args.at(-1).split('/')[1].split('@')[0] : 'codex';
    const dir = path.join(root, 'node_modules', '.bin');
    fs.mkdirSync(dir, {recursive: true});
    const version = env.BROKEN ? 'cannot-start' : adapter ? env.LATEST : '0.170.0';
    fs.writeFileSync(path.join(dir, command + ${JSON.stringify(windows ? '.cmd' : '')}),
      ${JSON.stringify(windows ? '@echo off\r\n' : '#!/bin/sh\n')} + 'echo ' + version + '\\n', {mode: 0o755});
  `);
  await launcher('npm', `"${process.execPath}" "${script}" ${windows ? '%*' : '"$@"'}`);
  return { cwd, runtimeDirectory, env, launcher, calls: () => readFile(env.LOG!, 'utf8'),
    expireAdapter: () => utimes(path.join(runtimeDirectory, 'codex', 'adapter.checked'), 0, 0) };
}

describe('ACP new connection runtime', () => {
  it('installs only the missing adapter, refreshes it separately and keeps the last working entry if an update is broken', async () => {
    const f = await fixture();
    const local = await f.launcher('codex', 'echo codex-cli 0.170.0');
    const prepare = async () => (await prepareAcpAgent('codex', f)).launch;
    const [first, concurrent] = await Promise.all([prepare(), prepare()]);
    assert.equal(first.command, concurrent.command);
    assert.equal(first.nativeCommand, local);
    assert.equal(first.nativeVersion, 'codex-cli 0.170.0');
    assert.equal(first.adapterVersion, '2.5.0');
    await prepare();
    assert.equal(await f.calls(), 'install @agentclientprotocol/codex-acp\n');
    f.env.LATEST = '2.6.0';
    await f.expireAdapter();
    const next = await prepare();
    assert.notEqual(next.command, first.command);
    assert.equal(next.adapterVersion, '2.6.0');
    assert.match(await readFile(first.command, 'utf8'), /2\.5\.0/);
    f.env.LATEST = '2.7.0';
    f.env.BROKEN = '1';
    await f.expireAdapter();
    const kept = await prepare();
    assert.equal(kept.command, next.command);
    assert.match(kept.updateWarning!, /更新失败/);
    const calls = await f.calls();
    assert.equal((await prepare()).command, kept.command);
    assert.equal(await f.calls(), calls);
    assert.equal(calls.includes('@openai/codex'), false);
  });

  it('never uses a bundled CLI, repairs a missing managed entry, then picks a newly available system CLI without touching it', async () => {
    const f = await fixture();
    const legacy = path.join(f.runtimeDirectory, 'codex', 'node_modules', '.bin');
    await mkdir(legacy, { recursive: true });
    const file = path.join(legacy, windows ? 'codex.cmd' : 'codex');
    await writeFile(file, windows ? '@echo codex-cli 0.165.0' : '#!/bin/sh\necho codex-cli 0.165.0', { mode: 0o755 });
    const adapter = await f.launcher('codex-acp', 'echo 2.5.0');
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
});
