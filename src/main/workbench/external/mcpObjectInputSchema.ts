type Schema = Record<string, unknown>
type ObjectBranch = Schema & { properties: Schema }
const record = (value: unknown): value is Schema => !!value && typeof value === 'object' && !Array.isArray(value)

// A copied property keeps ordinary root JSON pointers valid because the original
// schema and $defs remain in place. URI scopes and dynamic references are not moved.
function relocatable(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(relocatable)
  if (!record(value)) return true
  return Object.entries(value).every(([key, child]) => !['$id', '$anchor', '$dynamicAnchor', '$dynamicRef', '$recursiveRef'].includes(key)
    && (key !== '$ref' || typeof child === 'string' && child.startsWith('#/')) && relocatable(child))
}

function objectBranches(value: unknown, root: Schema, active = new Set<string>()): ObjectBranch[] | null {
  if (!record(value)) return null
  // The object.insert descriptor shares nested unions through root JSON pointers.
  if (Object.keys(value).length === 1 && typeof value.$ref === 'string') {
    const match = /^#\/\$defs\/([^/]+)$/.exec(value.$ref)
    const name = match?.[1].replace(/~1/g, '/').replace(/~0/g, '~')
    const definitions = root.$defs
    if (!name || !record(definitions) || !Object.hasOwn(definitions, name) || active.has(name)) return null
    active.add(name)
    const branches = objectBranches(definitions[name], root, active)
    active.delete(name)
    return branches
  }
  if (value.type === 'object' && record(value.properties)) return [value as ObjectBranch]
  if ((value.type !== undefined && value.type !== 'object') || (value !== root && value.$id !== undefined)) return null
  const variants = value.oneOf ?? value.anyOf
  if (!Array.isArray(variants) || !variants.length) return null
  const branches: ObjectBranch[] = []
  for (const variant of variants) {
    const leaves = objectBranches(variant, root, active)
    if (!leaves) return null
    branches.push(...leaves)
  }
  return branches
}

/** Present object-union fields to MCP clients that index only root properties.
 * The original union remains authoritative; added constraints are redundant.
 * Ordinary schemas and unfamiliar union shapes are returned without mutation.
 */
export function mcpObjectInputSchema(schema: Schema): Schema {
  if (schema.properties !== undefined || schema.unevaluatedProperties !== undefined) return schema
  const branches = objectBranches(schema, schema)
  if (!branches) return schema
  const keys = [...new Set(branches.flatMap(branch => Object.keys(branch.properties)))]
  const properties: Schema = {}
  for (const key of keys) {
    // An open branch can accept any value for an undeclared field. Applying a
    // restrictive projected schema would then change the original acceptance set.
    if (branches.some(branch => !Object.hasOwn(branch.properties, key)
      && (branch.additionalProperties !== false || branch.patternProperties !== undefined))
      || branches.some(branch => ['$id', '$anchor', '$dynamicAnchor'].some(name => name in branch))) {
      properties[key] = {}; continue
    }
    const values = branches.filter(branch => Object.hasOwn(branch.properties, key)).map(branch => branch.properties[key])
    if (!values.every(relocatable)) { properties[key] = {}; continue }
    const distinct = [...new Map(values.map(value => [JSON.stringify(value), value])).values()]
    properties[key] = distinct.length === 1 ? distinct[0] : { anyOf: distinct }
  }
  const common = (Array.isArray(branches[0].required) ? branches[0].required : [])
    .filter((key): key is string => typeof key === 'string' && branches.every(branch => Array.isArray(branch.required) && branch.required.includes(key)))
  const required = [...new Set([...(Array.isArray(schema.required) ? schema.required : []), ...common])]
  return { ...schema, type: 'object', properties, ...(required.length ? { required } : {}) }
}

