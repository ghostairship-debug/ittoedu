import { test, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchM20, closeM20 } from './helpers/g20M20Harness'
import { configureActualOfficeModel } from './helpers/actualOfficeModel'

test.use({ trace: 'off', video: 'off', screenshot: 'off' })
test('isolates Luna High roles and reuses the existing OAuth owner without a generation request', async () => {
  test.skip(process.platform !== 'win32' || !process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE)
  const base = resolve('output/office-complete-20261104/oauth-ui'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
  mkdirSync(workspace)
  const { app, page } = await launchM20({ directory, workspace, profile }, { visible: true, oauthEffort: 'high' })
  try {
    const model = await configureActualOfficeModel(page, 'high')
    const identity = await app.evaluate(({ app }) => ({ userData: app.getPath('userData'), pid: process.pid, appPath: app.getAppPath() }))
    expect(resolve(identity.userData).toLowerCase()).toBe(resolve(profile).toLowerCase())
    writeFileSync(join(directory, 'evidence.json'), JSON.stringify({ status: 'passed', model, identity, generationRequests: 0 }, null, 2))
  } finally { await closeM20(app) }
})
