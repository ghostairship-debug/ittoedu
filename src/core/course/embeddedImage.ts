import type { ComponentInstance, CourseProjectV10 } from '../../shared/contracts/component-platform/project'

/** Pixel edits create a separate asset. Its retained original is an undo/restore
 * source, not the image that this placement is currently showing. */
export function imageSourceAssetId(project: CourseProjectV10, instance?: ComponentInstance): string | undefined {
  if (!instance) return
  const implementation = instance.implementationOverride ?? project.definitions[instance.definitionId]?.implementation
  if (implementation?.kind !== 'builtin' || implementation.key !== 'guoling.image') return
  const { data } = instance
  if (!data || typeof data !== 'object' || Array.isArray(data)) return
  const { assetId, originalAssetId } = data
  if (typeof assetId !== 'string' || assetId !== originalAssetId) return
  const asset = project.assets[assetId]
  if (asset?.kind === 'image' || asset?.mimeType?.startsWith('image/')) return assetId
}
