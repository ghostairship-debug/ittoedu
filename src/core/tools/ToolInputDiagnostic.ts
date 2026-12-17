import type { z } from 'zod'
import type { ModelToolCall, ToolResult } from '../../shared/workbench/tools'

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>((value, key) => value && typeof value === 'object' ? (value as Record<PropertyKey, unknown>)[key] : undefined, input)
}

/** Prefer errors in supplied fields over an unrelated union branch's missing fields. */
function localIssues(issues: readonly z.ZodIssue[], input: unknown, prefix: PropertyKey[] = []): z.ZodIssue[] {
  const cost = (issues: z.ZodIssue[]) => issues.reduce((sum, issue) => sum + (issue.code === 'unrecognized_keys' ? issue.keys.length * 2
    : valueAt(input, issue.path) === undefined ? 3
      // A mismatched literal helps distinguish union shapes. A supplied enum
      // error belongs to that shape and should beat an unrelated missing field.
      : issue.code === 'invalid_value' && issue.values.length === 1 ? 4 : 1), 0)
  return issues.flatMap(issue => {
    const path = [...prefix, ...issue.path]
    if (issue.code !== 'invalid_union' || !issue.errors.length) return [{ ...issue, path }]
    // An explicit batch is a shape choice, independent of how many children fail.
    // Comparing its total error cost with a scalar call invents a missing path.
    const value = valueAt(input, path)
    const choice = value && typeof value === 'object'
      ? (path.at(-1) === 'content' ? ['edits', 'field'] : ['operations', 'edits']).find(key => Object.hasOwn(value, key)) : undefined
    const explicit = choice ? issue.errors.filter(branch => branch.some(item => item.path[0] === choice)) : []
    const branches = (explicit.length ? explicit : issue.errors).map(branch => localIssues(branch, input, path))
    return branches.reduce((nearest, branch) => cost(branch) < cost(nearest) ? branch : nearest)
  })
}

export interface ToolInputDiagnosticContext {
  phase?: string
  /** The public field enclosing a domain parser's input. */
  inputFieldPrefix?: string | readonly PropertyKey[]
  /** Rename normalized domain paths back to public input paths, longest prefix first. */
  inputFieldMap?: Readonly<Record<string, string>>
}

