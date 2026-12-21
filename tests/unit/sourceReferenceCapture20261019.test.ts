import { expect, it } from 'vitest'
import { formalCreationScope, formalCreationReviewContent, formalCreationScopeChanged } from '../../src/core/tools/creationReviewScope'
import { firstPage, otherPage, opening, taskModel } from '../helpers/glxTaskProject'

it('recomputes dependency versions for user changes to modules and canvas blocks, independent of unrelated files', () => {
  const base = taskModel()
  const changed = (path: string, text: string) => taskModel(800, 'start', { [path]: Buffer.from(text) })
  expect(formalCreationScopeChanged(base, changed('pages/lib.js', 'export const count = 2'), 'start')).toBe(true)
  expect(formalCreationScopeChanged(base, changed('card.html', '<p>新卡</p>'), 'start')).toBe(true)
  expect(formalCreationScopeChanged(base, changed('pages/secret.js', 'const x = 1'), 'start')).toBe(false)
  const current = changed('pages/app.js', 'const standalone = true')
  expect(formalCreationScope(current, 'start').paths.has('pages/lib.js')).toBe(false)
  expect(formalCreationReviewContent(current, 'start').sources['pages/app.js']).toBe('const standalone = true')
})

it('keeps iframe dependencies in stale-render checks but does not disclose other pages or their modules to a scoped worker', () => {
  const linked = { [firstPage]: Buffer.from(opening + '<iframe src="other.html"></iframe>') }
  const base = taskModel(800, 'start', linked)
  const next = taskModel(800, 'start', { ...linked, [otherPage]: Buffer.from('<p>旁页已改</p>') })
  expect(formalCreationScopeChanged(base, next, 'start')).toBe(true)
  const visible = formalCreationScope(base, 'start').paths
  expect(visible.has(otherPage)).toBe(false)
  expect(visible.has('pages/secret.js')).toBe(false)
  expect(JSON.stringify(formalCreationReviewContent(base, 'start'))).not.toMatch(/旁页私稿|privateDraft/)
})
