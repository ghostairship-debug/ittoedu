/** Parser documents use iframe slots, including siblings without a local source. */
export function childModuleDocumentPath(parent: string, slot: number): string {
  return parent ? `${parent}/${slot}` : String(slot)
}

// URL parameters distinguish runtime modules but never belong to a filesystem path.
export function modulePathname(reference: string) {
  const encoded = reference.split(/[?#]/, 1)[0]!
  try { return decodeURIComponent(encoded) }
  catch { return encoded }
}

export const moduleFileExtensions = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.json', '.css', '/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.mjs', '/index.json']

/** Keep extensionless relative imports in the same order as project capture. */
export function moduleSourceNames(path: string) {
  return /(?:^|\/)[^./]+$/.test(path) ? moduleFileExtensions.map(extension => path + extension) : [path]
}
