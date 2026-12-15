import { test } from '@playwright/test'
import { runStructureStory } from './helpers/glxStructureStory'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test('story directory edits one ending and both uses of one option, then replays all branches', async ({}, info) => {
  const file = process.env.GLX_FILE, dir = process.env.GLX_RECEIPT
  test.skip(!file || !dir)
  if (!file || !dir) return
  test.setTimeout(240_000)
  await runStructureStory(info, file, dir)
})
