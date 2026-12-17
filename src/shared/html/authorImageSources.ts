/** Translate a resource URL, never an occurrence. The author record's DOM
 * path and scope still have to match at runtime. Equal bytes in two source
 * files cannot identify either one after their URLs have been deduplicated. */
export function authorImageSources() {
  const files = new Map<string, string | null>()
  const tokens = new Map<string, string>()
  return {
    add(path: string, digest: string) {
      const token = 'cw-resource:' + digest
      const previous = files.get(token)
      files.set(token, previous === undefined || previous === path ? path : null)
      tokens.set(path, token)
    },
    path(token: string) {
      const hash = token.indexOf('#')
      if (hash < 0) return files.get(token)
      const file = files.get(token.slice(0, hash))
      return file && file + token.slice(hash)
    },
    token(path: string) {
      const token = tokens.get(path)
      return token && files.get(token) === null ? null : token
    },
  }
}
