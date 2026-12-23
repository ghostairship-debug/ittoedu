import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { act, fireEvent, render, cleanup, within } from '@testing-library/react';
import { AcpAgentSelector, AcpConfigurationPicker, AcpPermissionRequests, findAcpConfigurationControl } from '../../src/renderer/components/AcpAgentSelector';
import { WorkspaceGrid } from '../../src/renderer/lessonWorkspace/view/WorkspaceGrid';
import { DEFAULT_PREFS, useWorkbenchLayoutPrefs } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs';
import type { AcpHostSnapshot } from '../../src/shared/workbench/acp';

function snapshot(): AcpHostSnapshot {
  return { selectedAgentId: 'builtin', phase: 'idle', agents: [
    { id: 'codex', name: 'Codex', nativeInstalled: true, adapterInstalled: true, readiness: 'unverified', documentationUrl: 'https://github.com/agentclientprotocol/codex-acp', nativeLoginHint: 'codex login' },
    { id: 'claude', name: 'Claude Code', nativeInstalled: true, adapterInstalled: false, readiness: 'adapter_missing', documentationUrl: 'https://github.com/agentclientprotocol/claude-agent-acp', nativeLoginHint: 'claude auth login' },
    { id: 'opencode', name: 'OpenCode', nativeInstalled: false, adapterInstalled: false, readiness: 'missing', documentationUrl: 'https://opencode.ai/docs/acp/', nativeLoginHint: 'opencode auth login' },
  ], configuration: [], authenticationMethods: [], pendingPermissions: [], segments: [], nativeDiskAccess: false };
}
const noOp = async () => undefined;

function nativeSnapshot(): AcpHostSnapshot {
  const value = snapshot(); value.selectedAgentId = 'codex'; value.phase = 'ready'; value.agents[0].readiness = 'ready';
  value.configuration = [
    { id: 'native-model', category: 'model', name: 'Model', type: 'select', currentValue: 'exact-model', options: [{ value: 'exact-model', name: 'Exact model' }, { value: 'next-model', name: 'Next model' }] },
    { id: 'native-effort', category: 'thought_level', name: 'Reasoning effort', type: 'select', currentValue: 'deep', options: [{ value: 'deep', name: 'Deep' }, { value: 'quick', name: 'Quick' }] },
    { id: 'native-role', category: 'mode', name: 'Agent role', type: 'select', currentValue: 'orchestrator', options: [{ value: 'orchestrator', name: 'Orchestrator' }] },
  ];
  return value;
}

