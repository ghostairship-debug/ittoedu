import { executionRoles, type ExecutionConnectionView, type ExecutionSettingsView } from '../../shared/workbench/executionSettings'
import type { ExecutionSettingsAPI } from '../../shared/workbench/executionSettingsDesktop'
import { supportsChatGPTOAuthImages } from '../../shared/workbench/images'

export function usageWindowLabel(seconds: number) {
  if (seconds === 604800) return '每周'
  if (seconds % 86400 === 0) return seconds / 86400 + ' 天'
  if (seconds % 3600 === 0) return seconds / 3600 + ' 小时'
  return seconds % 60 === 0 ? seconds / 60 + ' 分钟' : seconds + ' 秒'
}

export const remainingPercent = (used: number) => Number((100 - used).toFixed(2))
export const usageResetLabel = (seconds: number) => new Date(seconds * 1000).toLocaleString('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
}) + ' 重置'

export function chatGPTAccountLabel({ connection, accountEmail }: ExecutionConnectionView) {
  const id = connection.accountId
  const compact = id.replace(/[^a-zA-Z0-9]/g, '')
  if (accountEmail) return compact.length > 12 && !id.includes('@') ? `${accountEmail} · 尾号 ${compact.slice(-4)}` : accountEmail
  if (id.includes('@')) return id
  return `ChatGPT 账号 · ${compact.length > 12 ? `尾号 ${compact.slice(-4)}` : id}`
}

export function currentChatGPTAccount(settings: ExecutionSettingsView) {
  const id = settings.profile.roles.conversation?.connectionId
  return settings.connections.find(item => item.connection.id === id && supportsChatGPTOAuthImages(item.connection))
}

export function chatGPTAlternatives(settings: ExecutionSettingsView) {
  const current = currentChatGPTAccount(settings)
  if (!current) return []
  return settings.connections.filter(item => item.hasCredential && !item.revoked
    && supportsChatGPTOAuthImages(item.connection) && item.connection.id !== current.connection.id
    && item.connection.accountId !== current.connection.accountId)
}

/** Change the shared route in one profile write. Existing requests keep their frozen choices. */
export async function switchChatGPTAccount(api: ExecutionSettingsAPI, settings: ExecutionSettingsView, target: ExecutionConnectionView) {
  const from = currentChatGPTAccount(settings)?.connection.id
  const to = target.connection.id
  if (!from || !chatGPTAlternatives(settings).some(item => item.connection.id === to))
    throw new Error('请选择另一个已登录的 ChatGPT 账号。')
  const roles = { ...settings.profile.roles }
  for (const role of executionRoles) {
    const selection = roles[role]
    if (selection?.connectionId === from) roles[role] = { ...selection, connectionId: to }
  }
  await api.saveProfile({ roles, expectedRevision: settings.profile.revision })
  const updated = await api.read()
  if (updated.profile.roles.conversation?.connectionId !== to)
    throw new Error('主力账号在切换时发生变化，请重新查看当前配置。')
  return updated
}
