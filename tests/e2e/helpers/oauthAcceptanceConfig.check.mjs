// Run explicitly with node --import tsx --test. The .check name keeps this
// zero-model test out of Playwright's real-application spec discovery.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import { oauthLunaLaunch } from './oauthLunaLaunch.ts';

const require = createRequire(import.meta.url);
const { resolveOAuthAcceptanceSelection, resolveOAuthAcceptanceConcurrency,
  assertIsolatedAcceptanceProfile, acceptanceRequestModel, matchesAcceptanceModel } = require('./oauthAcceptanceConfig.cjs');
const bootstrapPath = fileURLToPath(new URL('./oauthLunaMain.cjs', import.meta.url));
const bootstrapSource = readFileSync(bootstrapPath, 'utf8');

test('acceptance model and effort allowlist rejects missing, unsupported and mismatched choices', () => {
  assert.deepEqual(resolveOAuthAcceptanceSelection(undefined, 'high'), { model: 'gpt-6-luna', effort: 'high' });
  for (const effort of ['xhigh', 'max']) assert.deepEqual(resolveOAuthAcceptanceSelection('gpt-6-luna', effort), { model: 'gpt-6-luna', effort });
  assert.deepEqual(resolveOAuthAcceptanceSelection('gpt-6.1-sol', 'xhigh'), { model: 'gpt-6.1-sol', effort: 'xhigh' });
  for (const [model, effort] of [['other-model', 'high'], ['gpt-6-luna', 'unsupported-effort'], ['gpt-6.1-sol', 'none'],
    ['gpt-6.1-sol', 'max'], ['gpt-6-luna', undefined], ['__proto__', 'high']]) {
    assert.throws(() => resolveOAuthAcceptanceSelection(model, effort));
  }
  assert.equal(resolveOAuthAcceptanceConcurrency(), 1);
  assert.equal(resolveOAuthAcceptanceConcurrency('owner'), 'owner');
  for (const value of [0, -1, 1.5, NaN, Infinity, '1', null]) assert.throws(() => resolveOAuthAcceptanceConcurrency(value));
  assert.throws(() => assertIsolatedAcceptanceProfile('owner', path.join('owner', '.')));
});

test('conversation and compression requests have distinct model expectations', () => {
  assert.equal(acceptanceRequestModel(undefined, 'gpt-6.1-sol'), 'gpt-6.1-sol');
  assert.equal(acceptanceRequestModel('context-summary', 'gpt-6.1-sol'), 'gpt-6-luna');
  assert.throws(() => acceptanceRequestModel('visual-analysis', 'gpt-6.1-sol'));
  assert(matchesAcceptanceModel('gpt-6.1-sol-2026-10-01', 'gpt-6.1-sol'));
  for (const model of ['gpt-6-luna', 'gpt-6X1-sol', 'gpt-6.1-solarium']) assert(!matchesAcceptanceModel(model, 'gpt-6.1-sol'));
});

test('source launcher retains legacy Luna defaults and separates frozen runtime from bootstrap', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'oauth-acceptance-check-'));
  const previousOwner = process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE;
  try {
    const owner = path.join(directory, 'owner'), profile = path.join(directory, 'profile');
    const harnessRoot = path.join(directory, 'source'), runtimeRoot = path.join(directory, 'frozen');
    mkdirSync(path.join(owner, 'workbench-v2/settings'), { recursive: true });
    mkdirSync(harnessRoot); mkdirSync(runtimeRoot);
    const ownerFile = path.join(owner, 'workbench-v2/settings/execution-settings-v1.json');
    const sentinel = 'test-only-private-owner-bytes';
    writeFileSync(ownerFile, sentinel);
    for (const root of [harnessRoot, runtimeRoot]) writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'acceptance-check', version: '1.0.0' }));
    process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE = owner;
    const legacy = oauthLunaLaunch(harnessRoot, directory, profile, 'high');
    const paired = oauthLunaLaunch(harnessRoot, directory, profile, 'xhigh', 1, { model: 'gpt-6.1-sol', runtimeRoot });
    for (const [launch, model, effort, appRoot] of [[legacy, 'gpt-6-luna', 'high', harnessRoot], [paired, 'gpt-6.1-sol', 'xhigh', runtimeRoot]]) {
      const bootstrap = launch.args[0], config = JSON.parse(readFileSync(path.join(bootstrap, 'config.json'), 'utf8'));
      assert.deepEqual([config.model, config.effort, config.nativeConcurrency], [model, effort, 1]);
      assert.equal(config.root, appRoot); assert.equal(config.harnessRoot, harnessRoot);
      assert.equal(JSON.parse(readFileSync(path.join(bootstrap, 'package.json'), 'utf8')).main, path.join(harnessRoot, 'tests/e2e/helpers/oauthLunaMain.cjs'));
      assert.deepEqual(readdirSync(bootstrap).sort(), ['config.json', 'package.json']);
      assert(!readFileSync(path.join(bootstrap, 'config.json'), 'utf8').includes(sentinel));
    }
    assert.equal(readFileSync(ownerFile, 'utf8'), sentinel);
    assert.throws(() => oauthLunaLaunch(harnessRoot, directory, owner, 'high'));
    assert.throws(() => oauthLunaLaunch(harnessRoot, directory, profile, 'unsupported-effort'));
  } finally {
    if (previousOwner === undefined) delete process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE;
    else process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE = previousOwner;
    rmSync(directory, { recursive: true, force: true });
  }
});

