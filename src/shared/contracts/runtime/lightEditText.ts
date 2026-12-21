/** Visible text as the host compares it: whitespace runs collapse to one space, ends trimmed. */
export function normalizeLightEditText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export interface LightEditTextOverride {
  /** Rendered text before the edit, in `normalizeLightEditText` form. */
  original: string
  /** Host-computed signature of where the text appears; absent means every occurrence. */
  region?: string
  /** Text shown instead of `original`. */
  text: string
}

/** Identity of a rule: one replacement per original text and region. */
export function lightEditOverrideKey(override: Pick<LightEditTextOverride, 'original' | 'region'>): string {
  return JSON.stringify([override.original, override.region ?? null])
}
