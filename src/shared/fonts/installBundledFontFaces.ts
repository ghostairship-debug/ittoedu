/**
 * Register the bundled `@font-face` rules on a document.
 *
 * The rules are injected rather than imported as a stylesheet because their
 * URLs only exist after the build has emitted the assets. Editor measurements
 * can only resolve the declared faces after these rules have been parsed.
 *
 * Pulls in the font assets through `bundledFontAssets` — renderer side only.
 */
import { BUNDLED_FONT_MANIFEST } from './bundledFontAssets'
import { buildBundledFontFaceCss } from './bundledFontFaceCss'

/** `id` of the injected style element, also its idempotence key. */
export const BUNDLED_FONT_STYLE_ELEMENT_ID = 'bundled-font-faces'

/** Inject the bundled `@font-face` rules once. Safe to call repeatedly. */
export function installBundledFontFaces(target: Document = document): void {
  if (target.getElementById(BUNDLED_FONT_STYLE_ELEMENT_ID)) return
  const style = target.createElement('style')
  style.id = BUNDLED_FONT_STYLE_ELEMENT_ID
  style.textContent = buildBundledFontFaceCss(BUNDLED_FONT_MANIFEST)
  target.head.append(style)
  // Faces declared in CSS join document.fonts once style has been resolved.
  void target.defaultView?.getComputedStyle(target.documentElement).fontFamily
}