function mockedBootstrap(overrides = {}) {
  const config = { root: path.resolve('frozen-acceptance-runtime'), harnessRoot: path.resolve('source-acceptance-harness'),
    owner: path.resolve('private-credential-owner'), profile: path.resolve('isolated-acceptance-profile'), evidence: 'evidence.json',
    model: 'gpt-6.1-sol', effort: 'xhigh', nativeConcurrency: 1, ...overrides };
  const connection = { id: 'existing-oauth', revision: 3, provider: 'openai', protocol: 'chatgpt-responses',
    auth: { kind: 'oauth', credentialRef: 'test-only-reference' } };
  const original = { profile: { revision: 9, nativeConcurrencyLimit: 4,
    roles: { conversation: { connectionId: connection.id, model: 'original-user-model', parameters: { custom: true } },
      compression: null, vision: { connectionId: connection.id, model: 'original-vision' }, imageGenerate: null, imageEdit: null } },
    connections: [{ connection, hasCredential: true, revoked: false }] };
  const state = { config, original, writes: [], loaded: [], electronLoads: 0, credentialReads: 0, permanentWrites: 0, global: {} };
  const ownerRolesHash = createHash('sha256').update(JSON.stringify(original.profile.roles)).digest('hex');
  const settingsModule = { ExecutionSettingsDesktopService: class { constructor(settings) { state.settings = settings; } } };
  class ExecutionSettingsError extends Error { constructor(code, message) { super(message); this.code = code; } }
  class Store {
    async read() { return structuredClone(original); }
    async readOAuthCredential() { state.credentialReads++; return { credential: { accessToken: 'test-only-secret-never-copy' } }; }
    async captureDelegationSelection(input, parent) {
      return structuredClone(input ? { connection, model: input.model, parameters: input.parameters } : parent);
    }
    async saveProfile() { state.permanentWrites++; throw new Error('Permanent writes forbidden by the mock'); }
  }
  const app = { setAppPath(value) { state.appPath = value; }, setPath() {}, whenReady: () => Promise.resolve(),
    commandLine: { removeSwitch() {}, appendSwitch() {} }, exit(code) { state.exitCode = code; } };
  const electron = { app, dialog: {} };
  const fakeRequire = name => {
    if (name === 'node:fs') return { readFileSync: () => JSON.stringify(config), mkdirSync() {},
      writeFileSync(filename, content) { state.writes.push({ filename, content }); } };
    if (name === 'electron') { state.electronLoads++; return electron; }
    if (name === './oauthAcceptanceConfig.cjs') return require(name);
    if (name.startsWith('node:')) return require(name);
    state.loaded.push(name);
    const built = relative => path.join(config.root, 'dist-electron/main', relative);
    if (name === built('protocols.js')) return { registerPrivilegedSchemes() {} };
    if (name === built('workbench/providers/executionSettingsService.js')) return settingsModule;
    if (name === built('workbench/providers/ExecutionSettingsStore.js')) return { ExecutionSettingsStore: Store, ExecutionSettingsError };
    if (name === built('workbench/providers/OAuthDesktopService.js')) return { OAuthDesktopService: class {} };
    if (name === built('workbench/providers/providerCredentials.js')) return { createElectronCredentialEncryption: async () => ({}) };
    if (name === built('index.js')) { state.started = true; return {}; }
    throw new Error('Unexpected production module load: ' + name);
  };
  const invoke = runInThisContext('(function(require, process, global, fetch, console) {\n' + bootstrapSource + '\n})', { filename: bootstrapPath });
  const start = () => invoke(fakeRequire, { argv: ['electron', '--luna-config=mock.json', '--user-data-dir=' + config.owner] }, state.global,
    () => { throw new Error('Zero-model test forbids network access'); }, { error() {} });
  return { state, start, settingsModule, ownerRolesHash };
}

