// URL parameters distinguish runtime modules but never belong to a filesystem path.
export function modulePathname(reference: string) {
  const encoded = reference.split(/[?#]/, 1)[0]!
  try { return decodeURIComponent(encoded) }
  catch { return encoded }
}

export const moduleFileExtensions = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.json', '.css', '/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.mjs', '/index.json']
