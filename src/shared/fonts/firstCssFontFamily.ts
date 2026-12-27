/** A quoted CSS family can contain a comma of its own. */
export function firstCssFontFamily(value: string): string {
  const match = value.trim().match(/^(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^,]+))/)
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').replace(/\\(["'\\])/g, '$1').trim()
}
