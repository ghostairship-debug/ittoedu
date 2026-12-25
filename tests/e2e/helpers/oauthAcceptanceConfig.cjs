// Shared by the source-side launcher and the Electron acceptance bootstrap.
// This is an experiment allowlist, not a change to product model capabilities.
const assert = require('node:assert/strict');
const path = require('node:path');

const efforts = Object.freeze({
  // User-authorized 2026-11-10 comparison; acceptance still has to establish
  // whether the real provider accepts these strengths. This is not a capability claim.
  'gpt-6-luna': Object.freeze(['none', 'low', 'medium', 'high', 'xhigh', 'max']),
  'gpt-6.1-sol': Object.freeze(['low', 'medium', 'high', 'xhigh']),
  'gpt-6.2-sol': Object.freeze(['high']),
  'gpt-6.3-astra': Object.freeze(['high']),
});

function resolveOAuthAcceptanceSelection(model = 'gpt-6-luna', effort) {
  assert(typeof model === 'string' && Object.hasOwn(efforts, model), 'Unsupported OAuth acceptance model');
  assert(typeof effort === 'string' && efforts[model].includes(effort), 'Unsupported effort for the OAuth acceptance model');
  return { model, effort };
}

function resolveOAuthAcceptanceConcurrency(value = 1) {
  assert(value === 'owner' || Number.isSafeInteger(value) && value >= 1, 'Acceptance needs a positive integer or owner native concurrency');
  return value;
}

function assertIsolatedAcceptanceProfile(owner, profile) {
  assert(typeof owner === 'string' && owner.trim() && typeof profile === 'string' && profile.trim(), 'Acceptance needs owner and isolated profile paths');
  const canonical = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  assert.notEqual(canonical(owner), canonical(profile), 'Acceptance documents must use an isolated profile');
}

function acceptanceRequestModel(kind, model) {
  resolveOAuthAcceptanceSelection(model, model === 'gpt-6.1-sol' ? 'xhigh' : 'high');
  if (kind === undefined) return model;
  if (kind === 'context-summary') return 'gpt-6-luna';
  throw new Error('Unexpected auxiliary model request in isolated OAuth acceptance');
}

function matchesAcceptanceModel(actual, expected) {
  return typeof actual === 'string' && (actual === expected || actual.startsWith(expected + '-'));
}

module.exports = { resolveOAuthAcceptanceSelection, resolveOAuthAcceptanceConcurrency,
  assertIsolatedAcceptanceProfile, acceptanceRequestModel, matchesAcceptanceModel };
