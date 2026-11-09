import type { ComponentCatalogTrust } from './componentCatalog'

/** Same app-root-relative resource path in source checkouts and packaged app.asar. */
export const BUILT_IN_COMPONENT_CATALOG_DIRECTORY = 'resources/built-in-components'

/** SHA-256 of the reviewed official catalog shipped with this editor build. */
export const BUILT_IN_COMPONENT_CATALOG_SHA256 =
  '325f93e6bcd890ff6cd9d661cde576d795042cac68a2c8d751d33a511616ed31'

export function trustForManagedCatalogDigest(digest: string): ComponentCatalogTrust {
  return digest.toLocaleLowerCase('en-US') === BUILT_IN_COMPONENT_CATALOG_SHA256
    ? 'built-in'
    : 'prompt'
}
