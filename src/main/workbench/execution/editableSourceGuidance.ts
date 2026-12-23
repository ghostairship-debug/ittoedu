import { coursewarePlanningStage, selectedTaskSkill, type TaskCapabilitySelection } from '../../../shared/workbench/taskCapabilities'

export const EDITABLE_SOURCE_GUIDANCE = '效果相当时优先用容易直接修改的标准写法。常改的文字尽量保留为文字，重复数据和动作时长可用普通参数。复杂效果按作品需要自由实现。'

/** A new writer gets one preference. Existing drafts, imports and planning
 * keep their original instructions and never need to adopt a new format. */
export function suggestEditableSource(input: TaskCapabilitySelection & {
  documents?: readonly unknown[]; fileContext?: { references: readonly unknown[] }; contentOutput?: unknown
}) {
  return !input.documents?.length && !input.fileContext?.references.length && !input.contentOutput &&
    !coursewarePlanningStage(input) && !input.skills?.some(name =>
      ['build-courseware-project', 'edit-content'].includes(selectedTaskSkill(name).skill))
}
