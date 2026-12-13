import { z } from 'zod'
import { nanoid } from 'nanoid'
import type { ComponentInstance, CourseProjectV10, JsonObject } from '../../shared/contracts/component-platform/project'
import type { ComponentLibraryEntry } from '../../shared/contracts/component-platform/library'
import { prepareComponentLibraryInsertion } from '../components/library'
import { captureComponentOperation } from '../drivers/courseV10Operations'
import { parseRecipeData, recipeDataSchema, type RecipeMechanism } from './courseRecipeData'
import { recipeRuntimeSource, recipeSupportSource, RECIPE_SUPPORT_ID, RECIPE_SUPPORT_IMPORT } from './courseRecipeRuntimeSource'

export const feedbackSchema = z.object({ success: z.string().optional(), failure: z.string().optional() }).strict()
const choiceFields = z.object({
  prompt: z.string().optional(),
  selectionMode: z.enum(['single', 'multiple']).optional().describe('省略时按正确答案数量推导；非评分选择默认单选。'),
  feedback: feedbackSchema.optional(),
}).strict()
const traits = z.array(z.string().trim().min(1)).min(1)
const choiceInputs = z.union([
  choiceFields.extend({
    options: z.array(z.object({ text: z.string().min(1), correct: z.boolean().optional(), feedback: z.string().optional() }).strict()).min(2),
    graded: z.boolean().optional().describe('默认评分；无正确答案的调查/偏好选择必须显式 graded:false。'),
  }),
  choiceFields.extend({
    rule: z.object({ traits, match: z.enum(['all', 'any', 'exactlyOne']), not: z.boolean().optional() }).strict()
      .describe('按列出的属性判断全部、至少一个或恰好一个。选不符合整条规则的项时加 not:true。'),
    options: z.array(traits).min(2).describe('每项写一组可见属性，按完整名称匹配。'),
    graded: z.literal(true).optional(),
  }),
])

/** Resolve the visible evidence before applying the question's polarity. Only ordinary choice v3 data is saved. */
function choiceOptions(value: z.infer<typeof choiceInputs>) {
  if (!('rule' in value)) return value.options
  const { rule } = value, keys = [...new Set(rule.traits)]
  return value.options.map(attributes => {
    const present = keys.filter(key => attributes.includes(key)), missing = keys.filter(key => !attributes.includes(key))
    const matches = rule.match === 'all' ? !missing.length : rule.match === 'any' ? present.length > 0 : present.length === 1
    const evidence = present.length && missing.length ? '有' + present.join('、') + '，没有' + missing.join('、')
      : keys.join('、') + (keys.length > 1 ? '都' : '') + (present.length ? '有' : '没有')
    return { text: attributes.join(' · '), correct: rule.not ? !matches : matches, feedback: evidence + '。' }
  })
}

