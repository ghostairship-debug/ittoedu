import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parse } from '@babel/parser'
import * as t from '@babel/types'

const retired = new Set(['ExecutionEngine.ts', 'ordinaryEntry.ts', 'ordinaryContext.ts', 'ResponsesTurn.ts', 'productionWorkflow.ts'])
const routing = new Set(['ThinExecutionGraph.ts', 'HostDeliveryCoordinator.ts'])
const forbidden = /(?:^|\/)(?:shared\/document\/sourceMerge|core\/tools\/textPatchMatch)(?:\.[cm]?[jt]s)?$|(?:^|\/)renderer(?:\/|$)/
let errors = 0

function check(filename: string) {
  const name = path.basename(filename)
  if (retired.has(name)) {
    console.error(filename, '已淘汰的执行模块回流')
    errors++
  }
  if (!filename.startsWith('src/main/workbench/execution/thin/')) return
  const text = readFileSync(filename, 'utf8')
  const source = parse(text, { sourceType: 'unambiguous', plugins: ['typescript', ...(/x$/.test(name) ? ['jsx' as const] : [])] })
  const lines = text.trimEnd().split('\n').length
  if (lines > 500) console.warn(filename, lines, '行，请复审文件职责')

  function reject(node: t.Node, issue: string) {
    console.error(filename + ':' + node.loc?.start.line, issue)
    errors++
  }
  t.traverseFast(source, node => {
    if (t.isFunction(node) && node.loc) {
      const length = node.loc.end.line - node.loc.start.line + 1
      if (length > 100) console.warn(filename + ':' + node.loc.start.line, length, '行，请复审函数职责')
    }
    const imported = t.isImportDeclaration(node) || t.isExportNamedDeclaration(node) || t.isExportAllDeclaration(node)
      || t.isImportExpression(node) ? node.source
      : t.isTSExternalModuleReference(node) ? node.expression
      : t.isTSImportType(node) ? node.source
      : t.isCallExpression(node) && t.isIdentifier(node.callee, { name: 'require' }) ? node.arguments[0] : undefined
    const specifier = t.isStringLiteral(imported) ? imported.value
      : t.isTemplateLiteral(imported) && !imported.expressions.length ? imported.quasis[0].value.raw : undefined
    if (specifier && forbidden.test(path.posix.normalize(specifier.replaceAll('\\', '/'))))
      reject(node, '薄执行层越界导入 ' + specifier)

    if (!routing.has(name)) return
    const match = (t.isCallExpression(node) || t.isOptionalCallExpression(node))
      && (t.isMemberExpression(node.callee) || t.isOptionalMemberExpression(node.callee))
      && t.isIdentifier(node.callee.property)
      && /^(?:includes|match|test|search|exec|indexOf|startsWith|endsWith|matchAll)$/.test(node.callee.property.name)
    const compare = t.isBinaryExpression(node) && ['==', '===', '!=', '!=='].includes(node.operator)
    const test = t.isSwitchCase(node) ? node.test : match || compare || t.isRegExpLiteral(node) ? node : undefined
    if (test && /\p{Script=Han}/u.test(text.slice(test.start!, test.end!)))
      reject(node, '返修路由必须依据结构化错误码，禁止匹配中文诊断')
  })
}

function walk(dir: string) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = dir + '/' + entry.name
    if (entry.isDirectory()) walk(file)
    else if (/\.[cm]?[jt]sx?$/.test(file)) check(file)
  }
}
walk('src')
if (errors) process.exitCode = 1
else console.log('执行架构边界检查通过')
