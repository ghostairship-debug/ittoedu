/** Repository Skills are the source of courseware authoring methods. The
 * capability generator bundles these named entries and their references. */
export const courseAgentMethodSkills = [
  { name: 'orchestrate-workflow' },
  { name: 'orchestrate-courseware', capabilityProfile: 'glx' },
  { name: 'build-courseware-project', capabilityProfile: 'glx' },
  { name: 'edit-content', capabilityProfile: 'glx' },
  { name: 'office-content', capabilityProfile: 'office' },
  { name: 'research-and-report' },
  { name: 'data-and-report' },
] as const

/** Shared product usage is independently readable; it is not a content method prerequisite. */
export const courseAgentBundledSkills = [
  ...courseAgentMethodSkills,
  { name: 'workbench-usage', capabilityProfile: 'glx' },
] as const