export const choiceInputSchema = choiceInputs.superRefine((value, context) => {
  const answers = choiceOptions(value).filter(option => option.correct === true).length
  if (value.graded !== false && !answers) context.addIssue({ code: 'custom', path: ['options'], message: 'rule' in value
    ? '按当前属性规则没有可选答案，请核对属性名和是否反选。' : '评分选择题须明确至少一个 correct:true；非评分选择请指定 graded:false。' })
  if (value.graded === false && answers) context.addIssue({ code: 'custom', path: ['options'], message: '非评分选择不指定正确答案。' })
  if (value.selectionMode === 'single' && answers > 1) context.addIssue({ code: 'custom', path: ['selectionMode'], message: '多个正确答案需要 multiple。' })
})
export const revealInputSchema = z.object({ prompt: z.string().optional(), steps: z.array(z.string()).min(1),
  initialStep: z.number().int().nonnegative().optional(),
}).strict().superRefine((value, context) => {
  if (value.initialStep !== undefined && value.initialStep > value.steps.length)
    context.addIssue({ code: 'custom', path: ['initialStep'], message: '初始显示步数不能超过步骤数。' })
})
export const sortInputSchema = z.object({ prompt: z.string().optional(), items: z.array(z.string().min(1)).min(2),
  correctOrder: z.array(z.number().int().positive()).optional().describe('正确顺序对应 items 从 1 开始的序号；省略时 items 本身就是正确顺序。'),
  feedback: feedbackSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.correctOrder && (value.correctOrder.length !== value.items.length || new Set(value.correctOrder).size !== value.items.length
    || value.correctOrder.some(index => index > value.items.length)))
    context.addIssue({ code: 'custom', path: ['correctOrder'], message: '正确顺序须恰好包含全部项目序号。' })
})
export const variableInputSchema = z.object({ prompt: z.string().optional(), min: z.number().finite(), max: z.number().finite(),
  multiplier: z.number().finite().describe('实际业务关系：结果 = 变量 × multiplier；软件不补样例倍数。'),
  step: z.number().finite().positive().optional(), value: z.number().finite().optional(),
  variableLabel: z.string().optional(), resultLabel: z.string().optional(), unit: z.string().optional(), resultUnit: z.string().optional(),
  stateKey: z.string().min(1).optional(),
}).strict().superRefine((value, context) => {
  if (value.max <= value.min) context.addIssue({ code: 'custom', path: ['max'], message: '最大值须大于最小值。' })
  if (value.value !== undefined && (value.value < value.min || value.value > value.max))
    context.addIssue({ code: 'custom', path: ['value'], message: '初始值须在声明范围内。' })
})
export const interactionBusinessInputSchemas = { choice: choiceInputSchema, reveal: revealInputSchema, sort: sortInputSchema, variable: variableInputSchema }
export type InteractionKind = keyof typeof interactionBusinessInputSchemas
export const isInteractionKind = (kind: string): kind is InteractionKind => Object.hasOwn(interactionBusinessInputSchemas, kind)

export const normalizeInteractionFeedback = (value?: z.infer<typeof feedbackSchema>) => ({ success: value?.success ?? '回答正确！', failure: value?.failure ?? '再想一想。' })

/** Business facts enter once; generated identities remain stable in the saved author data. */
export function normalizeInteractionInput(kind: InteractionKind, input: unknown, options: { createId?: () => string } = {}): JsonObject {
  const createId = options.createId ?? nanoid
  if (kind === 'choice') {
    const value = choiceInputSchema.parse(input), items = choiceOptions(value), ids = items.map(() => `option_${createId()}`)
    const correctOptionIds = ids.filter((_id, index) => items[index].correct === true)
    const selectionMode = value.selectionMode ?? (correctOptionIds.length > 1 ? 'multiple' : 'single')
    const messages = normalizeInteractionFeedback(value.feedback)
    return { mode: kind, contractVersion: 3, ...(value.prompt !== undefined ? { prompt: value.prompt } : {}),
      options: items.map(({ text, correct, feedback }, index) => {
        // The runtime supplies the overall verdict for multiple answers. A single answer displays its detail alone.
        if ('rule' in value) feedback = (selectionMode === 'multiple' ? text + '：' : correct ? messages.success : messages.failure) + feedback
        return { id: ids[index], text, ...(feedback !== undefined ? { feedback } : {}) }
      }), correctOptionIds, graded: value.graded ?? true, selectionMode, ...messages }
  }
  if (kind === 'reveal') {
    const value = revealInputSchema.parse(input)
    return { ...value, mode: kind, initialStep: value.initialStep ?? 0 }
  }
  if (kind === 'sort') {
    const value = sortInputSchema.parse(input), items = value.items.map(text => ({ id: `item_${createId()}`, text }))
    return { mode: kind, ...(value.prompt !== undefined ? { prompt: value.prompt } : {}), items,
      correctOrder: (value.correctOrder ?? items.map((_item, index) => index + 1)).map(index => items[index - 1].id), ...normalizeInteractionFeedback(value.feedback) }
  }
  const value = variableInputSchema.parse(input)
  return { ...value, mode: kind, value: value.value ?? value.min, step: value.step ?? Number(((value.max - value.min) / 100).toPrecision(8)) }
}

