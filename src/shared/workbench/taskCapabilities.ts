import { z } from 'zod'
import { courseAgentBundledSkills } from '../courseAgentSkills'

/** Disclosure choices only. They never add a file, document, model or tool grant. */
export const taskCapabilityProfileSchema = z.enum(['general', 'glx', 'office'])
export type TaskCapabilityProfile = z.infer<typeof taskCapabilityProfileSchema>
export const taskCapabilitySelectionSchema = z.object({
  capabilityProfile: taskCapabilityProfileSchema.optional(),
  skills: z.array(z.string().trim().min(1).max(200)).optional()
    .describe('Skill names or name#references/file.md for explicitly selected references read before the task starts.'),
}).strict()
export type TaskCapabilitySelection = z.infer<typeof taskCapabilitySelectionSchema>

export function selectedTaskSkill(selector: string): { skill: string; path: string } {
  const reference = /^([^#]+)#(references\/.+)$/.exec(selector)
  return reference ? { skill: reference[1]!, path: reference[2]! } : { skill: selector, path: 'SKILL.md' }
}

/** Existing bundled metadata owns domain membership; no task-text classifier is involved. */
export function skillCapabilityProfile(name: string): TaskCapabilityProfile | undefined {
  const identity = name.startsWith('user/') || name.startsWith('workspace/') ? name.slice(name.indexOf('/') + 1) : name
  const skill = courseAgentBundledSkills.find(entry => entry.name === identity)
  return skill && 'capabilityProfile' in skill ? skill.capabilityProfile : undefined
}

export function taskSkillVisible(entry: { name: string; capabilityProfile?: TaskCapabilityProfile }, selection?: TaskCapabilitySelection): boolean {
  // Catalogs without a task selection remain complete for menus and external discovery.
  if (!selection) return true
  if (selection.skills?.some(selector => selectedTaskSkill(selector).skill === entry.name)) return true
  const profile = entry.capabilityProfile ?? skillCapabilityProfile(entry.name)
  return !profile || profile === 'general' || profile === (selection.capabilityProfile ?? 'general')
}

export function profileSkillNames(profile: TaskCapabilityProfile): string[] {
  return courseAgentBundledSkills.filter(entry => skillCapabilityProfile(entry.name) === profile).map(entry => entry.name)
}
