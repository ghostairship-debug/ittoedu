type Appearance = 'light' | 'dark' | 'system'
const preferenceKey = 'guoling-workbench-appearance'

export function readAppearance(): Appearance {
  try {
    const saved = localStorage.getItem(preferenceKey)
    if (saved === 'dark' || saved === 'light') return saved
  } catch { /* A blocked storage area must not prevent startup. */ }
  return 'system'
}

export function applyAppearance(value: Appearance) {
  document.documentElement.dataset.appearance = value
}

export function saveAppearance(value: Appearance) {
  applyAppearance(value)
  try { localStorage.setItem(preferenceKey, value) } catch { /* Still usable for this window. */ }
}
