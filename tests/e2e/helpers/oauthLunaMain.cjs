// Acceptance bootstrap only: keep credentials in their existing production owner,
// isolate documents and role choices, and use the real OAuth/provider/tool services.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { app } = require('electron');
const configPath = process.argv.find(value => value.startsWith('--luna-config='))?.slice(14);
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const { root, owner, profile, evidence, effort } = config;
const facts = { status: 'starting', provider: 'openai', protocol: 'chatgpt-responses', model: 'gpt-6-luna', effort,
  oauth: true, credentialCopied: false, loginStarted: false, isolatedRoleOverride: true, originalRolesUnchanged: null };
const persist = () => fs.writeFileSync(evidence, JSON.stringify(facts, null, 2));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
persist();
app.setAppPath(root);
app.setPath('userData', owner);
const protocols = require(path.join(root, 'dist-electron/main/protocols.js'));
protocols.registerPrivilegedSchemes();
protocols.registerPrivilegedSchemes = () => {}; // Registered once, before ready.
app.whenReady().then(async () => {
  const settingsPath = path.join(root, 'dist-electron/main/workbench/providers/executionSettingsService.js');
  const settingsModule = require(settingsPath);
  const { ExecutionSettingsStore, ExecutionSettingsError } = require(path.join(root, 'dist-electron/main/workbench/providers/ExecutionSettingsStore.js'));
  const { OAuthDesktopService } = require(path.join(root, 'dist-electron/main/workbench/providers/OAuthDesktopService.js'));
  const { createElectronCredentialEncryption } = require(path.join(root, 'dist-electron/main/workbench/providers/providerCredentials.js'));
  const ownerStore = new ExecutionSettingsStore({ directory: path.join(owner, 'workbench-v2/settings'), encryption: await createElectronCredentialEncryption() });
  const original = await ownerStore.read(), originalRolesHash = digest(original.profile.roles);
  const nativeConcurrencyLimit = config.nativeConcurrency === 'owner' ? original.profile.nativeConcurrencyLimit : (config.nativeConcurrency ?? 1);
  assert(Number.isSafeInteger(nativeConcurrencyLimit) && nativeConcurrencyLimit >= 1, 'Acceptance needs a valid explicit or owner native concurrency limit');
  facts.nativeConcurrencySource = config.nativeConcurrency === 'owner' ? 'owner-snapshot' : 'explicit-acceptance';
  facts.nativeConcurrencyLimit = nativeConcurrencyLimit;
  facts.ownerNativeConcurrencyLimit = original.profile.nativeConcurrencyLimit;
  const candidates = original.connections.filter(value => value.hasCredential && !value.revoked && value.connection.provider === 'openai'
    && value.connection.protocol === 'chatgpt-responses' && value.connection.auth.kind === 'oauth');
  const selected = candidates.find(value => value.connection.id === original.profile.roles.conversation?.connectionId)
    ?? (candidates.length === 1 ? candidates[0] : undefined);
  assert(selected, 'An unambiguous existing GPT OAuth login is required; no alternative provider is allowed');
  assert(await ownerStore.readOAuthCredential(selected.connection.auth.credentialRef).then(value => Boolean(value.credential)), 'Existing OAuth credential is unavailable');
  const role = strength => ({ connectionId: selected.connection.id, model: 'gpt-6-luna', parameters: { reasoning: { effort: strength } } });
  const isolatedProfile = { revision: 1, updatedAt: new Date().toISOString(), nativeConcurrencyLimit,
    roles: { conversation: role(effort), compression: role('low'), vision: null, imageGenerate: null, imageEdit: null } };
  const parent = { connection: selected.connection, model: 'gpt-6-luna', parameters: role(effort).parameters };
  const frozen = {};
  for (const name of ['conversation', 'compression']) frozen[name] = Object.freeze({
    ...(await ownerStore.captureDelegationSelection(isolatedProfile.roles[name], parent)), role: name,
    profileRevision: isolatedProfile.revision, profileUpdatedAt: isolatedProfile.updatedAt, nativeConcurrencyLimit,
  });
  const blocked = () => { throw new ExecutionSettingsError('acceptance-settings-frozen', '验收使用隔离的 GPT OAuth / GPT-6 Luna 设置，不修改日常模型角色。'); };
  const settings = new Proxy(ownerStore, { get(target, name) {
    if (name === 'read') return async () => ({ ...(await target.read()), connections: [selected], profile: structuredClone(isolatedProfile) });
    if (name === 'snapshot') return async roleName => { if (!frozen[roleName]) throw new ExecutionSettingsError('role-unconfigured', 'This acceptance role is unconfigured'); return frozen[roleName]; };
    if (['saveProfile', 'saveConnection', 'revokeConnection', 'reserveOAuthLogin', 'applyOAuthModelDefaults'].includes(name)) return blocked;
    if (name === 'availableDelegationModels') return async () => [{ ...role(effort), provider: 'openai', protocol: 'chatgpt-responses' }];
    if (name === 'captureDelegationSelection') return async (input, inherited) => {
      if (input) assert(input.connectionId === selected.connection.id && input.model === 'gpt-6-luna', 'Other models are forbidden in this acceptance');
      assert(inherited.connection.id === selected.connection.id && inherited.model === 'gpt-6-luna', 'Other inherited models are forbidden');
      return target.captureDelegationSelection(input, inherited);
    };
    const value = target[name]; return typeof value === 'function' ? value.bind(target) : value;
  } });
  const oauth = new OAuthDesktopService({ store: ownerStore, openExternal: async () => { throw new Error('Acceptance cannot start a login'); } });
  const desktop = new settingsModule.ExecutionSettingsDesktopService(settings, fetch, oauth);
  settingsModule.executionSettingsStore = async () => settings;
  settingsModule.executionOAuthService = async () => oauth;
  settingsModule.operateExecutionSettings = raw => { assert(!String(raw?.type).startsWith('oauth-login'), 'Acceptance cannot start or alter a login'); return desktop.operate(raw); };
  settingsModule.resolveOAuthCredential = connection => { assert.equal(connection.id, selected.connection.id); return oauth.resolveCredential(connection); };
  fs.mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile); app.setPath('sessionData', profile);
  for (let index = 0; index < process.argv.length; index++) if (process.argv[index].startsWith('--user-data-dir=')) process.argv[index] = '--user-data-dir=' + profile;
  app.commandLine.removeSwitch('user-data-dir'); app.commandLine.appendSwitch('user-data-dir', profile);
  global.__guolingVerifyOAuthAcceptanceOwner = async () => {
    facts.originalRolesUnchanged = digest((await ownerStore.read()).profile.roles) === originalRolesHash;
    facts.verifiedAt = new Date().toISOString(); persist();
    assert(facts.originalRolesUnchanged, 'The user model roles changed during isolated acceptance');
    return { originalRolesUnchanged: true, credentialCopied: false };
  };
  facts.status = 'ready'; facts.connectionId = selected.connection.id; facts.connectionRevision = selected.connection.revision;
  facts.originalProfileRevision = original.profile.revision; facts.originalRolesHash = originalRolesHash; facts.userData = profile; persist();
  // Preserve the actual startup failure before the production message box can
  // block a private acceptance process indefinitely. No model request is retried.
  const originalConsoleError = console.error;
  console.error = (...args) => {
    if (args[0] === '应用启动失败') {
      const error = args[1];
      facts.status = 'blocked';
      facts.startupFailure = { name: error?.name, code: error?.code ?? null, message: error?.message, stack: error?.stack };
      persist();
    }
    originalConsoleError(...args);
  };
  require('electron').dialog.showErrorBox = (title, message) => {
    facts.status = 'blocked'; facts.startupDialog = { title, message }; persist();
  };
  require(path.join(root, 'dist-electron/main/index.js'));
}).catch(error => {
  facts.status = 'blocked'; facts.failure = { name: error?.name, code: error?.code ?? null, message: error?.message };
  persist(); app.exit(1);
});
