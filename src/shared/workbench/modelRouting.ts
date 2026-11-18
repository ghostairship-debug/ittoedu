import type { ModelConnectionSnapshot, ModelSelection } from './modelProvider'

export type ModelApiProtocol = ModelConnectionSnapshot['protocol']
export function isTeamoRouter(connection: Pick<ModelConnectionSnapshot, 'baseURL'>): boolean {
  try { return ['api.teamorouter.com', 'api.teamorouter.cn'].includes(new URL(connection.baseURL).hostname.toLowerCase()) }
  catch { return false }
}
/** Pick a documented endpoint within the same connection; never rewrite credentials or requested IDs. */
export function resolveModelProtocol(connection: ModelConnectionSnapshot, model: string): ModelApiProtocol {
  if (connection.protocol !== 'openai-chat' || connection.auth.kind !== 'api-key') return connection.protocol
  const id = model.toLowerCase().split('/').at(-1)!
  if (isTeamoRouter(connection)) {
    if (id.startsWith('claude-')) return 'anthropic-messages'
    if (/^gpt-(?:6(?:[.-][12])?-(?:astra|sol|luna)|5(?:\.|-))/.test(id) && !id.startsWith('gpt-image-')) return 'openai-responses'
  }
  if (connection.provider === 'openai' && /^https:\/\/api\.openai\.com(?:\/|$)/.test(connection.baseURL)
    && /^gpt-6\.2-(?:astra|sol)(?:-\d{4}-\d{2}-\d{2})?$/.test(id)) return 'openai-responses'
  return connection.protocol
}
export const effectiveModelProtocol = (selection: Pick<ModelSelection, 'connection' | 'model' | 'apiProtocol' | 'capabilityModel'>): ModelApiProtocol =>
  selection.apiProtocol ?? resolveModelProtocol(selection.connection, selection.capabilityModel ?? selection.model)
