import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import type { WebData } from '../../components/web/data'
import type { ComponentAsset, ComponentInstance } from '../../shared/contracts/component-platform/project'
import type { AssetMeta } from '../../shared/contracts/media-v1'

export function mediaAssetKind(asset: ComponentAsset): AssetMeta['kind'] | null {
  const mimeType = (asset.mimeType ?? 'application/octet-stream').toLowerCase()
  const filename = asset.filename ?? asset.path.split(/[\\/]/).at(-1) ?? asset.id
  const font = mimeType.startsWith('font/') || /^application\/(?:x-)?font/.test(mimeType)
    || mimeType === 'application/vnd.ms-fontobject' || /\.(?:woff2?|ttf|otf|eot)$/i.test(filename)
  return asset.kind ?? (mimeType.startsWith('image/') ? 'image' : mimeType.startsWith('video/') ? 'video' : mimeType.startsWith('audio/') ? 'audio' : font ? 'font' : null)
}

export interface ProgramMediaSource {
  instanceId: string
  reference: string
  assetId: string
  kind: 'audio' | 'video'
  label: string
}

/** One choice per resource in this program, even when multiple players share it. */
export function programMediaSources(instance: ComponentInstance, assets: Readonly<Record<string, ComponentAsset>>) {
  const data = instance.data as WebData
  const result = new Map<string, ProgramMediaSource>()
  if (typeof data?.html !== 'string' || (!data.resourceBindings && !instance.authoring?.resourceBindings)) return []
  for (const tag of scanHtmlSource(data.html).tokens) {
    if (tag.kind !== 'start-tag' || (tag.name !== 'video' && tag.name !== 'audio' && tag.name !== 'source')) continue
    const attribute = (name: string) => tag.attributes?.find(a => a.name === name)?.decodedValue?.trim()
    const reference = attribute('src')?.split(/[?#]/, 1)[0]
    if (!reference?.startsWith('cw-resource:') || result.has(reference)) continue
    const assetId = instance.authoring?.resourceBindings?.[reference] ?? data.resourceBindings?.[reference]
    const asset = assetId && assets[assetId]
    if (!asset) continue
    const kind = mediaAssetKind(asset)
    if (kind !== 'audio' && kind !== 'video') continue
    const title = attribute('aria-label') || attribute('title')
    const label = title && asset.filename && title !== asset.filename ? title + ' · ' + asset.filename
      : title || asset.filename || asset.path.split('/').at(-1) || asset.id
    result.set(reference, { instanceId: instance.id, reference, assetId, kind, label })
  }
  return [...result.values()]
}
