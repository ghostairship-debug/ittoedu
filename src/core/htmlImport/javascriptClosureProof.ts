import { changesMetaUrl } from '../../shared/html/modules/moduleMetadata'
import { children, propertyName, recognizeReact1927, type JsNode } from './frameworks/react1927'
import type { RemoteReference } from './types'

type Usage = RemoteReference['usage']
export const isHtmlDirectoryImage = (name: string) => /\.(?:png|jpe?g|gif|webp|svg|ico|bmp|avif|apng)$/i.test(name)
type Scope = { parent?: Scope; functionScope: boolean; bindings: Map<string, Binding> }
type Binding = { declaration: JsNode; initial?: JsNode; scope: Scope; duplicate: boolean; references?: JsNode[] }
type Value = { kind: 'string'; node: JsNode } | { kind: 'object'; fields: Map<string, Value> } | { kind: 'union'; values: Value[] } | { kind: 'non-resource' } | { kind: 'unknown' }
export type ClosureProof = { kind: 'proven-state' } | { kind: 'proven-resource'; literals: JsNode[] } | { kind: 'unknown' }
export const LOCAL_MEDIA_RESOLVER_PREFIX = '__cwLocalMedia'
export interface JavaScriptClosureProof {
  /** One preorder for all phases; indexing does not copy or rewrite source. */
  nodes: readonly JsNode[]
  /** Whole-script names used by resource rewriting, alongside lexical scope facts. */
  names: { declarations: Map<string, number>; ambiguous: Set<string>; resolverNames: Set<string>;
    mutableMetaUrl: boolean; mediaDeclarators: JsNode[] }
  parentOf(node: JsNode): JsNode | undefined
  inInert(node: JsNode): boolean
  /** Literal record fields and host-element children not consulted by any
   * resource consumer. Call only after visiting all consumers. */
  unusedDisplayText(): JsNode[]
  internalSink(node: JsNode): ClosureProof
  /** Reuse the same finite CSS value proof for ordinary DOM setters and React props. */
  cssInput(node: JsNode): ClosureProof
  urlInput(node: JsNode): ClosureProof
  localUrlPrefix(node: JsNode): string | undefined
  imageSources: Map<JsNode, { reference: string } | { directory: string }>
  mediaSources: Map<JsNode, string | string[]>
  /** A document lookup proves a DOM receiver, but not its element type. */
  domSources: Map<JsNode, string | string[]>
  auditedNode(node: JsNode): boolean
  styleReceiver(node: JsNode): boolean
  dataReceiver(node: JsNode): boolean
  forwardsFetch(node: JsNode): boolean
  memberName(node: JsNode): string | undefined
  capabilityErrors: JsNode[]
  /** fetch/Worker/... 等"做网络副作用而不是闭包破坏"的调用点;以 warning 报告而非否决导入。 */
  networkCalls: JsNode[]
  embeddedInputs: Array<{ value: JsNode; path: string[]; name: string; kind: 'css' | 'html'; proof: ClosureProof }>
  resourceInputs: Array<{ value: JsNode; name: string; usage: Usage; proof: ClosureProof }>
  exclusiveDefinitions: Array<{ value: JsNode; name: string; usage: Usage }>
  deadDefinitions: JsNode[]
  definitionBackedUses: Set<JsNode>
  frameworkError: boolean
}
const UNKNOWN: Value = { kind: 'unknown' }
const UNKNOWN_PROOF: ClosureProof = { kind: 'unknown' }
const RESOURCE_FIELDS = new Set(['src', 'srcSet', 'srcset', 'href', 'xlinkHref', 'poster', 'data', 'action', 'formAction'])
export const CSS_RESOURCE_PROPERTIES = new Set(['fill', 'stroke', 'filter', 'clipPath', 'clip-path', 'mask', 'cursor', 'markerStart', 'marker-start', 'markerMid', 'marker-mid', 'markerEnd', 'marker-end'])
/** These declarations cannot load a URL, even when their value is computed. */
const NON_RESOURCE_STYLES = new Set(('opacity transform transformOrigin translate rotate scale display visibility position top right bottom left inset width height minWidth minHeight maxWidth maxHeight margin marginTop marginRight marginBottom marginLeft padding paddingTop paddingRight paddingBottom paddingLeft gap rowGap columnGap zIndex color backgroundColor fontSize fontFamily fontWeight fontStyle lineHeight letterSpacing wordSpacing textAlign whiteSpace overflow overflowX overflowY borderWidth borderStyle borderColor borderRadius flex flexGrow flexShrink flexBasis flexDirection flexWrap alignItems alignSelf justifyContent gridTemplateColumns gridTemplateRows order pointerEvents transition transitionProperty transitionDuration transitionDelay animation animationName animationDuration animationDelay').split(' '))
export const nonResourceStyle = (name: string | null | undefined): boolean => !!name && NON_RESOURCE_STYLES.has(name.replace(/-([a-z])/g, (_, char: string) => char.toUpperCase()))
const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])
const keyOf = (node: JsNode): string | undefined => node.type === 'Identifier' ? String(node.name)
  : node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number') ? String(node.value) : undefined
const unwrap = (node: JsNode): JsNode => node.type === 'SequenceExpression' ? (node.expressions as JsNode[]).at(-1)! : node

// The private parser tree belongs to this analysis. Symbols keep lexical
// links out of ESTree field enumeration, JSON and framework fingerprints.
const owner = Symbol('parent'), resolved = Symbol('binding'), reference = Symbol('reference')
type IndexedNode = JsNode & { [owner]?: JsNode; [resolved]?: Binding; [reference]?: boolean }
const parentOf = (node: IndexedNode) => node[owner]
const bindingOf = (node: IndexedNode) => node[resolved]
const isReference = (node: IndexedNode) => node[reference] === true

