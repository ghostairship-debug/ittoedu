import { test, expect } from '@playwright/test'
import { join, resolve } from 'node:path'
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { chooseM20Workspace, closeM20, launchM20 } from './helpers/g20M20Harness'
import { openM23Html } from './helpers/g20M23Harness'
import { exportOffline } from './helpers/acceptancePage'

test('reopen revised source and export with no conversation', async ({}, info) => {
  const dir=process.env.GUOLING_REEXPORT_DIR
  if(!dir) return test.skip()
  test.setTimeout(100000)
  const workspace=info.outputPath('workspace'), file=resolve(dir,'page.html')
  expect(existsSync(file)).toBe(false)
  mkdirSync(join(workspace,'assets'),{recursive:true})
  copyFileSync(join(dir,'source','index.html'),join(workspace,'index.html'))
  for (const asset of readdirSync(join(dir,'source','assets')))
    copyFileSync(join(dir,'source','assets',asset),join(workspace,'assets',asset))
  const {app,page}=await launchM20({ directory:info.outputDir,workspace,profile:info.outputPath('profile') })
  try {
    await chooseM20Workspace(app,page,workspace)
    await openM23Html(page,'index.html')
    console.log(await exportOffline(app,page,'index.html',file))
  } finally { await closeM20(app) }
})