describe('ACP Agent selector', () => {
  it('uses the current Agent name as the switching title', () => {
    const state = snapshot();
    const view = render(<AcpAgentSelector snapshot={state} onSelect={noOp} onInstall={noOp} />);
    try {
      const trigger = view.getByRole('button', { name: '选择 Agent' });
      assert.equal(trigger.textContent, '果铃AI');
      for (const [agentId, name] of [['codex', 'Codex'], ['claude', 'Claude Code'], ['opencode', 'OpenCode'], ['builtin', '果铃AI']] as const) {
        view.rerender(<AcpAgentSelector snapshot={{ ...state, selectedAgentId: agentId }} onSelect={noOp} onInstall={noOp} />);
        assert.equal(trigger.textContent, name);
        assert.equal(trigger.getAttribute('title'), `当前：${name}；点击切换 Agent`);
      }
    } finally { cleanup(); }
  });

  it('opens a compact portal list and routes installed choices and installation separately', async () => {
    const selected: string[] = [], installed: string[] = [];
    const view = render(<AcpAgentSelector snapshot={snapshot()} onSelect={async id => { selected.push(id); }} onInstall={async id => { installed.push(id); }} />);
    try {
      const trigger = view.getByRole('button', { name: '选择 Agent' });
      assert.equal(view.queryByRole('combobox'), null);
      assert.equal(view.queryByRole('menu'), null);
      fireEvent.click(trigger);
      const menu = view.getByRole('menu', { name: 'Agent 列表' });
      assert.equal(view.container.contains(menu), false);
      assert.equal(within(menu).getByRole('menuitemradio', { name: /果铃内置/ }).getAttribute('aria-checked'), 'true');
      assert.ok(within(menu).getByText('Codex'));
      assert.ok(within(menu).getByText('待安装'));
      assert.ok(within(menu).getByRole('menuitem', { name: '安装 OpenCode' }));
      assert.equal(within(menu).queryByText('重新检测安装'), null);
      assert.equal(within(menu).queryByText('新建原生会话'), null);
      await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '安装 Claude Code' })); });
      assert.deepEqual(installed, ['claude']); assert.deepEqual(selected, []);
      assert.equal(view.queryByRole('menu'), null);
      fireEvent.click(trigger);
      await act(async () => { fireEvent.click(view.getByRole('menuitemradio', { name: /Codex/ })); });
      assert.deepEqual(selected, ['codex']);
      assert.equal(view.queryByRole('menu'), null);
    } finally { cleanup(); }
  });

  it('offers a native Antigravity setup guide, then connects Gemini and shows native login help', async () => {
    const state = snapshot(), events: string[] = []
    const native = { ...state.agents[2]!, id: 'antigravity' as const, name: 'Antigravity', manualInstallation: true, nativeLoginHint: 'agy login' }
    state.agents.push(native)
    const selector = () => <AcpAgentSelector snapshot={state} onSelect={async id => { events.push('select ' + id) }}
      onInstall={async id => { events.push('install ' + id) }} onDocumentation={async id => { events.push('docs ' + id) }} />
    const view = render(selector())
    try {
      const trigger = view.getByRole('button', { name: '选择 Agent' })
      fireEvent.click(trigger)
      assert.equal(view.queryByRole('menuitem', { name: '安装 Antigravity' }), null)
      await act(async () => { fireEvent.click(view.getByRole('menuitem', { name: /Antigravity CLI 安装说明/ })) })
      native.adapterInstalled = native.nativeInstalled = true
      native.readiness = 'unverified'
      view.rerender(selector())
      fireEvent.click(trigger)
      await act(async () => { fireEvent.click(view.getByRole('menuitemradio', { name: /Antigravity.*Gemini/ })) })
      assert.deepEqual(events, ['docs antigravity', 'select antigravity'])
      state.selectedAgentId = native.id
      native.readiness = 'authentication_required'
      view.rerender(selector())
      fireEvent.click(trigger)
      assert.ok(view.getByText(/agy login/))
    } finally { cleanup() }
  })

  it('connects a managed adapter even when its bundled native CLI is not on PATH', async () => {
    const state = snapshot(); state.agents[0].nativeInstalled = false;
    const selected: string[] = [];
    const view = render(<AcpAgentSelector snapshot={state} onSelect={async id => { selected.push(id); }} onInstall={noOp} />);
    try {
      fireEvent.click(view.getByRole('button', { name: '选择 Agent' }));
      assert.equal(view.queryByRole('menuitem', { name: '安装 Codex' }), null);
      await act(async () => { fireEvent.click(view.getByRole('menuitemradio', { name: /Codex/ })); });
      assert.deepEqual(selected, ['codex']);
    } finally { cleanup(); }
  });

  it('prevents duplicate installation and lets Escape and outside clicks close the menu', async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    let installs = 0;
    const view = render(<AcpAgentSelector snapshot={snapshot()} onSelect={noOp} onInstall={async () => { installs++; await pending; }} />);
    try {
      const trigger = view.getByRole('button', { name: '选择 Agent' });
      fireEvent.click(trigger);
      const install = view.getByRole('menuitem', { name: '安装 Claude Code' });
      act(() => { fireEvent.click(install); fireEvent.click(install); });
      assert.equal(installs, 1);
      assert.equal((install as HTMLButtonElement).disabled, true);
      assert.ok(view.getByText('正在安装'));
      await act(async () => { finish(); await pending; });
      fireEvent.click(trigger);
      fireEvent.keyDown(document, { key: 'Escape' });
      assert.equal(view.queryByRole('menu'), null); assert.equal(document.activeElement, trigger);
      fireEvent.click(trigger);
      fireEvent.pointerDown(document.body);
      assert.equal(view.queryByRole('menu'), null);
    } finally { finish(); cleanup(); }
  });

  it('keeps Agent-advertised authentication on the selected installed Agent', async () => {
    const state = snapshot(); state.selectedAgentId = 'codex'; state.phase = 'error'; state.agents[0].readiness = 'authentication_required';
    state.authenticationMethods = [{ id: 'native-auth', name: '使用原生账号登录' }];
    const methods: string[] = [];
    const view = render(<AcpAgentSelector snapshot={state} onSelect={noOp} onInstall={noOp} onAuthenticate={async id => { methods.push(id); }} />);
    try {
      fireEvent.click(view.getByRole('button', { name: '选择 Agent' }));
      assert.ok(view.getByText('当前使用 · 需要登录'));
      assert.equal(view.getAllByRole('menuitem', { name: '使用原生账号登录' }).length, 1);
      await act(async () => { fireEvent.click(view.getByRole('menuitem', { name: '使用原生账号登录' })); });
      assert.deepEqual(methods, ['native-auth']);
    } finally { cleanup(); }
  });

  it('keeps native model and effort in separate menus and sends their exact native IDs', async () => {
    const state = nativeSnapshot(), configured: Array<Record<string, string | boolean>> = [];
    const configure = async (values: Record<string, string | boolean>) => { configured.push(values); };
    const view = render(<><AcpConfigurationPicker snapshot={state} kind="model" onConfigure={configure} /><AcpConfigurationPicker snapshot={state} kind="effort" onConfigure={configure} /></>);
    try {
      fireEvent.click(view.getByRole('button', { name: '切换模型' }));
      const models = view.getByRole('menu', { name: '模型' });
      assert.ok(within(models).getByRole('menuitemradio', { name: 'Next model' }));
      assert.equal(within(models).queryByText('Deep'), null);
      assert.equal(within(models).queryByText('Orchestrator'), null);
      await act(async () => { fireEvent.click(within(models).getByRole('menuitemradio', { name: 'Next model' })); });
      fireEvent.click(view.getByRole('button', { name: '切换思考强度' }));
      const efforts = view.getByRole('menu', { name: '思考强度' });
      assert.equal(within(efforts).queryByText('Exact model'), null);
      await act(async () => { fireEvent.click(within(efforts).getByRole('menuitemradio', { name: 'Quick' })); });
      assert.deepEqual(configured, [{ 'native-model': 'next-model' }, { 'native-effort': 'quick' }]);
      assert.equal(findAcpConfigurationControl(state, 'mode')?.name, 'Agent role');
      view.rerender(<><AcpConfigurationPicker snapshot={{ ...state, configuration: [] }} kind="model" onConfigure={configure} /><AcpConfigurationPicker snapshot={{ ...state, configuration: [] }} kind="effort" onConfigure={configure} /></>);
      assert.equal(view.queryByRole('button'), null);
    } finally { cleanup(); }
  });

  it('shows the real Codex choices and outer MCP scope even with chat hidden', async () => {
    const state = nativeSnapshot();
    state.pendingPermissions = [{ id: 'request-1', title: 'Run MCP tool?', paths: ['原件/甲.html', '副本/甲.html'],
      mcp: { server: 'guoling', tool: 'tools.call', innerTool: 'file.patch', path: '原件/甲.html' }, options: [
      { optionId: 'allow_once', name: 'Allow', kind: 'allow_once' },
      { optionId: 'allow_session', name: 'Allow for this session', kind: 'allow_always' },
      { optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' },
    ] }];
    const permissions: string[] = [];
    state.pendingPermissions[0]!.activity = 'guoling · tools.call · file.patch · 原件/甲.html';
    function Harness() {
      const layout = useWorkbenchLayoutPrefs();
      return <WorkspaceGrid layout={{ ...layout, prefs: { ...DEFAULT_PREFS, chatClosed: true } }} mobilePane="workbench"
        selectPane={() => {}} content={null} resources={null} assistant={<>
          <AcpAgentSelector snapshot={state} onSelect={noOp} onInstall={noOp} />
          <AcpPermissionRequests snapshot={state} onPermission={async (id, choice) => { permissions.push(`${id}:${choice}`); }} />
        </>} />;
    }
    const view = render(<Harness />);
    try {
      assert.equal(view.queryByRole('menu'), null);
      assert.equal(view.queryByRole('button', { name: '选择 Agent' }), null);
      assert.ok(view.getByText('Codex 原生权限 · 待批准'));
      assert.ok(view.getByRole('group', { name: 'Run MCP tool?' }));
      assert.ok(view.getByRole('button', { name: '允许一次 Allow' }));
      assert.ok(view.getByRole('button', { name: '始终允许 Always allow' }));
      assert.ok(view.getByRole('button', { name: '拒绝 Cancel' }));
      assert.ok(view.getByText('guoling · tools.call → file.patch'));
      assert.ok(view.getByText(/tools\.call，可覆盖其他内层工具和路径/));
      assert.equal(view.queryByText('guoling · tools.call · file.patch · 原件/甲.html'), null);
      assert.ok(view.getByText('原件/甲.html'));
      assert.ok(view.getByText('副本/甲.html'));
      assert.deepEqual(permissions, []);
      await act(async () => { fireEvent.click(view.getByRole('button', { name: '允许本会话 Allow for this session' })); });
      assert.deepEqual(permissions, ['request-1:allow_session']);
      assert.equal(view.queryByRole('menu'), null);
    } finally { cleanup(); }
  });

  it('does not infer a session or lasting rule from an unfamiliar ID, kind, agent or title', () => {
    const state = nativeSnapshot();
    state.pendingPermissions = [{ id: 'request', title: 'Run MCP tool?', activity: 'guoling · tools.call · file.patch',
      options: [
        { optionId: 'other', name: 'Trust', kind: 'allow_always' },
        { optionId: 'allow_session', name: 'Proceed', kind: 'other' },
        { optionId: 'unknown', name: 'allow_always', kind: 'allow_always' },
      ] }];
    const view = render(<AcpPermissionRequests snapshot={state} onPermission={noOp} />);
    try {
      assert.ok(view.getByText('guoling · tools.call · file.patch'));
      assert.deepEqual(view.getAllByRole('button').map(button => button.textContent), ['Trust', 'Proceed', '允许（期限未说明）']);
      state.pendingPermissions[0]!.options = [{ optionId: 'allow_session', name: 'Trust', kind: 'allow_always' }];
      view.rerender(<AcpPermissionRequests snapshot={{ ...state, selectedAgentId: 'opencode' }} onPermission={noOp} />);
      assert.ok(view.getByRole('button', { name: 'Trust' }));
      assert.equal(view.queryByText(/会话授权|长期授权/), null);
    } finally { cleanup(); }
  });

  it('keeps pending requests independent and sends only the chosen native option for each', async () => {
    const state = nativeSnapshot();
    state.pendingPermissions = [
      { id: 'read', title: 'Read', mcp: { server: 'server', tool: 'file.read', path: 'notes.txt' }, options: [
        { optionId: 'allow_session', name: 'allow_session', kind: 'allow_always' },
        { optionId: 'allow_once', name: 'allow_once', kind: 'allow_once' },
      ] },
      { id: 'command', title: 'Run', activity: 'node --version', options: [{ optionId: 'cancel', kind: 'reject_once', name: '' }] },
    ];
    let fail!: (error: Error) => void;
    const pending = new Promise<void>((_, reject) => { fail = reject; });
    const decisions: string[] = [];
    const view = render(<AcpPermissionRequests snapshot={state} onPermission={async (id, optionId) => {
      decisions.push(id + ':' + optionId);
      if (decisions.length === 1) await pending;
    }} />);
    try {
      const read = within(view.getByRole('group', { name: 'Read' }));
      const command = within(view.getByRole('group', { name: 'Run' }));
      assert.ok(read.getByText(/file\.read，可覆盖其他路径/));
      assert.equal(read.queryByText(/内层工具/), null);
      assert.ok(read.getByRole('button', { name: '允许本会话' }));
      const once = read.getByRole('button', { name: '允许一次' });
      fireEvent.click(once);
      fireEvent.click(once);
      await act(async () => { fireEvent.click(command.getByRole('button', { name: '拒绝' })); });
      assert.deepEqual(decisions, ['read:allow_once', 'command:cancel']);
      await act(async () => { fail(new Error('未送达')); });
      assert.equal(read.getByRole('alert').textContent, '未送达');
      assert.equal(command.queryByRole('alert'), null);
      await act(async () => { fireEvent.click(once); });
      assert.deepEqual(decisions, ['read:allow_once', 'command:cancel', 'read:allow_once']);
    } finally { cleanup(); }
  });
});
