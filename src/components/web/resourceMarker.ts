/** Internal projection metadata: asset identity survives equal-content URLs. */
export function webResourceReferenceMarker(templates: Record<string, string>, bindings: Readonly<Record<string, string>>, resolve: (id: string) => string | undefined): string | undefined {
  const assets: Record<string, string> = {}, values: Record<string, string> = {}
  for (const [name, template] of Object.entries(templates)) {
    const tokens = template.match(/cw-resource:[a-zA-Z0-9_.-]+/g) ?? []
    if (!tokens.some(token => bindings[token])) continue
    for (const token of tokens) if (bindings[token]) assets[token] = bindings[token]
    values[name] = template.replace(/cw-resource:[a-zA-Z0-9_.-]+/g, token => resolve(bindings[token]) ?? token)
  }
  return Object.keys(values).length ? JSON.stringify({ templates: Object.fromEntries(Object.keys(values).map(name => [name, templates[name]])), assets, values }) : undefined
}