for (const [model, effort, nativeConcurrency, expectedCapacity] of [['gpt-6-luna', 'high', 'owner', 4], ['gpt-6-luna', 'xhigh', 1, 1], ['gpt-6-luna', 'max', 1, 1], ['gpt-6.1-sol', 'xhigh', 1, 1]]) {
  test(`real bootstrap isolates ${model}/${effort}, preserves owner roles and uses frozen modules`, async () => {
    const { state, start, settingsModule, ownerRolesHash } = mockedBootstrap({ model, effort, nativeConcurrency });
    start(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.exitCode, undefined); assert.equal(state.started, true);
    assert.equal(state.appPath, state.config.root);
    assert(state.loaded.every(filename => filename.startsWith(path.join(state.config.root, 'dist-electron'))));
    const settings = await settingsModule.executionSettingsStore(), read = await settings.read();
    assert.deepEqual(read.profile.roles.conversation, { connectionId: 'existing-oauth', model, parameters: { reasoning: { effort } } });
    assert.deepEqual(read.profile.roles.compression, { connectionId: 'existing-oauth', model: 'gpt-6-luna', parameters: { reasoning: { effort: 'low' } } });
    for (const role of ['vision', 'imageGenerate', 'imageEdit']) assert.equal(read.profile.roles[role], null);
    assert.equal(read.profile.nativeConcurrencyLimit, expectedCapacity);
    const parent = await settings.snapshot('conversation');
    assert.equal((await settings.captureDelegationSelection(undefined, parent)).model, model);
    assert.equal((await settings.captureDelegationSelection({ connectionId: 'existing-oauth', model }, parent)).parameters.reasoning.effort, effort);
    for (const method of ['saveProfile', 'saveConnection', 'revokeConnection', 'reserveOAuthLogin', 'applyOAuthModelDefaults']) {
      await assert.rejects(async () => settings[method]({}), /日常模型角色/);
    }
    await assert.rejects(async () => settings.captureDelegationSelection({ connectionId: 'existing-oauth', model: 'other-model' }, parent), /Other models/);
    await assert.rejects(async () => settings.captureDelegationSelection({ connectionId: 'existing-oauth', model, parameters: { reasoning: { effort: 'low' } } }, parent), /Other child parameters/);
    await assert.rejects(async () => settings.captureDelegationSelection(undefined, { ...parent, parameters: { reasoning: { effort: 'low' } } }), /Other inherited parameters/);
    assert.deepEqual(await state.global.__guolingVerifyOAuthAcceptanceOwner(), { originalRolesUnchanged: true, credentialCopied: false });
    const facts = JSON.parse(state.writes.at(-1).content);
    assert.equal(facts.originalRolesHash, ownerRolesHash); assert.equal(facts.originalRolesUnchanged, true);
    assert.equal(facts.credentialCopied, false); assert.equal(state.permanentWrites, 0); assert.equal(state.credentialReads, 1);
    assert(state.writes.every(write => write.filename === state.config.evidence && !write.content.includes('test-only-secret-never-copy')));
    state.original.profile.roles.conversation.model = 'changed-outside-acceptance';
    await assert.rejects(() => state.global.__guolingVerifyOAuthAcceptanceOwner(), /user model roles changed/);
  });
}

test('serialized bootstrap validates before Electron or credentials can be loaded', () => {
  for (const patch of [{ model: 'unapproved' }, { model: 'gpt-6-luna', effort: 'unsupported-effort' }, { effort: undefined },
    { nativeConcurrency: 0 }, { profile: path.resolve('private-credential-owner') }]) {
    const { state, start } = mockedBootstrap(patch);
    assert.throws(start); assert.equal(state.electronLoads, 0); assert.equal(state.credentialReads, 0);
    assert.equal(state.writes.length, 0);
  }
});
