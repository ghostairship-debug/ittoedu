import { z } from 'zod'
import { chartDataSchema, chartExpressionSchema } from '../../../../components/chart/data'
import { CHART_DEFINITION } from '../../../../components/chart'
import { parseTableData, tableContentInputSchema } from '../../../../components/table/data'
import { TABLE_DEFINITION } from '../../../../components/table/adapters'
import { TEXT_DEFINITION } from '../../../../components/text/adapters'
import { textComponentDataSchema } from '../../../../components/text/data'
import { textComponentHtml } from '../../../../components/text/render'
import { prepareProfessionalElement } from '../../../../core/course/professionalElementDefaults'
import { parseProfessionalContentInputs, professionalContentInputsSchema } from '../../../../core/contentApply/planning/professionalInputs'
import { htmlObjectPaintStyle, type HtmlAssemblyObject, type HtmlObjectContent } from '../../../../core/contentApply/assembly/htmlAssembly'
import { jsonValueSchema, type ComponentDefinition } from '../../../../shared/contracts/component-platform'
import type { ProfessionalGraphicResult } from './professionalGraphics'
import type { ContentApplyDiagnostic } from './types'
import { choiceInputSchema, feedbackSchema, normalizeInteractionInput, createInteractionComponentPackage } from '../../../../core/course/interactionComponentFactory'
import { RECIPE_SUPPORT_ID } from '../../../../core/course/courseRecipeRuntimeSource'
import { parse, parseFragment, serializeOuter, type DefaultTreeAdapterTypes } from 'parse5'
import { UnfulfilledNativeDeclarationError } from '../../../../core/contentApply/planning/UnfulfilledNativeDeclarationError'

type ElementContent = Extract<HtmlObjectContent, { kind: 'element' }>
const choiceDeclarationInputs = z.object({ choice: choiceInputSchema, feedback: feedbackSchema.optional() }).strict()
  .transform(({ choice, feedback }, context) => {
    if (!feedback) return { choice }
    for (const key of ['success', 'failure'] as const) {
      if (feedback[key] !== undefined && choice.feedback?.[key] !== undefined && feedback[key] !== choice.feedback[key]) {
        context.addIssue({ code: 'custom', path: ['feedback', key], message: `inputs.feedback.${key} 与 inputs.choice.feedback.${key} 不一致。` })
        return z.NEVER
      }
    }
    return { choice: { ...choice, feedback: { ...choice.feedback, ...feedback } } }
  })
const nativeDeclaration = z.union([
  z.object({ nativeType: z.enum(['text', 'chart', 'table']), inputs: professionalContentInputsSchema }).strict(),
  z.object({ nativeType: z.enum(['chart', 'table']), data: z.unknown() }).strict(),
  z.object({ nativeType: z.literal('choice'), inputs: choiceDeclarationInputs }).strict(),
])

/** Read data only. Author code and ordinary HTML tables are never inferred as declarations. */
function declarationValue(content: ElementContent): unknown {
  const children = content.children.filter(child => child.kind !== 'comment' && !(child.kind === 'text' && !child.text.trim()))
  if (!children.length && content.attributes['data-native'] !== undefined) return JSON.parse(content.attributes['data-native'])
  if (children.length === 1 && children[0]!.kind === 'element' && children[0]!.tagName === 'script'
    && /^application\/json(?:\s*;|\s*$)/i.test(children[0]!.attributes.type?.trim() ?? '')) {
    return JSON.parse(children[0]!.children.map(child => child.kind === 'text' ? child.text : '').join(''))
  }
  if (children.some(child => child.kind !== 'text')) throw new Error('组件内容须为 JSON 文本或 application/json 数据块')
  return JSON.parse(children.map(child => child.kind === 'text' ? child.text : '').join(''))
}

/** Measured geometry and existing professional data owners meet before the canonical transaction. */
export function typedProfessionalHtmlDraft(object: HtmlAssemblyObject): ProfessionalGraphicResult | undefined {
  const content = object.content
  if (content?.kind !== 'element' || content.namespace && content.namespace !== 'http://www.w3.org/1999/xhtml'
    || !['guoling-chart', 'guoling-native', 'guoling-document'].includes(content.tagName)) return undefined
  const preserve = (reason: string): ProfessionalGraphicResult => ({ kind: 'web', diagnostic: {
    level: 'warning', code: 'html-professional-declaration-retained', sourcePath: object.sourcePath,
    message: `${content.tagName} 未转换为原生专业对象，原始 HTML/JSON 已保留：${reason}`, repairable: true,
  } })
  if (object.children.length || object.decorations.length || object.sourceRegions.length || Object.keys(object.pseudoElements).length)
    return preserve('声明含独立子对象、装饰或待修源码区域。')
  if (content.tagName === 'guoling-document') return preserve('当前测量装配尚无等价的文档整体映射。')
  try {
    const value = declarationValue(content)
    let prepared: Pick<ReturnType<typeof prepareProfessionalElement>, 'definition' | 'data'>
    let definitions: ComponentDefinition[] | undefined
    if (content.tagName === 'guoling-chart') {
      const expression = chartExpressionSchema.parse(value)
      prepared = prepareProfessionalElement('chart', { chartType: expression.chartType,
        chart: { categories: expression.categories.map(label => ({ label })), series: expression.series } })
      const defaults = chartDataSchema.parse(prepared.data)
      prepared.data = jsonValueSchema.parse(chartDataSchema.parse({ ...defaults,
        ...(expression.title === undefined ? {} : { title: expression.title }),
        style: { ...defaults.style, ...expression.style },
      }))
    } else {
      const declaration = nativeDeclaration.parse(value)
      if (declaration.nativeType === 'choice') {
        const entry = createInteractionComponentPackage(normalizeInteractionInput('choice', declaration.inputs.choice))
        const example = entry.example.instances[entry.example.rootIds[0]!]!
        prepared = { definition: entry.definitions[example.definitionId]!, data: example.data }
        // Dependency definitions precede consumers for the assembly identity map.
        definitions = [entry.definitions[RECIPE_SUPPORT_ID]!, prepared.definition]
      } else if ('inputs' in declaration) prepared = prepareProfessionalElement(declaration.nativeType,
        parseProfessionalContentInputs(declaration.nativeType, declaration.inputs))
      else if (declaration.nativeType === 'table') {
        // Compatibility for the already supported explicit native-table declaration.
        // New short inputs use the branch above; arbitrary object data is never inferred.
        const content = tableContentInputSchema.safeParse(declaration.data)
        prepared = content.success ? prepareProfessionalElement('table', { table: content.data })
          : { definition: TABLE_DEFINITION, data: jsonValueSchema.parse(parseTableData(declaration.data)) }
      } else prepared = { definition: CHART_DEFINITION, data: jsonValueSchema.parse(chartDataSchema.parse(declaration.data)) }
    }
    return { kind: 'native', definition: prepared.definition, ...(definitions ? { definitions } : {}), draft: { definitionId: prepared.definition.id,
      name: object.label, data: prepared.data, frame: { ...object.frame, transform: [...object.frame.transform] },
      style: structuredClone(htmlObjectPaintStyle(object)),
    } }
  } catch (error) { return preserve(error instanceof Error ? error.message : String(error)) }
}

