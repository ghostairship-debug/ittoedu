import type { ComponentDefinition, ComponentInstance, JsonObject } from '../../../shared/contracts/component-platform/project'
import { parseRecipeData } from '../../course/courseRecipeData'
import { choiceOptionLabel } from '../../course/courseRecipeRuntimeSource'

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
  if (typeof data.success !== 'string' || data.selectionMode === 'multiple') return
  const correctFeedback = data.success.trim().replace(/\s+/gu, ' ')
  if (!correctFeedback) return
  let texts: string[], correctIndex: number
  if (legacy) {
    if (data.contractVersion === 3 || typeof data.correct !== 'number') return
    texts = data.options as string[]
    correctIndex = data.correct
  } else {
    if (data.contractVersion !== 3 || data.graded !== true || data.selectionMode !== 'single') return
    const options = data.options as Array<{ id: string; text: string }>
    const [answerId] = data.correctOptionIds as string[]
    texts = options.map(option => option.text)
    correctIndex = options.findIndex(option => option.id === answerId)
  }
  const correct = { label: choiceOptionLabel(texts[correctIndex]!, correctIndex), feedback: data.success }
  if (texts.length < 2 || typeof data.failure !== 'string') return { correct }
  const incorrectFeedback = data.failure.trim().replace(/\s+/gu, ' ')
  if (!incorrectFeedback || incorrectFeedback === correctFeedback) return { correct }
  const incorrectIndex = correctIndex === 0 ? 1 : 0
  return { correct, incorrect: { label: choiceOptionLabel(texts[incorrectIndex]!, incorrectIndex), feedback: data.failure } }
}
