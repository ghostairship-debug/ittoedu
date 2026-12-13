import type { JsonObject } from '../../shared/contracts/component-platform/project'

export type RecipeMechanism = 'reveal' | 'choice' | 'sort' | 'classify' | 'match' | 'variable' | 'background'

/** Self-contained: this same parser is copied into the ordinary saved support module.
 * It validates only data consumed by new default recipes, not arbitrary author Source. */
export function parseRecipeData(value: unknown, mechanism: RecipeMechanism): JsonObject {
  const fail = (path: string, expected: string): never => { throw new Error(`${path} 应为${expected}；请修改该字段或同步修改组件源码。`) }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('data', '对象')
  const data = value as JsonObject
  if (data.mode !== mechanism) fail('data.mode', `当前源码对应的 ${mechanism}`)
  const text = (key: string) => { if (data[key] !== undefined && typeof data[key] !== 'string') fail(`data.${key}`, '字符串') }
  const number = (key: string, fallback?: number): number => {
    const next = data[key] === undefined ? fallback : data[key]
    if (typeof next !== 'number' || !Number.isFinite(next)) return fail(`data.${key}`, '有限数值')
    return next
  }
  const array = (key: string): unknown[] => Array.isArray(data[key]) ? data[key] as unknown[] : fail(`data.${key}`, '数组')
  const strings = (key: string): string[] => array(key).map((item, index) => typeof item === 'string' ? item : fail(`data.${key}[${index}]`, '字符串'))
  for (const key of ['success', 'failure', 'stateKey', 'prompt']) text(key)
  if (mechanism === 'reveal') {
    const steps = strings('steps'), initial = number('initialStep', 0)
    if (!Number.isInteger(initial) || initial < 0 || initial > steps.length) fail('data.initialStep', `0—${steps.length} 的整数`)
  } else if (mechanism === 'choice') {
    if (data.contractVersion === 3) {
      const options = array('options').map((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return fail(`data.options[${index}]`, '含 id、text 的对象')
        const option = item as Record<string, unknown>
        if (typeof option.id !== 'string' || !option.id) fail(`data.options[${index}].id`, '非空字符串')
        if (typeof option.text !== 'string') fail(`data.options[${index}].text`, '字符串')
        if (option.feedback !== undefined && typeof option.feedback !== 'string') fail(`data.options[${index}].feedback`, '字符串')
        return option
      })
      const ids = options.map(option => option.id), answers = strings('correctOptionIds')
      if (options.length < 2 || new Set(ids).size !== ids.length) fail('data.options', '至少两个身份不重复的选项')
      if (!['single', 'multiple'].includes(String(data.selectionMode))) fail('data.selectionMode', 'single 或 multiple')
      if (typeof data.graded !== 'boolean') fail('data.graded', '布尔值')
      if (new Set(answers).size !== answers.length || answers.some(id => !ids.includes(id))) fail('data.correctOptionIds', '不重复且指向现有选项身份的答案集合')
      if (data.graded && !answers.length) fail('data.correctOptionIds', '评分题的非空答案集合')
      if (!data.graded && answers.length) fail('data.correctOptionIds', '非评分选择的空答案集合')
      if (data.selectionMode === 'single' && answers.length > 1) fail('data.correctOptionIds', '单选题的一个答案身份')
      return data
    }
    const options = strings('options'), multiple = data.selectionMode === 'multiple'
    if (data.selectionMode !== undefined && !['single', 'multiple'].includes(String(data.selectionMode))) fail('data.selectionMode', 'single 或 multiple')
    const answers = multiple && data.correctIndices !== undefined ? array('correctIndices') : [number('correct')]
    if (!answers.length || new Set(answers).size !== answers.length) fail(multiple ? 'data.correctIndices' : 'data.correct', '不重复且非空的有效选项序号')
    answers.forEach((item, index) => {
      if (typeof item !== 'number' || !Number.isInteger(item) || item < 0 || item >= options.length)
        fail(multiple && data.correctIndices !== undefined ? `data.correctIndices[${index}]` : 'data.correct', `0—${options.length - 1} 的整数`)
    })
  } else if (['sort', 'classify', 'match'].includes(mechanism)) {
    const items = array('items').map((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return fail(`data.items[${index}]`, '含 id、text 的对象')
      const row = item as Record<string, unknown>
      if (typeof row.id !== 'string' || !row.id) fail(`data.items[${index}].id`, '非空字符串')
      if (typeof row.text !== 'string') fail(`data.items[${index}].text`, '字符串')
      return row
    })
    const ids = items.map(item => item.id)
    if (new Set(ids).size !== ids.length) fail('data.items', '身份不重复的项目数组')
    if (mechanism === 'sort') {
      const order = strings('correctOrder')
      if (order.length !== ids.length || new Set(order).size !== ids.length || order.some(id => !ids.includes(id))) fail('data.correctOrder', '恰好包含全部项目身份的数组')
    } else {
      const groups = strings('groups')
      if (new Set(groups).size !== groups.length) fail('data.groups', '不重复的分类名称数组')
      items.forEach((item, index) => { if (typeof item.group !== 'string' || !groups.includes(item.group)) fail(`data.items[${index}].group`, '已声明的分类名称') })
    }
  } else if (mechanism === 'variable') {
    const min = number('min'), max = number('max'), step = number('step'), current = number('value')
    number('multiplier', 1)
    if (min >= max) fail('data.max', '大于 data.min 的数值')
    if (step <= 0) fail('data.step', '正数')
    if (current < min || current > max) fail('data.value', `[${min}, ${max}] 范围内的数值`)
    for (const key of ['variableLabel', 'resultLabel', 'unit', 'resultUnit']) text(key)
  } else if (mechanism === 'background') {
    const intensity = number('intensity', .3)
    if (intensity < 0 || intensity > 1) fail('data.intensity', '0—1 的数值')
    if (data.dynamic !== undefined && typeof data.dynamic !== 'boolean') fail('data.dynamic', '布尔值')
    if (data.pattern !== undefined && !['gradient', 'grid', 'dots'].includes(String(data.pattern))) fail('data.pattern', 'gradient、grid 或 dots')
    for (const key of ['colorStart', 'colorEnd', 'eventName']) text(key)
  } else fail('data.mode', '受支持的配方机制')
  return data
}

