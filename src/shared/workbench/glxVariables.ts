export type VariableValue = string | boolean | number | null
export type Variable = { name: string; value: VariableValue }
export type VariableTest = Variable & { op: '=='|'!='|'>'|'>='|'<'|'<='|'exists' }

/** One transient store per reading. Also embedded verbatim in exported HTML. */
export function glxVariables(defaults: readonly Variable[] = []) {
  const values = new Map<string, VariableValue>()
  function reset() {
    values.clear()
    for (const { name, value } of defaults) values.set(name,value)
  }
  reset()
  function setVariable(name: string, value: VariableValue) {
    if (typeof name !== 'string' || !name.trim() || !(value === null || typeof value === 'string' ||
      typeof value === 'boolean' || Number.isFinite(value))) return false
    values.set(name,value)
    return true
  }
  function testVariable(name: string, op: VariableTest['op'], expected: VariableValue) {
    const value = values.get(name)
    if (op === 'exists') return values.has(name) === expected
    if (op === '==') return Object.is(value,expected)
    if (op === '!=') return !Object.is(value,expected)
    if (typeof value !== 'number' || typeof expected !== 'number') return false
    if (op === '>') return value > expected
    if (op === '>=') return value >= expected
    if (op === '<') return value < expected
    return op === '<=' && value <= expected
  }
  const api = {
    setVariable, testVariable,
    readVariable: (name: string) => values.get(name),
    clearVariable: (name: string) => values.delete(name),
    addVariable(name: string, amount: number) {
      const before = values.has(name) ? values.get(name) : 0
      return typeof before === 'number' && Number.isFinite(amount) && setVariable(name, before + amount)
    },
  }
  return { api, values, reset }
}
