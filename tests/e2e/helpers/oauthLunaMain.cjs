// Acceptance bootstrap only: keep credentials in their existing production owner,
// isolate documents and role choices, and use the real OAuth/provider/tool services.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { resolveOAuthAcceptanceSelection, resolveOAuthAcceptanceConcurrency, assertIsolatedAcceptanceProfile } = require('./oauthAcceptanceConfig.cjs');
const configPath = process.argv.find(value => value.startsWith('--luna-config='))?.slice(14);
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const { root, owner, profile, evidence } = config;
// Validate the serialized boundary again before Electron or credential services
// are loaded; a hand-edited bootstrap cannot bypass the launcher allowlist.
const { model, effort } = resolveOAuthAcceptanceSelection(config.model, config.effort);
const nativeConcurrency = resolveOAuthAcceptanceConcurrency(config.nativeConcurrency);
assertIsolatedAcceptanceProfile(owner, profile);
const { app } = require('electron');
const facts = { status: 'starting', provider: 'openai', model, effort,
  runtimeRoot: root, harnessRoot: config.harnessRoot ?? root, delegationPolicy: 'same-model-and-effort',
  compression: { model: 'gpt-6-luna', effort: 'low' },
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
  const ownerStore = new ExecutionSettingsStore({ directory: path.join(owner, 'workbench-v2/settings'), encryption: await createElectronCredentialEncryption(), codexLoggedIn: settingsModule.localCodexLoggedIn });
  const original = await ownerStore.read(), originalRolesHash = digest(original.profile.roles);
  const nativeConcurrencyLimit = nativeConcurrency === 'owner' ? original.profile.nativeConcurrencyLimit : nativeConcurrency;
  assert(Number.isSafeInteger(nativeConcurrencyLimit) && nativeConcurrencyLimit >= 1, 'Acceptance needs a valid explicit or owner native concurrency limit');
  facts.nativeConcurrencySource = nativeConcurrency === 'owner' ? 'owner-snapshot' : 'explicit-acceptance';
  facts.nativeConcurrencyLimit = nativeConcurrencyLimit;
  facts.ownerNativeConcurrencyLimit = original.profile.nativeConcurrencyLimit;
  const { preferredChatGPTOAuthImageModel, supportsChatGPTOAuthImages } = require(path.join(root, 'dist-electron/shared/workbench/images.js'));
  const candidates = original.connections.filter(value => value.hasCredential && !value.revoked
    && supportsChatGPTOAuthImages(value.connection));
  const configured = original.profile.roles.conversation?.connectionId;
  const selected = configured ? candidates.find(value => value.connection.id === configured)
    : candidates.length === 1 ? candidates[0] : undefined;
  assert(selected, 'Engineering acceptance requires a configured ChatGPT (Codex OAuth) connection for text and images');
  assert(selected.connection.billing.kind === 'subscription', 'Acceptance requires a ChatGPT subscription');
  facts.protocol = selected.connection.protocol;
  const connections = [selected];
  assert(await ownerStore.readOAuthCredential(selected.connection.auth.credentialRef).then(value => Boolean(value.credential)), 'Existing OAuth credential is unavailable');
  const role = (selectedModel, strength) => ({ connectionId: selected.connection.id, model: selectedModel, parameters: { reasoning: { effort: strength } } });
  const isolatedProfile = { revision: 1, updatedAt: new Date().toISOString(), nativeConcurrencyLimit,
    roles: { conversation: role(model, effort), compression: role('gpt-6-luna', 'low'), vision: null, imageGenerate: null, imageEdit: null } };
  const parent = { connection: selected.connection, model, parameters: role(model, effort).parameters };
  const frozen = {};
  for (const name of ['conversation', 'compression']) frozen[name] = Object.freeze({
    ...(await ownerStore.captureDelegationSelection(isolatedProfile.roles[name], parent)), role: name,
    profileRevision: isolatedProfile.revision, profileUpdatedAt: isolatedProfile.updatedAt, nativeConcurrencyLimit,
  });
  // Exercise one sign-in for the entire run, including any enabled image roles.
  if (process.env.GUOLING_GPT_OAUTH_IMAGES === '1') {
    const { connection } = selected;
    const catalog = await ownerStore.cachedModelCatalog(connection.id, connection.revision);
    const ids = catalog?.models.map(item => item.id) ?? [];
    for (const [name, operation] of [['imageGenerate', 'generate'], ['imageEdit', 'edit']]) {
      const current = original.profile.roles[name];
      const imageModel = current?.connectionId === connection.id && !current.followOAuthDefault
        ? current.model : preferredChatGPTOAuthImageModel(ids, operation);
      isolatedProfile.roles[name] = { connectionId: connection.id, model: imageModel };
      frozen[name] = Object.freeze({ connection, model: imageModel, role: name,
        profileRevision: isolatedProfile.revision, profileUpdatedAt: isolatedProfile.updatedAt, nativeConcurrencyLimit });
    }
  }
  const blocked = () => { throw new ExecutionSettingsError('acceptance-settings-frozen', '验收使用隔离的 GPT OAuth 模型设置，不修改日常模型角色。'); };
  // Live discovery must not persist a catalog or resolve default roles in the user's profile.
  let localCatalog;
  const settings = new Proxy(ownerStore, { get(target, name) {
    if (name === 'read') return async () => ({ ...(await target.read()), connections, profile: structuredClone(isolatedProfile) });
    if (name === 'snapshot') return async roleName => { if (!frozen[roleName]) throw new ExecutionSettingsError('role-unconfigured', 'This acceptance role is unconfigured'); return frozen[roleName]; };
    if (name === 'recordModelCatalog') return async catalog => {
      if (catalog.connectionId !== selected.connection.id || catalog.connectionRevision !== selected.connection.revision) return blocked();
      localCatalog = { ...structuredClone(catalog), source: 'cache', capabilitiesVerified: false };
    };
    if (name === 'cachedModelCatalog') return async (id, revision) => {
      if (id !== selected.connection.id || revision !== selected.connection.revision) return undefined;
      return localCatalog ? structuredClone(localCatalog) : target.cachedModelCatalog(id, revision);
    };
    if (['saveProfile', 'saveConnection', 'revokeConnection', 'reserveOAuthLogin', 'applyOAuthModelDefaults'].includes(name)) return blocked;
    if (name === 'availableDelegationModels') return async () => [{ ...role(model, effort), provider: 'openai', protocol: selected.connection.protocol }];
    if (name === 'captureDelegationSelection') return async (input, inherited) => {
      if (input) {
        assert(input.connectionId === selected.connection.id && input.model === model, 'Other models are forbidden in this acceptance');
        if (input.parameters !== undefined) assert.deepEqual(input.parameters, parent.parameters, 'Other child parameters are forbidden in this acceptance');
        input = { ...input, parameters: parent.parameters };
      }
      assert(inherited.connection.id === selected.connection.id && inherited.model === model, 'Other inherited models are forbidden');
      assert.deepEqual(inherited.parameters, parent.parameters, 'Other inherited parameters are forbidden');
      return target.captureDelegationSelection(input, inherited);
    };
    const value = target[name]; return typeof value === 'function' ? value.bind(target) : value;
  } });
  if (frozen.imageGenerate || frozen.imageEdit) {
    // Exercise the same disclosure and freeze checks as a real send. This makes
    // no provider request and grants no approval for later image calls.
    const { disclosedExecutionSettings } = require(path.join(root, 'dist-electron/shared/workbench/executionDesktop.js'));
    const { frozenImageRoles } = require(path.join(root, 'dist-electron/main/workbench/images/frozenImageRoles.js'));
    const { imageRoute } = require(path.join(root, 'dist-electron/main/workbench/images/imageRoute.js'));
    const images = frozenImageRoles(settings.snapshot);
    await images.beginRun('preflight', disclosedExecutionSettings(await settings.read()));
    facts.imageRoles = {};
    for (const operation of ['generate', 'edit']) {
      if (!frozen[operation === 'generate' ? 'imageGenerate' : 'imageEdit']) continue;
      const selection = images.selection('preflight', operation), { connection, imageModel } = selection;
      facts.imageRoles[operation] = { status: images.describe('preflight')[operation].status, route: imageRoute({ selection, operation }),
        connectionId: connection.id, connectionRevision: connection.revision, model: imageModel };
    }
  }
  const oauth = new OAuthDesktopService({ store: ownerStore, openExternal: async () => { throw new Error('Acceptance cannot start a login'); } });
  const desktop = new settingsModule.ExecutionSettingsDesktopService(settings, fetch, oauth);
  settingsModule.executionSettingsStore = async () => settings;
  settingsModule.executionOAuthService = async () => oauth;
  settingsModule.operateExecutionSettings = raw => { assert(!String(raw?.type).startsWith('oauth-login'), 'Acceptance cannot start or alter a login'); return desktop.operate(raw); };
  settingsModule.resolveOAuthCredential = (connection, options) => {
    assert(connections.some(entry => entry.connection.id === connection.id && entry.connection.revision === connection.revision), 'Connection not frozen for this acceptance');
    return oauth.resolveCredential(connection, options);
  };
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
