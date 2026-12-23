import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { acpLaunchInvocation, discoverAcpAgents } from '../../src/main/workbench/external/acp/AcpAgentDiscovery';

describe('ACP installation discovery', () => {
  it('distinguishes native installation, adapter installation and actual session readiness', async () => {
    const files = new Set(['/bin/codex', '/bin/opencode']);
    const result = await discoverAcpAgents({ cwd: '/work', env: { PATH: '/bin' }, platform: 'linux', exists: async file => files.has(file) });
    assert.equal(result.agents.find(agent => agent.id === 'codex')?.readiness, 'adapter_missing');
    assert.match(result.agents.find(agent => agent.id === 'codex')?.detail ?? '', /@agentclientprotocol\/codex-acp/);
    assert.equal(result.agents.find(agent => agent.id === 'opencode')?.readiness, 'unverified');
    assert.equal(result.agents.find(agent => agent.id === 'claude')?.readiness, 'missing');
    assert.match(result.agents.find(agent => agent.id === 'claude')?.detail ?? '', /@agentclientprotocol\/claude-agent-acp/);
    assert.deepEqual(result.launches, [{ id: 'opencode', command: '/bin/opencode', nativeCommand: '/bin/opencode', args: ['acp'] }]);
    const parent = { OPENCODE_CONFIG_CONTENT: '{"agent":{"plan":{"disable":false}}}' };
    const child = acpLaunchInvocation(result.launches[0], 'linux', parent);
    assert.deepEqual(JSON.parse(child.env.OPENCODE_CONFIG_CONTENT!), { agent: { plan: { disable: false }, title: { disable: true } } });
    assert.equal(result.agents.some(agent => agent.readiness === 'ready'), false);
  });

  it('finds the official Windows agy before a PATH refresh and starts only its native acp command', async () => {
    const env = { Path: 'D:\\tools', LOCALAPPDATA: 'C:\\Users\\Me Smith\\AppData\\Local' };
    const installed = env.LOCALAPPDATA + '\\agy\\bin\\agy.exe';
    const files = new Set([installed]);
    const options = { cwd: 'D:\\work', env, platform: 'win32' as const, exists: async (file: string) => files.has(file) };
    const { agents, launches } = await discoverAcpAgents(options);
    const agent = agents.find(item => item.id === 'antigravity')!;
    assert.equal(agent.readiness, 'unverified');
    assert.equal(agent.nativeLoginHint, 'agy login');
    assert.deepEqual(launches, [{ id: 'antigravity', command: installed, nativeCommand: installed, args: ['acp'] }]);
    assert.deepEqual(acpLaunchInvocation(launches[0], 'win32', env), { command: installed, args: ['acp'], env });
    files.add(env.Path + '\\agy.exe');
    assert.equal((await discoverAcpAgents(options)).launches[0].command, env.Path + '\\agy.exe');
    files.clear();
    const missing = (await discoverAcpAgents(options)).agents.find(item => item.id === 'antigravity')!;
    assert.equal(missing.readiness, 'missing');
    assert.equal(missing.manualInstallation, true);
    assert.match(missing.detail!, /官方.*agy/);
    assert.doesNotMatch(missing.detail!, /自动安装|undefined/);
  });

  it('discovers Windows npm shims without launching them or changing the user environment', async () => {
    const env = { Path: 'C:\\Users\\Me\\AppData\\Roaming\\npm', PATHEXT: '.EXE;.CMD' };
    const files = new Set([env.Path + '\\codex-acp.cmd']);
    const options = { cwd: 'D:\\work', env, platform: 'win32' as const, exists: async (file: string) => files.has(file) };
    const result = await discoverAcpAgents(options);
    assert.equal(result.agents[0].adapterInstalled, true);
    assert.equal(result.agents[0].nativeInstalled, false);
    assert.equal(result.agents[0].readiness, 'missing');
    assert.equal(result.launches.length, 0);
    files.add(env.Path + '\\codex.cmd');
    const { launches } = await discoverAcpAgents(options);
    const invocation = acpLaunchInvocation(launches[0], 'win32', env);
    assert.equal(invocation.env.CODEX_PATH, env.Path + '\\codex.cmd');
    assert.equal(invocation.env.CODEX_ACP_PROMPT_SUGGESTIONS, 'false');
    assert.deepEqual(env, { Path: 'C:\\Users\\Me\\AppData\\Roaming\\npm', PATHEXT: '.EXE;.CMD' });
    assert.equal(invocation.command, 'cmd.exe');
    assert.equal(invocation.windowsVerbatimArguments, true);
    assert.match(invocation.args[3], /^""C:/);
  });

  it('does not accept shell syntax in a Windows adapter launch', () => {
    assert.throws(() => acpLaunchInvocation({ id: 'codex', command: 'C:\\bin\\codex-acp.cmd', args: [] }, 'win32'), /内置副本/);
    assert.throws(() => acpLaunchInvocation({ id: 'codex', command: 'C:\\bin\\bad&x.cmd', args: [] }, 'win32'), /命令字符/);
    assert.throws(() => acpLaunchInvocation({ id: 'codex', command: 'C:\\bin\\codex-acp.cmd', args: ['%SECRET%'] }, 'win32'), /命令字符/);
  });

  it('finds current-user runtimes outside the workspace while preferring existing PATH adapters', async () => {
    const runtime = '/users/me/app/acp/codex/node_modules/.bin/codex-acp';
    const files = new Set([runtime, '/bin/codex']);
    const options = { cwd: '/unrelated-workspace', runtimeDirectory: '/users/me/app/acp', env: { PATH: '/bin' },
      platform: 'linux' as const, exists: async (file: string) => files.has(file) };
    assert.equal((await discoverAcpAgents(options)).launches[0].command, runtime);
    files.add('/bin/codex-acp');
    assert.equal((await discoverAcpAgents(options)).launches[0].command, '/bin/codex-acp');
  });

  it('does not mistake a transitive Codex dependency exposed on PATH for the installed CLI', async () => {
    const bin = '/agent/node_modules/.bin';
    const files = new Set([bin + '/codex', bin + '/codex-acp', '/bin/codex']);
    const env = { PATH: bin + ':/bin' };
    const { launches } = await discoverAcpAgents({ cwd: '/job', env, platform: 'linux', exists: async file => files.has(file) });
    assert.equal(launches[0].command, bin + '/codex-acp');
    assert.equal(launches[0].nativeCommand, '/bin/codex');
  });

  it('pins the selected Claude executable and keeps native SDK settings local to the child', async () => {
    const env = { PATH: '/bin', CLAUDE_CODE_EXECUTABLE: '/private/claude' };
    const files = new Set(['/bin/claude', '/bin/claude-agent-acp', '/private/claude']);
    const options = { cwd: '/work', env, platform: 'linux' as const, exists: async (file: string) => files.has(file) };
    const { launches } = await discoverAcpAgents(options);
    const child = acpLaunchInvocation(launches[0], 'linux', env);
    assert.equal(child.env.CLAUDE_CODE_EXECUTABLE, '/private/claude');
    assert.equal(child.env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE, '1');
    assert.equal(child.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION, 'false');
    files.delete('/private/claude');
    assert.equal((await discoverAcpAgents(options)).launches.length, 0);
  });
});