function declarationContent(node: DefaultTreeAdapterTypes.Element): ElementContent {
  return { kind: 'element', tagName: node.tagName, namespace: node.namespaceURI,
    attributes: Object.fromEntries(node.attrs.map(attribute => [attribute.name, attribute.value])),
    style: {}, pseudoElements: {}, children: node.childNodes.map(child => 'tagName' in child ? declarationContent(child)
      : { kind: child.nodeName === '#comment' ? 'comment' : 'text',
        text: child.nodeName === '#text' ? (child as DefaultTreeAdapterTypes.TextNode).value : '' }) }
}

/** Only validated data enter the layout probe. Conversion owns invalid declaration diagnostics. */
export function measuredChoiceData(node: DefaultTreeAdapterTypes.Element) {
  try {
    const declaration = nativeDeclaration.parse(declarationValue(declarationContent(node)))
    if (declaration.nativeType === 'choice') return normalizeInteractionInput('choice', declaration.inputs.choice)
  } catch { return undefined }
}

/** Only new drafts pass here. Keep the live program intact outside the exact
 * declaration ranges. Never acknowledge an empty element as a native object. */
export function resolveRetainedHtmlDeclarations(source: string, object: HtmlAssemblyObject,
  report?: (issue: ContentApplyDiagnostic) => void,
  adopt?: (slot: HtmlAssemblyObject, native: Extract<ProfessionalGraphicResult, { kind: 'native' }>) => void): string {
  if (!/<guoling-native\b/i.test(source)) return source
  const edits: { start: number; end: number; html: string }[] = []
  const visit = (node: DefaultTreeAdapterTypes.Node, path?: number[]): void => {
    if ('tagName' in node) {
      if (node.tagName === 'body') path = []
      // A script string, template or child document is not a declaration in this scope.
      if (['script', 'style', 'template', 'iframe', 'noscript'].includes(node.tagName)) return
      if (node.tagName === 'guoling-native' && node.namespaceURI === 'http://www.w3.org/1999/xhtml') {
        const key = path?.join('/')
        const slot = object.program?.nativeSlots?.find(item => item.sourcePath.join('/') === key)
        const declaration: HtmlAssemblyObject = { kind: 'web', label: node.tagName, sourcePath: path ?? object.sourcePath,
          frame: slot?.frame ?? object.frame, style: slot?.style ?? {}, pseudoElements: {}, content: declarationContent(node),
          children: [], decorations: [], sourceRegions: [] }
        const requested = typedProfessionalHtmlDraft(declaration)
        if (requested?.kind === 'native') {
          const location = node.sourceCodeLocation
          if (!location) throw new UnfulfilledNativeDeclarationError(object.sourcePath)
          let html: string
          if (slot && adopt) {
            adopt(declaration, requested)
            html = slot.placeholder
          } else if (requested.definition.id === TEXT_DEFINITION.id) {
            // Without an independent frame, keep the text at this DOM position.
            // The rendered, editable markup is its only remaining source.
            const text = textComponentHtml(textComponentDataSchema.parse(requested.draft.data))
            html = serializeOuter({ ...node, attrs: node.attrs.filter(attr => attr.name !== 'data-native'),
              childNodes: parseFragment(text).childNodes })
            report?.({ level: 'warning', code: 'html-professional-declaration-retained', sourcePath: declaration.sourcePath,
              message: '文字与周围内容共用布局，已在原位置保留可编辑文字和样式，未拆成独立对象。',
              line: location.startLine, column: location.startCol, repairable: true })
          } else throw new UnfulfilledNativeDeclarationError(object.sourcePath, location)
          edits.push({ start: location.startOffset, end: location.endOffset, html })
          return
        }
        if (requested?.kind === 'web') report?.({ ...requested.diagnostic,
          ...(node.sourceCodeLocation ? { line: node.sourceCodeLocation.startLine, column: node.sourceCodeLocation.startCol } : {}) })
      }
    }
    if ('childNodes' in node) node.childNodes.forEach((child, index) => visit(child, path && [...path, index]))
  }
  visit(parse(source, { sourceCodeLocationInfo: true }))
  for (const edit of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, edit.start) + edit.html + source.slice(edit.end)
  return source
}