/** One lexical index for both image-result sources and resource closure. */
export function indexJavaScriptReferences(root: JsNode, inertCalls: Set<JsNode> = new Set(), acornSource?: string) {
  const program: Scope = { functionScope: true, bindings: new Map() }
  const importSpecifiers = new Set(['ImportSpecifier', 'ImportDefaultSpecifier', 'ImportNamespaceSpecifier'])
  const blockScopes = new Set(['BlockStatement', 'CatchClause', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'SwitchStatement'])
  const allNodes: JsNode[] = [], calls: JsNode[] = [], writes: JsNode[] = [], properties: JsNode[] = []
  const identifiers: IndexedNode[] = [], scopes: Scope[] = []
  const mutationSites: JsNode[] = []
  const inertNodes = new Set<JsNode>()
  const inInert = (node: JsNode) => inertNodes.size !== 0 && inertNodes.has(node)
  const declarations = new Map<string, number>(), ambiguous = new Set<string>(), resolverNames = new Set<string>()
  const mediaDeclarators: JsNode[] = []
  let mutableMetaUrl = false
  // The URL rewriter needs conservative script-wide name counts as well as
  // lexical bindings. Share this one destructuring walk. A write, parameter
  // or catch binding makes a name ambiguous even in a nested scope.
  const bind = (id: JsNode | undefined, declaration: JsNode, scope?: Scope, initial?: JsNode) => {
    if (!id) return
    if (id.type !== 'Identifier') {
      if (id.type === 'ArrayPattern') for (const child of id.elements as Array<JsNode | null>) { if (child) bind(child, declaration, scope) }
      if (id.type === 'ObjectPattern') for (const prop of id.properties as JsNode[]) bind((prop.type === 'RestElement' ? prop.argument : prop.value) as JsNode, declaration, scope)
      if (id.type === 'AssignmentPattern') bind(id.left as JsNode, declaration, scope)
      if (id.type === 'RestElement') bind(id.argument as JsNode, declaration, scope)
      return
    }
    const name = String(id.name)
    if (declaration.type === 'VariableDeclarator' || declaration.type === 'FunctionDeclaration' ||
        declaration.type === 'FunctionExpression' || declaration.type === 'ClassDeclaration' ||
        declaration.type === 'ClassExpression' || importSpecifiers.has(declaration.type))
      declarations.set(name, (declarations.get(name) ?? 0) + 1)
    else ambiguous.add(name)
    if (!scope) return
    const previous = scope.bindings.get(name)
    if (previous) previous.duplicate = true
    else scope.bindings.set(name, { declaration, initial, scope, duplicate: false })
  }
  const trackMetaUrl = root.sourceType !== 'script'
  const hasDefault = (entry: JsNode): boolean => entry.type === 'AssignmentPattern' || children(entry).some(hasDefault)
  const index = (node: IndexedNode, scope: Scope, parent?: JsNode, inert = false) => {
    node[owner] = parent
    allNodes.push(node)
    if (trackMetaUrl) mutableMetaUrl ||= changesMetaUrl(node)
    if (inertCalls.size && inertCalls.has(node)) inert = true
    if (inert) inertNodes.add(node)
    const type = node.type
    if (type === 'Identifier') {
      identifiers.push(node)
      scopes.push(scope)
      const name = String(node.name)
      if (name.startsWith(LOCAL_MEDIA_RESOLVER_PREFIX)) resolverNames.add(name)
    } else if (type === 'CallExpression') calls.push(node)
    else if (type === 'AssignmentExpression' || type === 'UpdateExpression') {
      bind((node.left ?? node.argument) as JsNode, node)
      mutationSites.push(node)
      if (type === 'AssignmentExpression') writes.push(node)
    }
    // Handle Acorn's fixed child fields before testing for scope boundaries.
    // Other syntax (including typed identifiers) uses the full field walk.
    if (acornSource !== undefined) switch (type) {
      case 'Identifier': case 'Literal': case 'PrivateIdentifier': case 'ThisExpression': case 'TemplateElement':
        return
      case 'MemberExpression':
        index(node.object as JsNode, scope, node, inert)
        index(node.property as JsNode, scope, node, inert)
        return
      case 'AssignmentExpression': case 'BinaryExpression': case 'LogicalExpression':
        index(node.left as JsNode, scope, node, inert)
        index(node.right as JsNode, scope, node, inert)
        return
      case 'CallExpression': case 'NewExpression':
        index(node.callee as JsNode, scope, node, inert)
        for (const argument of node.arguments as JsNode[]) index(argument, scope, node, inert)
        return
    }
    if (type === 'Property') properties.push(node)
    if ((type === 'FunctionDeclaration' || type === 'ClassDeclaration') && node.id) bind(node.id as JsNode, node, scope)
    if (importSpecifiers.has(type)) bind(node.local as JsNode, node, scope)
    if (FUNCTIONS.has(type)) {
      const paramScope: Scope = { parent: scope, functionScope: true, bindings: new Map() }
      const params = node.params as JsNode[]
      for (const param of params) bind(param, param, paramScope)
      if (type === 'FunctionExpression' && node.id) bind(node.id as JsNode, node, paramScope)
      const bodyScope: Scope = params.some(hasDefault) ? { parent: paramScope, functionScope: true, bindings: new Map() } : paramScope
      for (const child of children(node)) {
        index(child, params.includes(child) || child === node.id ? paramScope : bodyScope, node, inert)
      }
      return
    } else if (type === 'ClassExpression' && node.id) {
      // A named class expression only shadows the outer name inside the class.
      scope = { parent: scope, functionScope: false, bindings: new Map() }
      bind(node.id as JsNode, node, scope)
    } else if (type === 'StaticBlock') {
      // Even var declarations stay local to a class static block.
      scope = { parent: scope, functionScope: true, bindings: new Map() }
    } else if (blockScopes.has(type)) {
      scope = { parent: scope, functionScope: false, bindings: new Map() }
      if (type === 'CatchClause' && node.param) bind(node.param as JsNode, node, scope)
    }
    if (type === 'VariableDeclarator') {
      writes.push(node)
      mediaDeclarators.push(node)
      let owner = scope
      if (parent?.kind === 'var') while (!owner.functionScope && owner.parent) owner = owner.parent
      bind(node.id as JsNode, node, owner, node.init as JsNode | undefined)
    }
    // Walk only own ESTree fields. No child array per node and no second
    // recursive walk to reconstruct the same order.
    for (const key in node) {
      const value = node[key]
      if (!value || typeof value !== 'object' || !Object.hasOwn(node, key)) continue
      if (Array.isArray(value)) {
        for (const child of value) if (child && typeof child.type === 'string') index(child, scope, node, inert)
      } else if (typeof (value as JsNode).type === 'string') {
        // The discriminant runs before entering the scope shared by the cases.
        index(value as JsNode, node.type === 'SwitchStatement' && key === 'discriminant' ? scope.parent! : scope, node, inert)
      }
    }
  }
  index(root, program)
  const topStatement = (node: JsNode): JsNode => {
    let current = node
    while (parentOf(current) && parentOf(current) !== root) current = parentOf(current)!
    return current
  }
  const referenceKind = (node: JsNode): boolean => {
    const parent = parentOf(node)
    if (!parent) return false
    if (parent.type === 'MemberExpression') return parent.property !== node || !!parent.computed
    let pattern = node, owner = parent
    while (['ArrayPattern', 'ObjectPattern', 'RestElement', 'AssignmentPattern', 'Property'].includes(owner.type)) {
      if (owner.type === 'Property' && parentOf(owner)?.type !== 'ObjectPattern') break
      if (owner.type === 'AssignmentPattern' && owner.right === pattern) break
      pattern = owner
      const next = parentOf(pattern)
      if (!next) break
      owner = next
    }
    if ((owner.type === 'VariableDeclarator' && owner.id === pattern) || (FUNCTIONS.has(owner.type) && (owner.params as JsNode[]).includes(pattern)) || (owner.type === 'CatchClause' && owner.param === pattern)) return false
    if ((parent.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand)
      || ((parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && parent.key === node && !parent.computed)
      || ((parent.type === 'ClassDeclaration' || parent.type === 'ClassExpression') && parent.id === node)
      || importSpecifiers.has(parent.type)
      || (parent.type === 'VariableDeclarator' && parent.id === node)
      || (FUNCTIONS.has(parent.type) && (parent.id === node || (parent.params as JsNode[]).includes(node)))) return false
    return true
  }
  // Resolve only after all declarations, including hoisted and shadowing
  // bindings, have been seen. Subsequent passes use direct indexed facts.
  for (let i = 0; i < identifiers.length; i++) {
    const node = identifiers[i], name = String(node.name)
    let binding: Binding | undefined
    for (let scope: Scope | undefined = scopes[i]; scope; scope = scope.parent) {
      binding = scope.bindings.get(name)
      if (binding) break
    }
    node[resolved] = binding
    node[reference] = referenceKind(node)
    if (!node[reference]) continue
    if (!binding) continue
    if (binding.references) binding.references.push(node)
    else binding.references = [node]
  }
  const referencesOf = (binding: Binding): readonly JsNode[] => binding.references ?? []
  return { program, parents: { get: parentOf }, bindingOf, topStatement, isReference, allNodes, referencesOf,
    calls, writes, mutationSites, properties, inInert, names: { declarations, ambiguous, resolverNames, mutableMetaUrl, mediaDeclarators } }
}

export function analyzeJavaScriptClosure(root: JsNode, inertCalls: Set<JsNode> = new Set(), acornSource?: string): JavaScriptClosureProof {
  const { program, topStatement, allNodes, referencesOf, calls, writes, mutationSites, properties, inInert, names } =
    indexJavaScriptReferences(root, inertCalls, acornSource)
  const audited = recognizeReact1927(root, acornSource)
  const libraryBindings = new Set<Binding>()
  if (audited) for (const declaration of audited.declarations.values()) {
    const binding = bindingOf(declaration.id as JsNode)
    if (binding) libraryBindings.add(binding)
  }
  const inLibrary = (node: JsNode) => !!audited?.contains(node)
  const callForMember = (node: JsNode): JsNode | undefined => {
    let parent = parentOf(node)
    if (parent?.type === 'SequenceExpression' && (parent.expressions as JsNode[]).at(-1) === node) parent = parentOf(parent)
    return parent?.type === 'CallExpression' && unwrap(parent.callee as JsNode) === node ? parent : undefined
  }
  const isReactEntry = (call: JsNode): boolean => {
    if (call.type !== 'CallExpression') return false
    const callee = unwrap(call.callee as JsNode)
    return callee.type === 'MemberExpression' && ['jsx', 'jsxs', 'createElement', 'cloneElement'].includes(propertyName(callee) ?? '')
      && libraryBindings.has(bindingOf(callee.object as JsNode)!)
  }
  let frameworkError = false
  if (audited) {
    const globals = new Set(allNodes.filter(node => inLibrary(node) && isReference(node) && !bindingOf(node)).map(node => String(node.name)))
    const globalRoot = (node: JsNode): string | undefined => node.type === 'MemberExpression' ? globalRoot(node.object as JsNode)
      : node.type === 'Identifier' && !bindingOf(node) && globals.has(String(node.name)) ? String(node.name) : undefined
    for (const binding of libraryBindings) if (binding.duplicate) frameworkError = true
    for (const node of allNodes) {
      if (!inLibrary(node)) {
        if ((node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') && globalRoot((node.left ?? node.argument) as JsNode)) frameworkError = true
        if (node.type === 'MemberExpression' && propertyName(node) === 'prototype' && globalRoot(node)) frameworkError = true
      }
      if (!isReference(node)) continue
      const resolved = bindingOf(node)
      if (inLibrary(node)) {
        if (resolved?.scope === program && !libraryBindings.has(resolved)) frameworkError = true
        continue
      }
      if (!libraryBindings.has(resolved!)) continue
      const parent = parentOf(node)!
      if (parent.type === 'MemberExpression' && parent.object === node) {
        const name = propertyName(parent), call = callForMember(parent)
        if (call && name && (['jsx', 'jsxs', 'createElement', 'cloneElement', 'createRoot'].includes(name) || /^use[A-Z]/.test(name))) continue
        const use = parentOf(parent)
        if (name === 'StrictMode' && use?.type === 'CallExpression' && isReactEntry(use) && (use.arguments as JsNode[])[0] === parent) continue
      }
      if (parent.type === 'CallExpression' && isReactEntry(parent) && (parent.arguments as JsNode[])[0] === node) continue
      frameworkError = true
    }
  }
  const assignments = new Map<Binding, JsNode[]>(), mutations = new Set<Binding>(), escaped = new Map<Binding, boolean>()
  const memberArguments = new Set<Binding>()
  const objectAssigns = new Map<Binding, JsNode[]>()
  const rootBinding = (node: JsNode): Binding | undefined => node.type === 'MemberExpression' ? rootBinding(node.object as JsNode) : bindingOf(node)
  const objectMethod = (node: JsNode): string | undefined => {
    const callee = node.callee as JsNode | undefined
    return node.type === 'CallExpression' && callee?.type === 'MemberExpression'
      && (callee.object as JsNode).type === 'Identifier' && (callee.object as JsNode).name === 'Object' && !bindingOf(callee.object as JsNode)
      ? propertyName(callee) : undefined
  }
  const isObjectAssign = (node: JsNode) => objectMethod(node) === 'assign'
  for (const node of mutationSites) {
    if (inLibrary(node)) continue
    const left = (node.left ?? node.argument) as JsNode, binding = rootBinding(left)
    if (!binding) continue
    if (left.type === 'Identifier' && node.type === 'AssignmentExpression' && node.operator === '=')
      assignments.set(binding, [...(assignments.get(binding) ?? []), node])
    else mutations.add(binding)
  }
  for (const node of calls) {
    if (inLibrary(node)) continue
    const args = node.arguments as JsNode[]
    const callee = unwrap(node.callee as JsNode)
    if (callee.type === 'MemberExpression') {
      const receiver = rootBinding(callee.object as JsNode)
      if (receiver && !libraryBindings.has(receiver)) escaped.set(receiver, true)
    }
    for (const argument of args) {
      const binding = rootBinding(argument)
      if (!binding) continue
      if (args[0] === argument && isObjectAssign(node)) objectAssigns.set(binding, [...(objectAssigns.get(binding) ?? []), node])
      else if (argument.type === 'MemberExpression') memberArguments.add(binding)
      else escaped.set(binding, true)
    }
  }
  // Only finite objects depend on the lexical escape proof. Inspect their
  // indexed references on demand, retaining the call-site facts above.
  const escapes = (binding: Binding): boolean => {
    const known = escaped.get(binding)
    if (known !== undefined) return known
    for (const node of referencesOf(binding)) {
      if (inLibrary(node)) continue
      const parent = parentOf(node)!
      if ((parent.type === 'MemberExpression' && parent.object === node)
        || (parent.type === 'AssignmentExpression' && parent.left === node)
        || (isObjectAssign(parent) && (parent.arguments as JsNode[])[0] === node)) continue
      const container = parentOf(parent), call = container ? parentOf(container) : undefined
      if (parent.type === 'Property' && parent.value === node && ['style', 'dangerouslySetInnerHTML'].includes(keyOf(parent.key as JsNode) ?? '')
        && container?.type === 'ObjectExpression' && call && isReactEntry(call) && (call.arguments as JsNode[])[1] === container) continue
      escaped.set(binding, true)
      return true
    }
    escaped.set(binding, false)
    return false
  }
  // Overwriting a table is only ordered when the entire application bootstrap is
  // declarative and ends in its one render call. Otherwise all writes are unknown.
  const inertInitializer = (node: JsNode): boolean => {
    if (['Literal', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)) return true
    if (node.type === 'TemplateLiteral') return (node.expressions as JsNode[]).length === 0
    if (node.type === 'ArrayExpression') return (node.elements as Array<JsNode | null>).every(item => !item || inertInitializer(item))
    if (node.type === 'ObjectExpression') return (node.properties as JsNode[]).every(item => item.type === 'Property' && !item.computed && item.kind === 'init' && inertInitializer(item.value as JsNode))
    return false
  }
  const statements = root.body as JsNode[], last = statements.at(-1)
  const render = last?.type === 'ExpressionStatement' ? last.expression as JsNode : undefined
  const renderCallee = render?.type === 'CallExpression' ? render.callee as JsNode : undefined
  const createRoot = renderCallee?.type === 'MemberExpression' && propertyName(renderCallee) === 'render' ? renderCallee.object as JsNode : undefined
  const rootFactory = createRoot?.type === 'CallExpression' ? unwrap(createRoot.callee as JsNode) : undefined
  const mountedEntry = render?.type === 'CallExpression' ? (render.arguments as JsNode[])[0] : undefined
  let orderedBootstrap = !!audited && !!rootFactory && propertyName(rootFactory) === 'createRoot'
    && libraryBindings.has(bindingOf(rootFactory.object as JsNode)!) && !!mountedEntry && isReactEntry(mountedEntry)
  for (const statement of statements.slice(0, -1)) {
    if (statement.type === 'FunctionDeclaration') continue
    if (statement.type === 'VariableDeclaration' && (statement.declarations as JsNode[]).every(node => inLibrary(node) || (!!node.init && inertInitializer(node.init as JsNode)))) continue
    const expression = statement.type === 'ExpressionStatement' ? statement.expression as JsNode : undefined
    if (expression?.type === 'AssignmentExpression' && expression.operator === '=' && (expression.left as JsNode).type === 'Identifier' && inertInitializer(expression.right as JsNode)) continue
    if (expression && isObjectAssign(expression) && (expression.arguments as JsNode[]).slice(1).every(inertInitializer)) continue
    // The already audited modulepreload IIFE performs no application calls.
    if (expression && inertCalls.has(expression)) continue
    orderedBootstrap = false
  }
  const numeric = (node: JsNode): boolean => {
    if (node.type === 'Literal') return typeof node.value === 'number'
    if (node.type === 'UnaryExpression') return ['+', '-', '~'].includes(String(node.operator))
    if (node.type === 'BinaryExpression') return ['-', '*', '/', '%', '**', '|', '&', '^', '<<', '>>', '>>>'].includes(String(node.operator))
      || (node.operator === '+' && numeric(node.left as JsNode) && numeric(node.right as JsNode))
    return false
  }
  const evaluated = new WeakSet<JsNode>()
  const evaluate = (node: JsNode, seen = new Set<Binding>(), budget = 64): Value => {
    if (budget <= 0) return UNKNOWN
    if (node.type === 'Literal' || node.type === 'TemplateLiteral') evaluated.add(node)
    if (numeric(node) || (node.type === 'Literal' && (node.value === null || typeof node.value === 'boolean'))) return { kind: 'non-resource' }
    if (node.type === 'TemplateLiteral' && (node.expressions as JsNode[]).length > 0
      && (node.expressions as JsNode[]).every(numeric)
      && (node.quasis as Array<{ value: { cooked: string | null } }>).every(part => part.value.cooked !== null && /^[\s\d.%+a-zA-Z-]*$/.test(part.value.cooked))) return { kind: 'non-resource' }
    if (node.type === 'Literal' && typeof node.value === 'string') return { kind: 'string', node }
    if (node.type === 'TemplateLiteral' && (node.expressions as JsNode[]).length === 0) return { kind: 'string', node }
    if (node.type === 'ConditionalExpression') return { kind: 'union', values: [evaluate(node.consequent as JsNode, seen, budget - 1), evaluate(node.alternate as JsNode, seen, budget - 1)] }
    if (node.type === 'ObjectExpression') {
      const fields = new Map<string, Value>()
      for (const property of node.properties as JsNode[]) {
        const key = property.type === 'Property' && !property.computed && property.kind === 'init' ? keyOf(property.key as JsNode) : undefined
        if (key === undefined) return UNKNOWN
        fields.set(key, evaluate(property.value as JsNode, seen, budget - 1))
      }
      return { kind: 'object', fields }
    }
    if (node.type === 'ArrayExpression') {
      const fields = new Map<string, Value>()
      for (const [index, element] of (node.elements as Array<JsNode | null>).entries()) {
        if (!element || element.type === 'SpreadElement') return UNKNOWN
        fields.set(String(index), evaluate(element, seen, budget - 1))
      }
      return { kind: 'object', fields }
    }
    if (node.type === 'Identifier') {
      const binding = bindingOf(node)
      if (!binding || binding.duplicate || !binding.initial || seen.has(binding) || mutations.has(binding)) return UNKNOWN
      const next = new Set(seen).add(binding)
      let result = evaluate(binding.initial, next, budget - 1)
      const writes = [...(assignments.get(binding) ?? []), ...(objectAssigns.get(binding) ?? [])].sort((a, b) => a.start - b.start)
      if (writes.length) {
        if (!orderedBootstrap || binding.scope !== program || writes.some(write => topStatement(write).type !== 'ExpressionStatement' || (topStatement(write).expression as JsNode) !== write || write.start >= last!.start)) return UNKNOWN
        for (const write of writes) {
          if (write.type === 'AssignmentExpression') result = evaluate(write.right as JsNode, next, budget - 1)
          else {
            if (result.kind !== 'object') return UNKNOWN
            for (const source of (write.arguments as JsNode[]).slice(1)) {
              const value = evaluate(source, next, budget - 1)
              if (value.kind !== 'object') return UNKNOWN
              result = { kind: 'object', fields: new Map([...result.fields, ...value.fields]) }
            }
          }
        }
      }
      // Passing notes[i] to setAttribute cannot expose the table when all
      // its members are strings. Passing the table itself still invalidates it.
      if (result.kind === 'object' && (escapes(binding) || memberArguments.has(binding) &&
        [...result.fields.values()].some(field => field.kind !== 'string'))) return UNKNOWN
      return result
    }
    if (node.type === 'MemberExpression') {
      const object = evaluate(node.object as JsNode, seen, budget - 1)
      if (object.kind !== 'object') return UNKNOWN
      const key = propertyName(node)
      if (key === undefined && node.computed) {
        const computed = evaluate(node.property as JsNode, seen, budget - 1)
        if (computed.kind === 'string') {
          const literal = computed.node
          const value = literal.type === 'Literal' ? String(literal.value) : ((literal.quasis as Array<{ value: { cooked: string } }>)[0]).value.cooked
          return object.fields.get(value) ?? UNKNOWN
        }
      }
      return key === undefined ? { kind: 'union', values: [...object.fields.values()] } : object.fields.get(key) ?? UNKNOWN
    }
    return UNKNOWN
  }
  const resourceProof = (value: Value): ClosureProof => {
    if (value.kind === 'string') return { kind: 'proven-resource', literals: [value.node] }
    if (value.kind === 'union' && value.values.length) {
      const proofs = value.values.map(resourceProof)
      if (proofs.every(proof => proof.kind === 'proven-resource')) return { kind: 'proven-resource', literals: proofs.flatMap(proof => proof.literals) }
    }
    return UNKNOWN_PROOF
  }
  const resourceInputs: JavaScriptClosureProof['resourceInputs'] = []
  const embeddedInputs: JavaScriptClosureProof['embeddedInputs'] = []
  const cssProof = (value: Value): ClosureProof => {
    if (value.kind === 'non-resource') return { kind: 'proven-resource', literals: [] }
    if (value.kind === 'union') {
      const proofs = value.values.map(cssProof)
      return proofs.every(proof => proof.kind === 'proven-resource') ? { kind: 'proven-resource', literals: proofs.flatMap(proof => proof.literals) } : UNKNOWN_PROOF
    }
    return resourceProof(value)
  }
  const styleInputs = (source: JsNode, value: Value) => {
    if (value.kind === 'union') { for (const item of value.values) styleInputs(source, item); return }
    if (value.kind !== 'object') { embeddedInputs.push({ value: source, path: [], name: 'style', kind: 'css', proof: UNKNOWN_PROOF }); return }
    for (const [name, field] of value.fields) embeddedInputs.push({ value: source, path: [name], name: `style.${name}`, kind: 'css', proof: cssProof(field) })
  }
  const htmlInput = (source: JsNode, value: Value) => {
    if (value.kind === 'union') { for (const item of value.values) htmlInput(source, item); return }
    embeddedInputs.push({ value: source, path: ['__html'], name: 'dangerouslySetInnerHTML.__html', kind: 'html', proof: value.kind === 'object' && value.fields.has('__html') ? resourceProof(value.fields.get('__html')!) : UNKNOWN_PROOF })
  }
  if (audited) for (const node of allNodes) {
    if (inLibrary(node)) continue
    if (node.type === 'Property') {
      const name = !node.computed ? keyOf(node.key as JsNode) : undefined
      const props = parentOf(node), call = props ? parentOf(props) : undefined
      const jsxProp = props?.type === 'ObjectExpression' && !!call && isReactEntry(call) && (call.arguments as JsNode[])[1] === props
      const tag = jsxProp ? (call.arguments as JsNode[])[0] : undefined
      const hostTag = tag?.type === 'Literal' && typeof tag.value === 'string' || tag?.type === 'TemplateLiteral' && (tag.expressions as JsNode[]).length === 0
      if (jsxProp && !hostTag && !libraryBindings.has(bindingOf(tag!)!) && name && (RESOURCE_FIELDS.has(name) || CSS_RESOURCE_PROPERTIES.has(name) || ['style', 'srcDoc', 'dangerouslySetInnerHTML'].includes(name))) frameworkError = true
      if (jsxProp && name && RESOURCE_FIELDS.has(name)) {
        const tagName = tag?.type === 'Literal' && typeof tag.value === 'string' ? tag.value.toLowerCase() : ''
        const usage: Usage = name === 'poster' && tagName === 'video' ? 'image'
          : ['src', 'srcSet', 'srcset'].includes(name) && tagName === 'img' ? 'image'
            : name === 'href' && tagName === 'image' ? 'image'
              : name === 'src' && (tagName === 'audio' || tagName === 'video') ? 'media'
                : name === 'src' && tagName === 'script' ? 'script' : 'unknown'
        resourceInputs.push({ value: node.value as JsNode, name: name === 'srcSet' ? 'srcset' : name, usage, proof: resourceProof(evaluate(node.value as JsNode)) })
      }
      if (jsxProp && name === 'style') styleInputs(node.value as JsNode, evaluate(node.value as JsNode))
      if (jsxProp && name && CSS_RESOURCE_PROPERTIES.has(name)) embeddedInputs.push({ value: node.value as JsNode, path: [], name, kind: 'css', proof: cssProof(evaluate(node.value as JsNode)) })
      if (jsxProp && name === 'srcDoc') embeddedInputs.push({ value: node.value as JsNode, path: [], name, kind: 'html', proof: resourceProof(evaluate(node.value as JsNode)) })
      if (jsxProp && name === 'dangerouslySetInnerHTML') htmlInput(node.value as JsNode, evaluate(node.value as JsNode))
      if (name === '$$typeof') frameworkError = true
    }
    if (isReactEntry(node)) {
      const args = node.arguments as JsNode[], props = args[1]
      // Plain props retain every field, including spreads/accessors. Unknown props
      // can hide a resource and must not acquire a vendor propagation proof.
      if (!props || props.type !== 'ObjectExpression' || (props.properties as JsNode[]).some(property => property.type !== 'Property' || property.computed || property.kind !== 'init')) frameworkError = true
      const tag = args[0]
      if (!tag || !['Literal', 'TemplateLiteral', 'Identifier', 'MemberExpression'].includes(tag.type)) frameworkError = true
    }
  }
  // A producer is rewritable only if every lexical reference is an approved
  // resource read or a proven, ordered bootstrap write. Aliases and text reads
  // disqualify the whole binding. This proof covers initial and overwritten values.
  const exclusiveDefinitions: JavaScriptClosureProof['exclusiveDefinitions'] = []
  const deadDefinitions: JsNode[] = [], definitionBackedUses = new Set<JsNode>()
  const stringLeaves = (node: JsNode): JsNode[] => {
    if (node.type === 'Literal' && typeof node.value === 'string') return [node]
    if (node.type === 'TemplateLiteral' && (node.expressions as JsNode[]).length === 0) return [node]
    if (node.type === 'ObjectExpression') return (node.properties as JsNode[]).flatMap(prop => prop.type === 'Property' && !prop.computed && prop.kind === 'init' ? stringLeaves(prop.value as JsNode) : [])
    return []
  }
  const producerBindings = new Set(resourceInputs.map(input => rootBinding(input.value)).filter((binding): binding is Binding => !!binding))
  for (const binding of producerBindings) {
    if (binding.scope !== program || binding.duplicate || !binding.initial || mutations.has(binding)) continue
    const uses = resourceInputs.filter(input => rootBinding(input.value) === binding)
    if (!uses.length || uses.some(input => input.proof.kind !== 'proven-resource')) continue
    const writes = [...(assignments.get(binding) ?? []), ...(objectAssigns.get(binding) ?? [])]
    if (writes.length && (!orderedBootstrap || writes.some(write => topStatement(write).type !== 'ExpressionStatement' || topStatement(write).expression !== write || write.start >= last!.start))) continue
    const producers = [binding.initial, ...writes.flatMap(write => write.type === 'AssignmentExpression' ? [write.right as JsNode] : (write.arguments as JsNode[]).slice(1))]
    const ownedLiterals = new Set(producers.flatMap(stringLeaves))
    // Following an alias proves a value, but never gives ownership of its source.
    if (uses.some(input => input.proof.kind === 'proven-resource' && input.proof.literals.some(literal => !ownedLiterals.has(literal)))) continue
    const references = referencesOf(binding)
    const allowed = references.every(reference => {
      const parent = parentOf(reference)!
      if (writes.includes(parent) && ((parent.type === 'AssignmentExpression' && parent.left === reference) || (isObjectAssign(parent) && (parent.arguments as JsNode[])[0] === reference))) return true
      let value = reference
      while (parentOf(value)?.type === 'MemberExpression' && parentOf(value)!.object === value) value = parentOf(value)!
      return uses.some(input => input.value === value)
    })
    if (!allowed) continue
    const live = new Set<JsNode>()
    for (const input of uses) if (input.proof.kind === 'proven-resource') {
      definitionBackedUses.add(input.value)
      for (const literal of input.proof.literals) { live.add(literal); exclusiveDefinitions.push({ value: literal, name: input.name, usage: input.usage }) }
    }
    for (const literal of ownedLiterals) if (!live.has(literal)) deadDefinitions.push(literal)
  }
  const staticKey = (node: JsNode, seen = new Set<Binding>()): string | undefined => {
    const value = evaluate(node)
    if (value.kind === 'string') return value.node.type === 'Literal' ? String(value.node.value) : (value.node.quasis as Array<{ value: { cooked: string } }>)[0].value.cooked
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const left = staticKey(node.left as JsNode, seen), right = staticKey(node.right as JsNode, seen)
      return left !== undefined && right !== undefined ? left + right : undefined
    }
    if (node.type === 'Identifier') {
      const binding = bindingOf(node)
      if (binding?.initial && !binding.duplicate && !mutations.has(binding) && !assignments.has(binding) && !seen.has(binding)) return staticKey(binding.initial, new Set(seen).add(binding))
    }
    return undefined
  }
  const memberName = (node: JsNode): string | undefined => propertyName(node)
    ?? (node.type === 'MemberExpression' && node.computed ? staticKey(node.property as JsNode) : undefined)
  const localUrlPrefix = (node: JsNode, requireImageSuffix = false) => {
    // Combine all fixed parts before the filename. A separator after an
    // unknown value means the directory itself is dynamic: never take its parent.
    let text = '', dynamic = false, suffix = '', pathComplete = false
    const append = (part: string | undefined) => {
      // The consumer still evaluates the entire URL. After a literal ? or #
      // neither another variable nor a slash changes the file to collect.
      if (pathComplete) return true
      if (part === undefined) { dynamic = true; suffix = '' }
      else if (dynamic) {
        const path = part.split(/[?#]/, 1)[0]
        pathComplete = path.length !== part.length
        suffix += path
        return !/[/\\]/.test(path)
      }
      else text += part
      return true
    }
    const collect = (part: JsNode): boolean => {
      if (part.type === 'BinaryExpression' && part.operator === '+')
        return collect(part.left as JsNode) && collect(part.right as JsNode)
      if (part.type !== 'TemplateLiteral') return append(staticKey(part))
      const expressions = part.expressions as JsNode[]
      const quasis = part.quasis as Array<{ value: { cooked: string | null } }>
      return quasis.every(({ value }, i) => append(value.cooked ?? undefined) && (i === expressions.length || collect(expressions[i])))
    }
    return collect(node) && (!requireImageSuffix || isHtmlDirectoryImage(suffix))
      && text.endsWith('/') && !/^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(text) && !/[?#]/.test(text)
      && !/(?:^|\/)\.{1,2}\/$/.test(text) ? text : undefined
  }
  // Follow an image parameter through one directly called loader, or the
  // value slot of an inline callback over a finite record. The key and other
  // arguments are never image URLs. Keep the record itself unchanged.
  const imageArgument = (node: JsNode, followLoader = true): Value => {
    const binding = bindingOf(node)
    if (!binding || binding.initial) return evaluate(node)
    if (binding.duplicate || mutations.has(binding) || assignments.has(binding)) return UNKNOWN
    const param = binding.declaration, fn = parentOf(param)
    if (!fn || !FUNCTIONS.has(fn.type)) return UNKNOWN
    const index = (fn.params as JsNode[]).indexOf(param)
    if (index < 0) return UNKNOWN
    const owner = parentOf(fn)
    if (index === 0 && owner?.type === 'CallExpression' && (owner.arguments as JsNode[])[0] === fn) {
      const method = owner.callee as JsNode
      if (method.type !== 'MemberExpression' || !['map', 'forEach'].includes(propertyName(method) ?? '')) return UNKNOWN
      const enumeration = method.object as JsNode, kind = objectMethod(enumeration)
      if (kind === 'entries' && param.type === 'ArrayPattern') {
        const value = (param.elements as JsNode[])[1]
        if (value?.type !== 'Identifier' || bindingOf(value) !== binding) return UNKNOWN
      } else if (kind !== 'values' || param.type !== 'Identifier') return UNKNOWN
      const table = (enumeration.arguments as JsNode[])[0]
      if (!table) return UNKNOWN
      const record = bindingOf(table)
      if (record && (record.duplicate || !record.initial || assignments.has(record) || mutations.has(record)
        || referencesOf(record).some(ref => ref !== table && parentOf(ref)?.type !== 'MemberExpression'))) return UNKNOWN
      const data = evaluate(record?.initial ?? table)
      return data.kind === 'object' ? { kind: 'union', values: [...data.fields.values()] } : UNKNOWN
    }
    if (!followLoader || param.type !== 'Identifier') return UNKNOWN
    const id = fn.type === 'FunctionDeclaration' ? fn.id : owner?.type === 'VariableDeclarator' ? owner.id : undefined
    const loader = id ? bindingOf(id as JsNode) : undefined
    if (!loader || loader.duplicate || assignments.has(loader) || mutations.has(loader)) return UNKNOWN
    return { kind: 'union', values: referencesOf(loader).map(ref => {
      const call = parentOf(ref)
      if (call?.type !== 'CallExpression' || call.callee !== ref) return UNKNOWN
      const args = call.arguments as JsNode[]
      return args[index] && !args.slice(0, index + 1).some(arg => arg.type === 'SpreadElement')
        ? imageArgument(args[index], false) : UNKNOWN
    }) }
  }
  // Bind at the actual URL consumer, including inside callbacks where
  // another function can have a same-named local. Do not rewrite the original
  // prefix, filenames, similarly named records, or a user-defined Image.
  const imageSources: JavaScriptClosureProof['imageSources'] = new Map()
  const mediaSources: JavaScriptClosureProof['mediaSources'] = new Map()
  const domSources: JavaScriptClosureProof['domSources'] = new Map()
  const rememberSource = (sources: JavaScriptClosureProof['mediaSources'], value?: JsNode, image = false) => {
    if (!value) return
    const reference = staticKey(value)
    if (reference !== undefined) sources.set(value, reference)
    else {
      // Preserve shared declarations and evaluate the author's selection once
      // at the consumer, even for a table lookup or a conditional expression.
      const proof = resourceProof(image ? imageArgument(value) : evaluate(value))
      if (proof.kind === 'proven-resource') {
        const choices = proof.literals.flatMap(literal => staticKey(literal) ?? [])
        if (choices.length) sources.set(value, [...new Set(choices)])
      }
    }
  }
  const bindSource = (receiver: JsNode, value: JsNode) => {
    const binding = bindingOf(receiver)
    if (binding && (binding.duplicate || assignments.has(binding))) return
    const init = binding?.initial ?? receiver
    const callee = init.callee as JsNode | undefined
    if (!callee) return
    const object = callee.object as JsNode | undefined
    const constructor = init.type === 'NewExpression' && callee.type === 'Identifier' && !bindingOf(callee) ? callee.name : undefined
    const method = init.type === 'CallExpression' && object?.type === 'Identifier' && object.name === 'document' && !bindingOf(object)
      ? memberName(callee) : undefined
    const tag = method === 'createElement' ? String((init.arguments as JsNode[])[0]?.value).toLowerCase() : undefined
    if (constructor === 'Audio' || tag === 'audio' || tag === 'video' || tag === 'source') rememberSource(mediaSources, value)
    const lookup = method === 'getElementById' || method === 'querySelector'
    if (!lookup && constructor !== 'Image' && tag !== 'img') return
    const reference = staticKey(value)
    if (reference !== undefined) {
      if (lookup) domSources.set(value, reference)
      else imageSources.set(value, { reference })
    }
    else {
      // A lookup alone doesn't prove the element is an image. For directory
      // expansion require an authored image suffix on the variable filename.
      const directory = localUrlPrefix(value, lookup)
      if (directory) imageSources.set(value, { directory })
      else rememberSource(domSources, value, !lookup)
    }
  }
  for (const write of writes) {
    if (write.type !== 'AssignmentExpression' || write.operator !== '=' || inLibrary(write)) continue
    const left = write.left as JsNode
    if (left.type === 'MemberExpression' && memberName(left) === 'src') bindSource(left.object as JsNode, write.right as JsNode)
  }
  const styleBindings = new Set<Binding>()
  const styleReceiver = (node: JsNode): boolean => (node.type === 'MemberExpression' && memberName(node) === 'style')
    || (node.type === 'Identifier' && styleBindings.has(bindingOf(node)!))
  let changed = true
  while (changed) {
    changed = false
    for (const node of writes) {
      if (inLibrary(node)) continue
      const source = node.type === 'VariableDeclarator' ? node.init : node.type === 'AssignmentExpression' && node.operator === '=' ? node.right : undefined
      const target = node.type === 'VariableDeclarator' ? node.id : node.left
      if (source && target && styleReceiver(source as JsNode)) {
        const binding = bindingOf(target as JsNode)
        if (binding && !styleBindings.has(binding)) { styleBindings.add(binding); changed = true }
      }
    }
  }
  // Capability references are allowed only at an analyzed operation or tracked alias.
  // Unknown calls, returns, containers, destructuring and bound methods fail closed.
  const capabilityErrors: JsNode[] = []
  const networkCalls: JsNode[] = []
  /** fetch 等网络调用以 warning 形式由 extractHtmlResources 报告,不再纳入"资源闭合"责任。 */
  const networks = new Set(['fetch', 'importScripts', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker', 'XMLHttpRequest', 'sendBeacon'])
  const setters = new Set(['setAttribute', 'setProperty', 'insertRule', 'insertAdjacentHTML'])
  // Unknown bindings (especially parameters) are not local data. The finite
  // data proof recognizes literal containers and audited React state/memo results.
  // A state proof covers every setter reference and every updater result.
  const dataBindings = new Set<Binding>()
  const taintedDataBindings = new Set(mutations)
  const dataMethods = new Set(['map', 'flatMap', 'filter', 'find', 'findIndex', 'some', 'every', 'includes', 'indexOf'])
  const functionValue = (node: JsNode): JsNode | undefined => {
    if (FUNCTIONS.has(node.type)) return node
    const binding = bindingOf(node)
    if (!binding || binding.duplicate || assignments.has(binding) || mutations.has(binding)) return undefined
    return binding.declaration.type === 'FunctionDeclaration' ? binding.declaration : binding.initial && FUNCTIONS.has(binding.initial.type) ? binding.initial : undefined
  }
  const passiveStateSetters = new Set<Binding>()
  if (audited) for (const declaration of writes) {
    if (inLibrary(declaration) || declaration.type !== 'VariableDeclarator' || (declaration.id as JsNode).type !== 'ArrayPattern') continue
    const init = declaration.init as JsNode | undefined, callee = init?.type === 'CallExpression' ? unwrap(init.callee as JsNode) : undefined
    if (!callee || memberName(callee) !== 'useState' || !libraryBindings.has(bindingOf(callee.object as JsNode)!)) continue
    const setter = ((declaration.id as JsNode).elements as Array<JsNode | null>)[1], binding = setter && bindingOf(setter)
    if (!binding) continue
    const passive = referencesOf(binding).every(ref => {
      const call = parentOf(ref)
      if (call?.type !== 'CallExpression' || call.callee !== ref) return false
      return (call.arguments as JsNode[]).every(arg => !FUNCTIONS.has(arg.type) || !allNodes.some(child => arg.start <= child.start && child.end <= arg.end && ['CallExpression', 'NewExpression', 'AssignmentExpression', 'UpdateExpression'].includes(child.type)))
    })
    if (passive) passiveStateSetters.add(binding)
  }
  const literalProjection = (node: JsNode, seen = new Set<Binding>()): JsNode | undefined => {
    if (node.type === 'Identifier') {
      const binding = bindingOf(node)
      return binding?.initial && !binding.duplicate && !assignments.has(binding) && !mutations.has(binding) && !seen.has(binding) ? literalProjection(binding.initial, new Set(seen).add(binding)) : undefined
    }
    if (node.type !== 'MemberExpression') return node
    const object = literalProjection(node.object as JsNode, seen), key = memberName(node) ?? ((node.property as JsNode).type === 'Literal' && typeof (node.property as JsNode).value === 'number' ? String((node.property as JsNode).value) : undefined)
    if (object?.type === 'ArrayExpression' && key !== undefined && /^\d+$/.test(key)) return ((object.elements as Array<JsNode | null>)[Number(key)]) ?? undefined
    if (object?.type === 'ObjectExpression' && key !== undefined) {
      const prop = (object.properties as JsNode[]).find(item => item.type === 'Property' && !item.computed && keyOf(item.key as JsNode) === key)
      return prop?.kind === 'init' ? prop.value as JsNode : undefined
    }
    return undefined
  }
  const argumentBindings = (node: JsNode): Binding[] => {
    const projected = literalProjection(node)
    if (projected?.type === 'Literal' && (projected.value === null || typeof projected.value !== 'object') || projected?.type === 'TemplateLiteral' && (projected.expressions as JsNode[]).length === 0) return []
    const direct = rootBinding(node)
    if (direct) return [direct]
    if (node.type === 'ObjectExpression') return (node.properties as JsNode[]).flatMap(prop => argumentBindings((prop.type === 'SpreadElement' ? prop.argument : prop.value) as JsNode))
    if (node.type === 'ArrayExpression') return (node.elements as Array<JsNode | null>).flatMap(value => value ? argumentBindings(value) : [])
    return []
  }
  // A tainted parameter exposes the argument at every call site. Record
  // each edge once, then follow only newly exposed values to a fixed point.
  const pendingArguments = new Map<Binding, JsNode[]>()
  const expose = (value: JsNode, parameter?: Binding) => {
    if (parameter && !taintedDataBindings.has(parameter)) {
      const pending = pendingArguments.get(parameter)
      if (pending) pending.push(value)
      else pendingArguments.set(parameter, [value])
    } else for (const binding of argumentBindings(value)) taintedDataBindings.add(binding)
  }
  for (const call of calls) {
    if (inLibrary(call)) continue
    const callee = unwrap(call.callee as JsNode), target = functionValue(callee), args = call.arguments as JsNode[]
    if (isReactEntry(call)) {
      const component = args[0] && functionValue(args[0]), pattern = component && (component.params as JsNode[])[0]
      if (pattern?.type === 'ObjectPattern' && args[1]?.type === 'ObjectExpression') {
        for (const prop of args[1].properties as JsNode[]) {
          const key = prop.type === 'Property' && !prop.computed ? keyOf(prop.key as JsNode) : undefined
          const slot = (pattern.properties as JsNode[]).find(item => item.type === 'Property' && !item.computed && keyOf(item.key as JsNode) === key)
          expose(prop.value as JsNode, slot && bindingOf(slot.value as JsNode))
        }
      } else if (!libraryBindings.has(bindingOf(args[0])!) && args[1]) expose(args[1])
      continue
    }
    if (!passiveStateSetters.has(bindingOf(callee)!)) for (let index = 0; index < args.length; index++) {
      const param = target ? (target.params as JsNode[])[index] : undefined
      if (param?.type === 'Identifier') {
        const parameter = bindingOf(param)
        if (parameter) expose(args[index], parameter)
      } else expose(args[index])
    }
    if (callee.type === 'MemberExpression' && !dataMethods.has(memberName(callee) ?? '')) {
      const receiver = rootBinding(callee.object as JsNode)
      if (receiver) taintedDataBindings.add(receiver)
    }
  }
  // Set iteration also visits new insertions. A cyclic alias runs only once.
  for (const binding of taintedDataBindings) {
    if (binding.initial) expose(binding.initial)
    if (binding.initial?.type === 'CallExpression') for (const argument of binding.initial.arguments as JsNode[]) expose(argument)
    for (const argument of pendingArguments.get(binding) ?? []) expose(argument)
  }
  const expressionBody = (fn: JsNode): JsNode | undefined => {
    const body = fn.body as JsNode
    if (body.type !== 'BlockStatement') return body
    const statements = body.body as JsNode[]
    return statements.length === 1 && statements[0].type === 'ReturnStatement' ? statements[0].argument as JsNode : undefined
  }
  const dataSources = (node: JsNode, locals: Map<Binding, JsNode[]>, seen = new Set<Binding>()): JsNode[] => {
    if (node.type === 'Identifier') {
      const binding = bindingOf(node)
      if (!binding || seen.has(binding)) return []
      if (locals.has(binding)) return locals.get(binding)!
      return binding.initial ? dataSources(binding.initial, locals, new Set(seen).add(binding)) : []
    }
    if (node.type === 'MemberExpression') {
      const key = memberName(node) ?? ((node.property as JsNode).type === 'Literal' && typeof (node.property as JsNode).value === 'number' ? String((node.property as JsNode).value) : undefined)
      if (key === undefined) return []
      const objects = dataSources(node.object as JsNode, locals, seen)
      const values = objects.map(object => {
        if (object.type === 'ArrayExpression' && /^\d+$/.test(key)) return (object.elements as Array<JsNode | null>)[Number(key)] ?? undefined
        if (object.type !== 'ObjectExpression') return undefined
        const properties = object.properties as JsNode[]
        if (properties.some(item => item.type !== 'Property' || item.computed || item.kind !== 'init')) return undefined
        const prop = properties.filter(item => keyOf(item.key as JsNode) === key).at(-1)
        return prop?.value as JsNode | undefined
      })
      return values.length && values.every((value): value is JsNode => !!value) ? values : []
    }
    return [node]
  }
  const dataValue = (node: JsNode, locals = new Map<Binding, JsNode[]>(), seen = new Set<Binding>(), budget = 64): boolean => {
    if (budget <= 0) return false
    const data = (value: JsNode, env = locals) => dataValue(value, env, seen, budget - 1)
    if (node.type === 'Literal' || node.type === 'TemplateLiteral') return true
    if (node.type === 'UnaryExpression' || node.type === 'BinaryExpression') return true
    if (node.type === 'LogicalExpression') return data(node.left as JsNode) && data(node.right as JsNode)
    if (node.type === 'ConditionalExpression') return data(node.consequent as JsNode) && data(node.alternate as JsNode)
    if (node.type === 'ChainExpression') return data(node.expression as JsNode)
    if (node.type === 'ArrayExpression') return (node.elements as Array<JsNode | null>).every(value => !value || data(value.type === 'SpreadElement' ? value.argument as JsNode : value))
    if (node.type === 'ObjectExpression') return (node.properties as JsNode[]).every(prop => prop.type === 'SpreadElement' ? data(prop.argument as JsNode) : prop.type === 'Property' && prop.kind === 'init' && !prop.method && data(prop.value as JsNode))
    if (node.type === 'Identifier') {
      const binding = bindingOf(node)
      if (!binding || binding.duplicate || taintedDataBindings.has(binding) || assignments.has(binding)) return false
      if (locals.has(binding) || dataBindings.has(binding)) return true
      if (!binding.initial || seen.has(binding) || objectAssigns.has(binding)) return false
      return dataValue(binding.initial, locals, new Set(seen).add(binding), budget - 1)
    }
    if (node.type === 'MemberExpression') {
      if (!data(node.object as JsNode)) return false
      // Indexed reads can yield prototype methods. They are not fresh data
      // provenance for another receiver unless consumed structurally.
      const own = dataSources(node, locals)
      if (own.length && own.every(value => value !== node && data(value))) return true
      let use = parentOf(node)
      if (use?.type === 'ChainExpression') use = parentOf(use)
      while (use?.type === 'MemberExpression') { use = parentOf(use); if (use?.type === 'ChainExpression') use = parentOf(use) }
      return use?.type === 'UnaryExpression' || use?.type === 'BinaryExpression' || use?.type === 'SpreadElement'
    }
    if (node.type !== 'CallExpression') return false
    const callee = unwrap(node.callee as JsNode), args = node.arguments as JsNode[]
    if (callee.type === 'MemberExpression') {
      const name = memberName(callee)
      if (name === 'useMemo' && libraryBindings.has(bindingOf(callee.object as JsNode)!) && args[0]) {
        const fn = functionValue(args[0]), body = fn && (fn.params as JsNode[]).length === 0 ? expressionBody(fn) : undefined
        return !!body && data(body)
      }
      if (!name || !dataMethods.has(name) || !data(callee.object as JsNode)) return false
      if (['includes', 'indexOf'].includes(name)) return true
      const fn = args[0] && functionValue(args[0]), body = fn && expressionBody(fn)
      if (!fn || !body || (fn.params as JsNode[]).some(param => param.type !== 'Identifier')) return false
      const env = new Map(locals)
      const elements = dataSources(callee.object as JsNode, locals).flatMap(source => source.type === 'ArrayExpression' ? (source.elements as Array<JsNode | null>).filter((value): value is JsNode => !!value) : [])
      for (const [index, param] of (fn.params as JsNode[]).entries()) { const binding = bindingOf(param); if (binding) env.set(binding, index === 0 ? elements : []) }
      return data(body, env)
    }
    return false
  }
  if (audited) for (const node of writes) {
    if (inLibrary(node) || node.type !== 'VariableDeclarator' || (node.id as JsNode).type !== 'ArrayPattern') continue
    const init = node.init as JsNode | undefined, callee = init?.type === 'CallExpression' ? unwrap(init.callee as JsNode) : undefined
    if (!callee || callee.type !== 'MemberExpression' || memberName(callee) !== 'useState' || !libraryBindings.has(bindingOf(callee.object as JsNode)!)) continue
    const [state, setter] = (node.id as JsNode).elements as Array<JsNode | null>, initial = (init!.arguments as JsNode[])[0]
    if (!state || !setter || state.type !== 'Identifier' || setter.type !== 'Identifier' || !initial || !dataValue(initial)) continue
    const stateBinding = bindingOf(state), setterBinding = bindingOf(setter)
    if (!stateBinding || !setterBinding || stateBinding.duplicate || setterBinding.duplicate || mutations.has(stateBinding) || assignments.has(stateBinding) || mutations.has(setterBinding) || assignments.has(setterBinding)) continue
    const updaterParams = new Set<Binding>()
    const valid = referencesOf(setterBinding).every(ref => {
      const call = parentOf(ref)
      if (call?.type !== 'CallExpression' || call.callee !== ref || (call.arguments as JsNode[]).length !== 1) return false
      const value = (call.arguments as JsNode[])[0]
      if (!FUNCTIONS.has(value.type)) return dataValue(value)
      const params = value.params as JsNode[], body = expressionBody(value)
      if (params.length !== 1 || params[0].type !== 'Identifier' || !body) return false
      const parameter = bindingOf(params[0])
      if (!parameter || !dataValue(body, new Map([[parameter, [initial]]]))) return false
      updaterParams.add(parameter)
      return true
    })
    if (valid) { dataBindings.add(stateBinding); for (const parameter of updaterParams) dataBindings.add(parameter) }
  }
  // A DOM collection is not plain JSON, but reading one of its elements is not a URL capability.
  // Permit only element use through known DOM members; calls/aliases/computed sinks stay audited below.
  const domMembers = new Set(['classList', 'textContent', 'innerText', 'style', 'querySelector', 'querySelectorAll',
    'focus', 'blur', 'scrollIntoView', 'getAttribute', 'setAttribute', 'addEventListener', 'removeEventListener',
    'src', 'href', 'poster', 'srcset', 'value', 'checked', 'disabled', 'hidden'])
  const indexedDomUse = (node: JsNode): boolean => {
    const use = parentOf(node)
    return use?.type === 'MemberExpression' && use.object === node && domMembers.has(memberName(use) ?? '')
  }
  const stableDomBindings = new Map<Binding, boolean>()
  const domCollection = (node: JsNode, seen = new Set<Binding>()): boolean => {
    if (node.type === 'Identifier') {
      const binding = bindingOf(node)
      if (!binding?.initial || binding.duplicate || seen.has(binding) || assignments.has(binding) || objectAssigns.has(binding)) return false
      // Do not infer collection provenance after replacement, mutation or escape to an unknown function.
      let stable = stableDomBindings.get(binding)
      if (stable === undefined) {
        stable = referencesOf(binding).every(ref => {
          const use = parentOf(ref)
          if (use?.type !== 'MemberExpression' || use.object !== ref) return false
          if (memberName(use) === 'length') return parentOf(use)?.type !== 'AssignmentExpression'
          return use.computed === true && indexedDomUse(use)
        })
        stableDomBindings.set(binding, stable)
      }
      return stable && domCollection(binding.initial, new Set(seen).add(binding))
    }
    if (node.type === 'ArrayExpression') {
      const items = node.elements as JsNode[]
      return items.length === 1 && items[0]?.type === 'SpreadElement' && domCollection(items[0].argument as JsNode, seen)
    }
    if (node.type !== 'CallExpression') return false
    const callee = node.callee as JsNode, args = node.arguments as JsNode[]
    if (callee.type !== 'MemberExpression') return false
    const receiver = callee.object as JsNode
    if (receiver.type !== 'Identifier' || bindingOf(receiver)) return false
    if (receiver.name === 'Array' && memberName(callee) === 'from') return args.length === 1 && domCollection(args[0], seen)
    return receiver.name === 'document' && memberName(callee) === 'querySelectorAll' && args.length === 1
  }
  // Only earlier statements of this body can precede its final return.
  // Keep the conservative check for nested returns, including local functions.
  const containsReturn = (node: JsNode): boolean => node.type === 'ReturnStatement' || children(node).some(containsReturn)
  const singleReturn = (callee: JsNode): JsNode | undefined => {
    const fn = functionValue(callee)
    if (!fn) return undefined
    const body = fn.body as JsNode
    if (body.type !== 'BlockStatement') return body
    const statements = body.body as JsNode[], last = statements.at(-1)
    if (last?.type !== 'ReturnStatement') return undefined
    for (let i = 0; i < statements.length - 1; i++) if (containsReturn(statements[i])) return undefined
    return last.argument as JsNode
  }
  // Follow stable aliases and simple element factories, including helpers
  // that configure an element before returning it. A global or a record field
  // named "dataset" may itself refer to an image and must stay a URL receiver.
  const elementReceiver = (node: JsNode, seen = new Set<JsNode>()): boolean => {
    if (seen.has(node)) return false
    seen.add(node)
    if (node.type === 'Identifier') {
      const binding = bindingOf(node)
      return !!binding?.initial && !binding.duplicate && !assignments.has(binding) && elementReceiver(binding.initial, seen)
    }
    if (node.type !== 'CallExpression') return false
    const callee = unwrap(node.callee as JsNode)
    if (callee.type === 'MemberExpression' && ['createElement', 'createElementNS', 'querySelector', 'getElementById', 'closest'].includes(memberName(callee) ?? ''))
      return true
    const value = singleReturn(callee)
    return !!value && elementReceiver(value, seen)
  }
  // Mutable state may be reset to null, restored from JSON, or created from
  // a literal. Check every replacement, including writes to a restored field.
  // A DOM value in any branch must keep the assignment a potential URL sink.
  const mutableRecords = new Map<Binding, boolean>()
  const mutableRecord = (source: JsNode, root: Binding): boolean => {
    const cached = mutableRecords.get(root)
    if (cached !== undefined) return cached
    let budget = 64, foundRecord = false
    const record = (node: JsNode, field?: string): boolean => {
      if (--budget < 0) return false
      if (node.type === 'Literal') return node.value === null
      if (node.type === 'LogicalExpression') return record(node.left as JsNode, field) && record(node.right as JsNode, field)
      if (node.type === 'ConditionalExpression') return record(node.consequent as JsNode, field) && record(node.alternate as JsNode, field)
      if (node.type === 'ObjectExpression') {
        if (field === undefined) {
          foundRecord = true
          return true
        }
        const props = node.properties as JsNode[]
        if (props.some(prop => prop.type !== 'Property' || prop.computed || prop.kind !== 'init')) return false
        const prop = props.filter(item => keyOf(item.key as JsNode) === field).at(-1)
        return !!prop && record(prop.value as JsNode)
      }
      if (node.type === 'CallExpression') {
        const callee = unwrap(node.callee as JsNode)
        if (memberName(callee) === 'parse' && (node.arguments as JsNode[]).length === 1) {
          const owner = callee.object as JsNode
          if (owner.type === 'Identifier' && owner.name === 'JSON' && !bindingOf(owner)) {
            foundRecord = true
            return true
          }
        }
        const value = singleReturn(callee)
        return !!value && record(value, field)
      }
      if (node.type === 'MemberExpression' && field === undefined) {
        const key = memberName(node)
        return !!key && record(node.object as JsNode, key)
      }
      if (node.type !== 'Identifier') return false
      const binding = bindingOf(node)
      if (!binding?.initial || binding.duplicate) return false
      if (field !== undefined && objectAssigns.has(binding)) return false
      for (const ref of referencesOf(binding)) {
        const use = parentOf(ref)
        if (!use || use.type === 'ArrayPattern' || (use.type === 'Property' && parentOf(use)?.type === 'ObjectPattern')) return false
        if (use.left === ref && ['AssignmentExpression', 'ForInStatement', 'ForOfStatement'].includes(use.type) && use.operator !== '=') return false
        if (field === undefined) continue
        // A separate alias could replace the field outside this binding.
        if (use.type === 'VariableDeclarator' || (use.type === 'AssignmentExpression' && use.right === ref && ref !== node)) return false
        if (use.type === 'CallExpression') {
          const callee = unwrap(use.callee as JsNode), args = use.arguments as JsNode[]
          const owner = callee.object as JsNode | undefined
          if (memberName(callee) === 'stringify' && args.length === 1 && owner?.name === 'JSON' && !bindingOf(owner)) continue
          const fn = functionValue(callee), param = fn && (fn.params as JsNode[])[args.indexOf(ref)]
          const target = param && bindingOf(param)
          if (!target || mutations.has(target) || objectAssigns.has(target)) return false
        }
        if (use.type !== 'MemberExpression' || use.object !== ref) continue
        const write = parentOf(use)
        if (write?.type !== 'AssignmentExpression' || write.left !== use) continue
        const key = memberName(use)
        if (!key) return false
        if (key !== field) continue
        const value = write.right as JsNode
        // Saving the live record back to the same field adds no new source.
        if (write.operator !== '=' || (bindingOf(value) !== root && !record(value))) return false
      }
      return record(binding.initial, field) && (assignments.get(binding) ?? []).every(write => record(write.right as JsNode, field))
    }
    const result = record(source) && foundRecord
    mutableRecords.set(root, result)
    return result
  }
  // A local container remains a data receiver when it stores a runtime answer.
  // Its contents need not be statically known: assigning input.value or a function
  // parameter does not turn the container itself into a DOM/style resource sink.
  // This fact does not propagate through indexed reads to the stored value.
  const localContainer = (node: JsNode, seen = new Set<Binding>()): boolean => {
    // el.dataset.action writes a data-* attribute, not a form URL. A later
    // assignment to form.action or image.src is checked on its own receiver.
    if (node.type === 'MemberExpression') return memberName(node) === 'dataset' && elementReceiver(node.object as JsNode)
    if (node.type !== 'Identifier') return false
    const binding = bindingOf(node)
    if (!binding?.initial || binding.duplicate || seen.has(binding)) return false
    if (assignments.has(binding)) return mutableRecord(node, binding)
    if (['ArrayExpression', 'ObjectExpression'].includes(binding.initial.type)) return true
    return localContainer(binding.initial, new Set(seen).add(binding))
  }
  // A tokenizer, for example, can keep its current record in a class field.
  // Only treat .data as a record write if all assignments in that class use
  // plain records/null. A DOM <object> stored in the field is still a URL sink.
  const recordFields = new Map<JsNode, Map<string, boolean>>()
  const classOf = (node: JsNode): JsNode | undefined => {
    for (let parent = parentOf(node); parent; parent = parentOf(parent)) {
      if (parent.type === 'ClassBody') return parent
      if (['FunctionExpression', 'FunctionDeclaration'].includes(parent.type) && parentOf(parent)?.type !== 'MethodDefinition') break
    }
    return undefined
  }
  const fieldName = (node: JsNode) => node.type === 'MemberExpression' && (node.object as JsNode).type === 'ThisExpression'
    ? memberName(node) : undefined
  const dataReceiver = (node: JsNode): boolean => {
    if (localContainer(node)) return true
    const field = fieldName(node), parent = parentOf(node)
    if (!field || !parent || parent.object !== node || memberName(parent) !== 'data') return false
    const owner = classOf(node)
    return !!owner && recordFields.get(owner)?.get(field) === true
  }
  // Browser facades expose fetch as a pass-through with a scoped AbortSignal.
  // No request exists at the definition. Analyze each facade.fetch use as usual.
  const forwardsFetch = (callee: JsNode): boolean => {
    const call = parentOf(callee), fn = call && parentOf(call), prop = fn && parentOf(fn)
    if (callee.type !== 'MemberExpression' || call?.type !== 'CallExpression' || fn?.type !== 'ArrowFunctionExpression'
      || fn.body !== call || prop?.type !== 'Property' || prop.computed || keyOf(prop.key as JsNode) !== 'fetch') return false
    const [url, options] = call.arguments as JsNode[], [first, second] = fn.params as JsNode[]
    if (first?.type !== 'Identifier' || url?.type !== 'Identifier' || url.name !== first.name
      || second?.type !== 'Identifier' || options?.type !== 'ObjectExpression') return false
    const fields = options.properties as JsNode[]
    return fields.some(item => item.type === 'SpreadElement' && (item.argument as JsNode).name === second.name)
      && fields.some(item => item.type === 'Property' && !item.computed && keyOf(item.key as JsNode) === 'signal')
  }
  const conversions = new Set(['String', 'Number', 'Boolean', 'BigInt'])
  // These consumers use the value immediately. They cannot pass a method or a DOM receiver
  // through the indexed read. A surrounding URL, style or network sink still checks its input.
  const scalarRead = (node: JsNode, parent: JsNode): boolean => {
    if (parent.type === 'BinaryExpression') return parent.operator !== 'in' && parent.operator !== 'instanceof'
    if (parent.type === 'TemplateLiteral') return parentOf(parent)?.type !== 'TaggedTemplateExpression'
    if (parent.type !== 'CallExpression' || (parent.arguments as JsNode[])[0] !== node) return false
    const callee = parent.callee as JsNode
    return callee.type === 'Identifier' && !bindingOf(callee) && conversions.has(String(callee.name))
  }
  const provenResourceNodes = new Set(resourceInputs.filter(input => input.proof.kind === 'proven-resource').map(input => input.value))
  for (const node of allNodes) {
    if (node.type === 'Identifier') {
      if (!isReference(node)) continue
      // Only unbound global names and style aliases can be capabilities here.
      const binding = bindingOf(node)
      if (binding && !styleBindings.has(binding)) continue
    } else if (node.type !== 'MemberExpression' && node.type !== 'AssignmentExpression'
      && node.type !== 'PropertyDefinition' && node.type !== 'ObjectPattern') continue
    if (inLibrary(node) || inInert(node)) continue
    const parent = parentOf(node)
    if (!parent) continue
    if (node.type === 'AssignmentExpression' || node.type === 'PropertyDefinition') {
      const field = node.type === 'PropertyDefinition' ? keyOf(node.key as JsNode) : fieldName(node.left as JsNode)
      const owner = field && classOf(node)
      if (field && owner) {
        const fields = recordFields.get(owner) ?? new Map<string, boolean>()
        const value = (node.type === 'PropertyDefinition' ? node.value : node.right) as JsNode | undefined
        if (node.operator && node.operator !== '=' || value && value.type !== 'ObjectExpression' && !(value.type === 'Literal' && value.value === null))
          fields.set(field, false)
        else if (value?.type === 'ObjectExpression' && !fields.has(field)) fields.set(field, true)
        recordFields.set(owner, fields)
      }
    }
    const name = node.type === 'MemberExpression' ? memberName(node) : node.type === 'Identifier' && !bindingOf(node) ? String(node.name) : undefined
    if (name === 'Audio' && node.type === 'Identifier' && parent.type === 'NewExpression' && parent.callee === node)
      rememberSource(mediaSources, (parent.arguments as JsNode[])[0])
    if (name === 'setAttribute' && node.type === 'MemberExpression' && parent.type === 'CallExpression' && parent.callee === node) {
      const [attribute, value] = parent.arguments as JsNode[]
      if (attribute && value && staticKey(attribute)?.toLowerCase() === 'src') bindSource(node.object as JsNode, value)
    }
    if (node.type === 'MemberExpression' && node.computed && name === undefined
      && !dataReceiver(node.object as JsNode)
      && !scalarRead(node, parent)
      && ((parent.type === 'CallExpression' && parent.callee === node) || !dataValue(node.object as JsNode))
      && !(indexedDomUse(node) && domCollection(node.object as JsNode))
      && !provenResourceNodes.has(node)
      && !((node.property as JsNode).type === 'Literal' && typeof (node.property as JsNode).value === 'number')) capabilityErrors.push(node)
    if (name && networks.has(name) && !(parent.type === 'UnaryExpression' && parent.operator === 'typeof')) networkCalls.push(node)
    else if (name && ['eval', 'Function', 'Reflect', 'constructor', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors', '__lookupGetter__', '__lookupSetter__'].includes(name)) capabilityErrors.push(node)
    if (node.type === 'MemberExpression' && setters.has(name ?? '') && !(parent.type === 'CallExpression' && parent.callee === node)) capabilityErrors.push(node)
    if (node.type === 'ObjectPattern' && (node.properties as JsNode[]).some(prop => prop.type === 'Property' && (prop.computed || keyOf(prop.key as JsNode) === 'style' || setters.has(keyOf(prop.key as JsNode) ?? '') || networks.has(keyOf(prop.key as JsNode) ?? '')))) capabilityErrors.push(node)
    if (!styleReceiver(node)) continue
    const alias = (parent.type === 'VariableDeclarator' && parent.init === node && (parent.id as JsNode).type === 'Identifier')
      || (parent.type === 'AssignmentExpression' && parent.operator === '=' && parent.right === node && (parent.left as JsNode).type === 'Identifier')
    const member = parent.type === 'MemberExpression' && parent.object === node && memberName(parent) !== undefined
    if (!alias && !member) capabilityErrors.push(node)
  }
  return {
    nodes: allNodes, parentOf, inInert,
    names,
    unusedDisplayText() {
      const slots: JsNode[] = []
      const add = (value: JsNode) => {
        if (!evaluated.has(value) && (value.type === 'Literal' && typeof value.value === 'string' ||
          value.type === 'TemplateLiteral' && !(value.expressions as JsNode[]).length)) slots.push(value)
      }
      for (const node of properties) {
        if (node.computed || node.kind !== 'init' || inLibrary(node)) continue
        const record = parentOf(node)
        if (!record || record.type !== 'ObjectExpression') continue
        const container = parentOf(record)
        const value = node.value as JsNode
        if (container?.type === 'ArrayExpression') { add(value); continue }
        if (container?.type !== 'CallExpression' || keyOf(node.key as JsNode) !== 'children') continue
        // Compiled JSX text can be a single child or mixed with nested JSX.
        // Retain component inputs, attributes, style and executable children.
        const [tag, props] = container.arguments as JsNode[]
        const callee = unwrap(container.callee as JsNode)
        const name = callee.type === 'Identifier' ? String(callee.name) : propertyName(callee)
        if (props !== record || !['jsx', 'jsxs', 'jsxDEV', 'createElement'].includes(name ?? '')) continue
        const host = tag.type === 'Literal' ? tag.value : tag.type === 'TemplateLiteral' && !(tag.expressions as JsNode[]).length
          ? (tag.quasis as Array<{ value: { cooked: string } }>)[0].value.cooked : null
        if (typeof host !== 'string' || !/^[a-z][a-z0-9]*$/.test(host) || host === 'style' || host === 'script') continue
        if (value.type === 'ArrayExpression') {
          for (const child of value.elements as Array<JsNode | null>) if (child) add(child)
        } else add(value)
      }
      return slots
    },
    frameworkError,
    resourceInputs,
    exclusiveDefinitions,
    deadDefinitions,
    definitionBackedUses,
    embeddedInputs,
    capabilityErrors,
    networkCalls,
    styleReceiver,
    dataReceiver,
    forwardsFetch,
    memberName,
    cssInput: node => cssProof(evaluate(node)),
    urlInput: node => resourceProof(evaluate(node)),
    localUrlPrefix,
    imageSources,
    mediaSources,
    domSources,
    auditedNode: node => !!audited && !frameworkError && inLibrary(node),
    internalSink(node) {
      if (!audited || frameworkError) return UNKNOWN_PROOF
      const kind = audited.internalSinks.get(node)
      return kind === 'proven-state' ? { kind } : kind === 'proven-resource' ? { kind, literals: [] } : UNKNOWN_PROOF
    },
  }
}
