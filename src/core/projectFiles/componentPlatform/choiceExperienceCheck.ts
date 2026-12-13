import type { ComponentDefinition, ComponentInstance, JsonObject } from '../../../shared/contracts/component-platform/project'
import { parseRecipeData } from '../../course/courseRecipeData'
import { choiceFeedback, choiceOptionLabel } from '../../course/courseRecipeRuntimeSource'

type OptionCheck = { label: string; feedback: string }

/** The saved choice declares the expected outcome. The actual click and feedback are checked in the player. */
export function authoredChoiceExperienceCheck(instance: ComponentInstance, definition: ComponentDefinition | undefined):
  { correct: OptionCheck; incorrect?: OptionCheck } | undefined {
  if (!definition || definition.id !== instance.definitionId || definition.role !== 'content' || instance.implementationOverride) return
  const packageId = definition.library?.packageId ?? definition.id
  const legacy = packageId === 'com.ittoedu.teaching.choice'
  if (!legacy && packageId !== 'com.ittoedu.teaching.choice.v3' && packageId !== 'com.ittoedu.teaching.choice.v3.legacy-answer') return
  let data: JsonObject
  try { data = parseRecipeData(instance.data, 'choice') } catch { return }
  if (data.selectionMode === 'multiple') return
  let options: { text: string; feedback?: string }[], correctIndex: number
  if (legacy) {
    if (data.contractVersion === 3 || typeof data.correct !== 'number') return
    options = (data.options as string[]).map(text => ({ text }))
    correctIndex = data.correct
  } else {
    if (data.contractVersion !== 3 || data.graded !== true || data.selectionMode !== 'single') return
    const stable = data.options as Array<{ id: string; text: string; feedback?: string }>
    const [answerId] = data.correctOptionIds as string[]
    options = stable
    correctIndex = stable.findIndex(option => option.id === answerId)
  }
  const checks = options.map((option, index) => {
    const fallback = index === correctIndex ? data.success : data.failure
    return { label: choiceOptionLabel(option.text, index), feedback: choiceFeedback([option], typeof fallback === 'string' ? fallback : '') }
  })
  const correct = checks[correctIndex]!
  if (!correct.feedback.trim()) return
  const normalized = (value: string) => value.trim().replace(/\s+/gu, ' ')
  const incorrect = checks.find(option => option.feedback.trim() && normalized(option.feedback) !== normalized(correct.feedback))
  return incorrect ? { correct, incorrect } : { correct }
}
