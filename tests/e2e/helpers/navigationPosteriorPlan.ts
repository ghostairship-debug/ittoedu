import { z } from 'zod'
// Preserve the two recorded expectations on existing posterior plans.
const projectHostNavigationSchema = z.enum(['auto', 'intentionally-hidden'])

const nonempty = z.string().refine(value => value.trim().length > 0, 'Expected nonempty observed text')
const matchSchema = z.object({
  role: z.enum(['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox']).optional(),
  name: nonempty.optional(), label: nonempty.optional(), text: nonempty.optional(), selector: nonempty.optional(),
}).strict().refine(match => Boolean(match.role || match.label || match.text || match.selector),
  'A target requires an observed selector, role, label or text')
const stepSchema = z.object({
  label: nonempty, target: matchSchema.optional(), action: z.enum(['click', 'fill', 'check', 'uncheck', 'select']).optional(),
  value: z.string().optional(), expectRootIndex: z.number().int().nonnegative().optional(),
  expectText: z.array(nonempty).optional(), expectTarget: matchSchema.optional(),
  expectValues: z.array(z.object({ target: matchSchema, value: z.string() }).strict()).optional(),
  expectAttributes: z.array(z.object({ target: matchSchema, name: nonempty, value: z.string() }).strict()).optional(),
  evidence: z.enum(['navigation', 'over-budget-retains-selection', 'budget-change-retains-selection', 'suggestion-input']).optional(),
}).strict().refine(step => !step.action || Boolean(step.target), 'An action requires an observed target')
  .refine(step => Boolean(step.action || step.expectRootIndex !== undefined || step.expectText?.length || step.expectTarget || step.expectValues?.length || step.expectAttributes?.length),
    'A step must act or assert an observed result')
const planSchema = z.object({
  description: nonempty, steps: z.array(stepSchema).min(1), requireFallbackAbsent: z.boolean().optional(),
  terminal: z.object({
    requiredVisited: z.array(z.number().int().nonnegative()).min(1).optional(),
    requireReturn: z.boolean().optional(), hostNavigation: projectHostNavigationSchema.optional(),
  }).strict().optional(),
}).strict().refine(plan => plan.steps.some(step => step.expectRootIndex !== undefined || step.expectText?.length || step.expectTarget || step.expectValues?.length || step.expectAttributes?.length),
  'A posterior plan requires an observed outcome assertion')

export type NavigationPosteriorMatch = z.infer<typeof matchSchema>
export type NavigationPosteriorPlan = z.infer<typeof planSchema>

/** Post-hoc expectations only; this parser cannot author content or infer a navigation design. */
export function readNavigationPosteriorPlan(value: unknown, rootCount: number): NavigationPosteriorPlan {
  if (!Number.isSafeInteger(rootCount) || rootCount < 1) throw new Error('Expected a positive authored root count')
  const plan = planSchema.parse(value)
  const required = plan.terminal?.requiredVisited
  if (required && new Set(required).size !== required.length) throw new Error('terminal.requiredVisited must not repeat a root index')
  for (const index of [...(required ?? []), ...plan.steps.flatMap(step => step.expectRootIndex === undefined ? [] : [step.expectRootIndex])]) {
    if (index >= rootCount) throw new Error(`Posterior root index ${index} is outside the ${rootCount} authored roots`)
  }
  return plan
}

export function navigationPosteriorRequirements(plan: NavigationPosteriorPlan, rootIds: readonly string[]) {
  return {
    requiredVisited: (plan.terminal?.requiredVisited ?? rootIds.map((_, index) => index)).map(index => rootIds[index]),
    requireReturn: plan.terminal?.requireReturn ?? true,
    hostNavigation: plan.terminal?.hostNavigation,
    requireFallbackAbsent: plan.requireFallbackAbsent ?? true,
    fallbackRequirementSource: plan.requireFallbackAbsent === undefined ? 'legacy-default' as const : 'explicit-plan' as const,
  }
}
