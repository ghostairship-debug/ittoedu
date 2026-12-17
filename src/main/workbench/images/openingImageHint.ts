import type { ImageRoleAvailabilitySnapshot } from '../../../shared/workbench/toolPorts'

/** Configuration is not evidence that the provider has executed successfully. */
export function openingImageHint(roles?: ImageRoleAvailabilitySnapshot): string {
  if (!roles) return ''
  const names = (['generate', 'edit'] as const).filter(key => roles[key].status === 'configured').map(key => 'image.' + key)
  return names.length ? `已配置图片工具 ${names.join('、')}，按需展开。复用已有原图，交稿可直接引用返回的 htmlSource。` : ''
}
