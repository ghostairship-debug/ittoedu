// @vitest-environment node
import { expect, it } from 'vitest'
import { navigationPosteriorRequirements, readNavigationPosteriorPlan } from '../e2e/helpers/navigationPosteriorPlan'

const observed = { description: 'Observed authored controls', steps: [
  { label: 'Continue', action: 'click', target: { role: 'button', name: '继续' }, expectRootIndex: 1 },
] }

it('preserves the original full-route, return and fallback defaults', () => {
  const plan = readNavigationPosteriorPlan(observed, 3)
  expect(navigationPosteriorRequirements(plan, ['one', 'two', 'three'])).toEqual({
    requiredVisited: ['one', 'two', 'three'], requireReturn: true, hostNavigation: undefined,
    requireFallbackAbsent: true, fallbackRequirementSource: 'legacy-default',
  })
})

it('lets an observed open work declare its local outcome without inferring a hidden host policy', () => {
  const open = { description: 'Local simulation', steps: [{ label: 'Observe local result', expectText: ['方案成本：6000元'] }],
    terminal: { requiredVisited: [0], requireReturn: false }, requireFallbackAbsent: false }
  const plan = readNavigationPosteriorPlan(open, 2)
  expect(navigationPosteriorRequirements(plan, ['program', 'reference'])).toEqual({
    requiredVisited: ['program'], requireReturn: false, hostNavigation: undefined,
    requireFallbackAbsent: false, fallbackRequirementSource: 'explicit-plan',
  })
  const hidden = readNavigationPosteriorPlan({ ...open, requireFallbackAbsent: true,
    terminal: { ...open.terminal, hostNavigation: 'intentionally-hidden' } }, 2)
  expect(navigationPosteriorRequirements(hidden, ['program', 'reference'])).toMatchObject({
    hostNavigation: 'intentionally-hidden', requireFallbackAbsent: true,
  })
})

it.each([
  { ...observed, steps: [] },
  { ...observed, steps: [{ label: 'No action or evidence' }] },
  { ...observed, steps: [{ label: 'No observed outcome', action: 'click', target: { text: '继续' } }] },
  { ...observed, steps: [{ label: 'Unobserved action', action: 'click', expectRootIndex: 0 }] },
  { ...observed, steps: [{ label: 'Invalid target', expectTarget: { name: '继续' } }] },
  { ...observed, steps: [{ label: 'Outside roots', expectRootIndex: 2 }] },
  { ...observed, terminal: { requiredVisited: [] } },
  { ...observed, terminal: { requiredVisited: [0, 0] } },
  { ...observed, terminal: { requiredVisited: [-1] } },
  { ...observed, terminal: { requiredVisited: [0.5] } },
  { ...observed, terminal: { requiredVisited: [2] } },
  { ...observed, terminal: { requireReturns: false } },
  { ...observed, terminal: { hostNavigation: 'none' } },
  { ...observed, requireFallbackAbsent: 'false' },
])('rejects an empty, ambiguous or out-of-range acceptance plan: %j', input => {
  expect(() => readNavigationPosteriorPlan(input, 2)).toThrow()
})