/** A bounded set of related contract errors, tied to one original operation. */
export function compactToolInputError(error: z.ZodError, call?: Pick<ModelToolCall, 'name' | 'input'>,
  context: ToolInputDiagnosticContext = {}): Extract<ToolResult, { kind: 'error' }> {
  const issues = localIssues(error.issues, error.issues[0]?.path[0] === 'input' ? call : call?.input)
  const normalize = (path: readonly PropertyKey[]) => path[0] === 'input' ? path.slice(1) : [...path]
  const issue = issues[0]
  const issuePath = normalize(issue?.path ?? [])
  const operationIndex = issuePath[0] === 'operations' && typeof issuePath[1] === 'number' ? issuePath[1] : undefined
  const root = call?.input && typeof call.input === 'object' ? call.input as Record<string, unknown> : undefined
  const operation = operationIndex !== undefined && Array.isArray(root?.operations) ? root.operations[operationIndex] as Record<string, unknown> | undefined : call
  const input = operation?.input && typeof operation.input === 'object' ? operation.input as Record<string, unknown>
    : operationIndex !== undefined ? operation as Record<string, unknown> | undefined : root
  const tool = typeof operation?.name === 'string' ? operation.name : call?.name
  const target = typeof input?.target === 'string' ? input.target : typeof input?.path === 'string' ? input.path : undefined
  const publicField = (path: readonly PropertyKey[]) => {
    const fieldPath = operationIndex === undefined ? normalize(path) : normalize(path).slice(2)
    if (fieldPath[0] === 'input') fieldPath.shift()
    const field = fieldPath.map(String).join('.')
    const mapped = Object.entries(context.inputFieldMap ?? {}).sort(([a], [b]) => b.length - a.length)
      .find(([key]) => field === key || field.startsWith(`${key}.`))
    if (mapped) return mapped[1] + field.slice(mapped[0].length)
    const prefix = typeof context.inputFieldPrefix === 'string' ? context.inputFieldPrefix
      : context.inputFieldPrefix?.map(String).join('.')
    return [prefix, field].filter(Boolean).join('.') || 'input'
  }
  const related = issues.filter(item => {
    const path = normalize(item.path)
    return operationIndex === undefined ? path[0] !== 'operations' : path[0] === 'operations' && path[1] === operationIndex
  }).flatMap(item => (item.code === 'unrecognized_keys' ? item.keys : [undefined]).map(key => ({
    inputField: publicField(key === undefined ? item.path : [...item.path, key]), expected: item.message,
  }))).slice(0, 6)
  const field = related[0]?.inputField ?? publicField(issuePath)
  const expected = related[0]?.expected ?? '参数需符合工具支持的形状'
  // Missing Office object identity is an actual observation gap. A supplied
  // invalid value or unsupported field is repaired from its contract, not a reread.
  const read = tool?.startsWith('office.') && typeof input?.path === 'string'
    && valueAt(input, field.split('.')) === undefined && /(?:^|\.)(?:slide|sheet|address|range)$/.test(field)
    ? { name: 'office.inspect', input: { path: input.path } } : undefined
  const project = input?.project ?? root?.project
  const titleExample = tool === 'project.apply' && operationIndex !== undefined && input?.intent === 'surface.title'
    && typeof input.path === 'string' && typeof input.title === 'string'
    ? { name: 'project.apply', input: { ...(typeof project === 'string' ? { project } : {}),
      path: input.path, intent: 'surface.title', title: input.title } } : undefined
  const example = tool === 'project.apply' && operationIndex !== undefined && input?.intent === 'surface.add'
    ? { name: 'project.apply', input: { ...(typeof project === 'string' ? { project } : {}), path: 'pages', intent: 'surface.add',
      ...(Array.isArray(input.pages) ? { pages: input.pages } : { kind: input.kind ?? 'slide' }) } } : titleExample
  const inputChanges = tool === 'project.apply' && field === 'intent' && input?.intent === 'edits' && Array.isArray(input.edits)
    ? { intent: 'content' } : undefined
  const shapeAppearance = tool === 'object.insert' && input?.kind === 'shape' && field.startsWith('appearance.')
  const next = inputChanges ? '保留原path和edits，只将intent改为content或省略；无需改为完整content，也无需重读已确认内容。'
    : titleExample ? '页面改名单独使用顶层 project.apply，保留原 path 和 title；operations 只修改已有内容路径，不接收 surface.title。无需重新读取已确认目标。'
    : example ? '批量新页使用顶层 path:pages、intent:surface.add 与 pages；operations 只修改已有内容路径。'
    : shapeAppearance ? '图形外观使用 fillColor、borderColor、borderWidth 等专业字段。修正此项指出的字段，沿用已确认目标和其余内容。'
    : '按公开字段合同修正本项输入；已确认的目标和内容无需重新读取。'
  const label = `${operationIndex === undefined ? '' : `operations[${operationIndex}] `}${tool ?? '工具'}`
  return { kind: 'error', code: 'invalid-input',
    message: `${label}${target ? ` target=${target}` : ''} ${field}: ${expected}；${read ? `局部读取 ${read.name} ${JSON.stringify(read.input)}` : next}`,
    data: { ...(tool ? { tool } : {}), ...(operationIndex === undefined ? {} : { operationIndex, commit: 'not_committed' }), ...(target ? { target } : {}),
      ...(typeof input?.path === 'string' ? { path: input.path } : {}), field, inputField: field, phase: context.phase ?? 'admission', expected,
      diagnostics: related, ...(read ? { read } : {}), repair: { kind: read ? 'observation' : 'input', next,
        ...(inputChanges ? { inputChanges } : {}), ...(example ? { example } : {}) } } }
}