/** Presentation metadata describes only this mechanism; author Source remains the actual consumer. */
export function recipeDataSchema(mechanism: RecipeMechanism, canonicalChoice = false): JsonObject {
  const string = (title: string): JsonObject => ({ title, type: 'string' })
  const number = (title: string): JsonObject => ({ title, type: 'number' })
  const strings = (title: string): JsonObject => ({ title, type: 'array', items: { type: 'string' } })
  const properties: JsonObject = { mode: { title: '机制类型', type: 'string', enum: [mechanism] } }
  if (mechanism === 'reveal') Object.assign(properties, { steps: strings('步骤'), initialStep: { title: '初始显示步数', type: 'integer', minimum: 0 } })
  else if (mechanism === 'choice' && canonicalChoice) Object.assign(properties, {
    contractVersion: { title: '互动合同', type: 'integer', enum: [3] }, prompt: string('题干'),
    options: { title: '选项', type: 'array', items: { type: 'object', properties: { id: string('稳定身份'), text: string('文字'), feedback: string('选中反馈') }, required: ['id', 'text'] } },
    selectionMode: { title: '单选 / 多选', type: 'string', enum: ['single', 'multiple'] }, graded: { title: '评分', type: 'boolean' },
    correctOptionIds: strings('正确答案身份'),
  })
  else if (mechanism === 'choice') Object.assign(properties, { options: strings('选项'), selectionMode: { title: '单选 / 多选', type: 'string', enum: ['single', 'multiple'] },
    correct: { title: '单选正确序号（从 0 开始）', type: 'integer', minimum: 0 }, correctIndices: { title: '多选正确序号（从 0 开始）', type: 'array', items: { type: 'integer', minimum: 0 } } })
  else if (['sort', 'classify', 'match'].includes(mechanism)) {
    properties.items = { title: '项目', type: 'array', items: { type: 'object', properties: { id: string('身份'), text: string('文字'), ...(mechanism === 'sort' ? {} : { group: string('分类') }) } } }
    if (mechanism === 'sort') properties.correctOrder = strings('正确顺序')
    else properties.groups = strings('分类 / 匹配目标')
  } else if (mechanism === 'variable') Object.assign(properties, {
    variableLabel: string('变量名称'), resultLabel: string('结果名称'), unit: string('变量单位'), resultUnit: string('结果单位'),
    min: number('最小值'), max: number('最大值'), step: number('调整步长'), value: number('初始值'), multiplier: number('固定倍数'),
  })
  else Object.assign(properties, { dynamic: { title: '动态背景', type: 'boolean' }, colorStart: { ...string('起始颜色'), format: 'color' },
    colorEnd: { ...string('结束颜色'), format: 'color' }, pattern: { title: '纹理', type: 'string', enum: ['gradient', 'grid', 'dots'] },
    intensity: { title: '背景强度', type: 'number', minimum: 0, maximum: 1 }, eventName: string('联动事件名称') })
  if (['choice', 'sort', 'classify', 'match'].includes(mechanism)) Object.assign(properties, { success: string('正确反馈'), failure: string('错误反馈') })
  return { type: 'object', properties }
}