export const SORT_COMPONENT_ID = 'com.ittoedu.teaching.sort-order'
/** Source and dependency packaging belongs to the mechanism, independently of page recipes. */
export function createInteractionComponentPackage(data: JsonObject, options: { eventMode?: 'choice.change' | 'legacy-answer' } = {}): ComponentLibraryEntry {
  const mechanism = data.mode as RecipeMechanism, values = structuredClone(parseRecipeData(data, mechanism))
  const canonicalChoice = mechanism === 'choice' && values.contractVersion === 3
  const legacyAnswer = canonicalChoice && options.eventMode === 'legacy-answer'
  const id = mechanism === 'sort' ? SORT_COMPONENT_ID : `com.ittoedu.teaching.${mechanism}${canonicalChoice ? '.v3' : ''}${legacyAnswer ? '.legacy-answer' : ''}`
  const title = mechanism === 'sort' ? '拖拽排序' : mechanism === 'classify' ? '拖拽分类' : mechanism === 'match' ? '拖拽匹配' : mechanism === 'choice' ? '选择与反馈' : mechanism === 'variable' ? '连续变量联动' : mechanism === 'background' ? '图形与动态背景' : '逐步揭示'
  const sharedKey = ['variable', 'background'].includes(mechanism) && typeof values.stateKey === 'string' ? values.stateKey.trim() : ''
  if (mechanism === 'variable' || mechanism === 'background') delete values.stateKey
  const instance: ComponentInstance = { id: 'example', definitionId: id, name: '教学互动', data: values,
    frame: { width: 640, height: 360, transform: [1, 0, 0, 1, 0, 0] },
    ...(sharedKey ? { stateBindings: { [mechanism === 'variable' ? 'value' : 'intensity']: sharedKey } } : {}) }
  return { schemaVersion: 2, id, title, definitions: {
    [id]: { id, role: 'content', version: canonicalChoice ? '3.0.0' : '2.0.0', title, dataSchema: recipeDataSchema(mechanism, canonicalChoice),
      implementation: { kind: 'source', language: 'javascript', source: recipeRuntimeSource(mechanism, canonicalChoice, legacyAnswer), moduleBindings: { [RECIPE_SUPPORT_IMPORT]: RECIPE_SUPPORT_ID } } },
    [RECIPE_SUPPORT_ID]: { id: RECIPE_SUPPORT_ID, role: 'behavior', version: '2.0.0', title: '互动数据检查与数值工具',
      implementation: { kind: 'source', language: 'javascript', source: recipeSupportSource } },
  }, example: { rootIds: [instance.id], instances: { [instance.id]: instance } }, assets: {}, resources: { assets: {}, components: {} },
    ...(sharedKey ? { logic: { courseState: [{ key: sharedKey, valueType: 'number', defaultValue: Number(mechanism === 'variable' ? values.value : values.intensity ?? .3) }], navigationGuards: [] } } : {}) }
}

/** Explicit shared state binds an existing declaration; independent library copies still remap it. */
export function prepareInteractionComponentInsertion(project: CourseProjectV10, entry: ComponentLibraryEntry,
  options: Parameters<typeof prepareComponentLibraryInsertion>[2]) {
  const declaration = entry.logic?.courseState[0], existing = declaration && project.logic?.courseState.find(value => value.key === declaration.key)
  if (!existing) return { ...prepareComponentLibraryInsertion(project, entry, options), readPaths: [] as string[][] }
  if (existing.valueType !== 'number') throw new Error(`共享状态“${existing.key}”不是数值，不能绑定该互动。`)
  const input = structuredClone(entry), bindings = input.example.instances.example.stateBindings
  delete input.logic; delete input.example.instances.example.stateBindings
  const prepared = prepareComponentLibraryInsertion(project, input, options)
  const readPaths = [['logic', 'courseState', String(project.logic!.courseState.indexOf(existing))]]
  return { ...prepared, readPaths, command: captureComponentOperation(project, [...prepared.command.edits,
    { type: 'instance.patch', instanceId: prepared.rootIds[0], patch: { stateBindings: bindings } },
  ], readPaths) }
}
