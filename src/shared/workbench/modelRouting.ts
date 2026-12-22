import type { ModelConnectionSnapshot, ModelSelection } from './modelProvider'

export type ModelApiProtocol = ModelConnectionSnapshot['protocol']
export const OPENAI_PLAN_BASE_URL = 'https://api.openai.com/v1'

/** Plan authorization is specific to the public Responses service. */
export function isOpenAIPlanConnection(connection: Pick<ModelConnectionSnapshot, 'provider' | 'protocol' | 'baseURL' | 'auth' | 'billing'>): boolean {
  return connection.provider === 'openai' && connection.protocol === 'openai-responses'
    && connection.baseURL === OPENAI_PLAN_BASE_URL && connection.auth.kind === 'oauth' && connection.billing.kind === 'subscription'
}

export function isTeamoRouter(connection: Pick<ModelConnectionSnapshot, 'baseURL'>): boolean {
  try { return ['api.teamorouter.com', 'api.teamorouter.cn'].includes(new URL(connection.baseURL).hostname.toLowerCase()) }
  catch { return false }
}
const inputInstructionsModel = /^gpt-6\.(?:2-(?:astra|sol)|3-astra)(?:-\d{4}-\d{2}-\d{2})?$/
/** Pick a documented endpoint within the same connection; never rewrite credentials or requested IDs. */
export function resolveModelProtocol(connection: ModelConnectionSnapshot, model: string): ModelApiProtocol {
  if (connection.protocol !== 'openai-chat' || connection.auth.kind !== 'api-key') return connection.protocol
  const id = model.toLowerCase().split('/').at(-1)!
  if (isTeamoRouter(connection)) {
    if (id.startsWith('claude-')) return 'anthropic-messages'
    if (/^gpt-(?:6(?:[.-][12])?-(?:astra|sol|luna)|5(?:\.|-))/.test(id) && !id.startsWith('gpt-image-')) return 'openai-responses'
  }
  if (connection.provider === 'openai' && /^https:\/\/api\.openai\.com(?:\/|$)/.test(connection.baseURL)
    && inputInstructionsModel.test(id)) return 'openai-responses'
  return connection.protocol
}
export const effectiveModelProtocol = (selection: Pick<ModelSelection, 'connection' | 'model' | 'apiProtocol' | 'capabilityModel'>): ModelApiProtocol =>
  selection.apiProtocol ?? resolveModelProtocol(selection.connection, selection.capabilityModel ?? selection.model)

function nativeResponses(selection: ModelSelection) {
  const protocol = effectiveModelProtocol(selection)
  return protocol === 'chatgpt-responses' || protocol === 'openai-responses'
    && selection.connection.baseURL.replace(/\/+$/, '') === 'https://api.openai.com/v1'
}

// Only the newer family places top-level instructions after input.
export function usesResponsesInputPrefix(selection: ModelSelection): boolean {
  return nativeResponses(selection) && inputInstructionsModel.test((selection.capabilityModel ?? selection.model).toLowerCase())
}

// Luna can reuse native history with top-level instructions. A proxy's
// advertised model name alone does not establish native history support.
export function usesResponsesHistory(selection: ModelSelection): boolean {
  const model = (selection.capabilityModel ?? selection.model).toLowerCase()
  return nativeResponses(selection) && (inputInstructionsModel.test(model) || /^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/.test(model))
}
