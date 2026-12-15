import { expect, test } from '@playwright/test'
import { constants, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeM20, launchM20 } from './helpers/g20M20Harness'
import { docState, mode, openLiveCanvas, screenshot } from './helpers/glxLiveCanvas'

test.use({ video: 'off', trace: 'off', screenshot: 'off' })
for (const kind of ['story','trial'] as const) {
  test('keep the author oriented in ' + kind, async ({}, info) => {
    const file = kind === 'story' ? process.env.GLX_STORY_FILE : process.env.GLX_TRIAL_FILE
    const dir = process.env.GLX_RECEIPT
    test.skip(!file || !dir)
    if (!file || !dir) return
    test.setTimeout(95_000)
    const workspace = join(dir,kind), name = kind + '.glx'
    mkdirSync(workspace,{recursive:true})
    copyFileSync(file,join(workspace,name),constants.COPYFILE_EXCL)
    const {app,page} = await launchM20({directory:info.outputDir,workspace,profile:info.outputPath('profile')})
    const shot = (label: string) => screenshot(app,page,dir,label)
    const record = (facts: object) => writeFileSync(join(dir,kind + '.json'),JSON.stringify(facts,null,2))
    try {
      const id = await openLiveCanvas(app,page,workspace,name)
      await mode(page,'编辑')
      const editor = page.locator('.course-editor-frame:visible')
      const toggle = editor.locator('[aria-controls="embedded-editor-structure"]')
      if(await toggle.getAttribute('aria-expanded')!=='true') await toggle.click()
      const tree = editor.getByTestId('program-directory')
      const frame = editor.locator('[data-program-viewport] iframe[title="组件内容"]').contentFrame()
      const initial = await docState(page,id)
      if(kind==='story') {
        await tree.getByRole('searchbox').fill('和小禾撑起伞')
        const rows = tree.locator('button[data-kind="scene"]')
        await expect(rows).toHaveCount(2)
        await rows.first().click()
        await expect(frame.locator('#story')).toContainText('移到屋檐下')
        const scope = page.getByTestId('program-shared-scope')
        await scope.click()
        const menu = page.getByRole('menu',{name:'共用这段文字的位置'})
        const paths = await menu.getByRole('menuitem').allTextContents()
        expect(paths).toHaveLength(2)
        await shot('scope')
        await menu.getByRole('menuitem').last().click()
        await expect(frame.locator('#story')).toContainText('你敲了值班窗')
        await expect(rows.last()).toHaveAttribute('aria-current','location')
        await expect(scope).toContainText('2 个位置共用')
        await shot('other-branch')
        expect(await docState(page,id)).toEqual(initial)
        record({paths,dirty:initial.dirty,revision:initial.revision})
      } else {
        await tree.getByRole('searchbox').fill('合计')
        const trial = tree.locator('button[data-kind="trial"]')
        await frame.locator('#try-title').waitFor()
        await tree.getByRole('searchbox').press('Enter')
        await expect(trial).toHaveAttribute('aria-current','location')
        const tab = editor.getByRole('tab',{name:'属性',exact:true})
        if(await tab.getAttribute('aria-expanded')!=='true') await tab.click()
        const input = editor.getByTestId('glx-trial-properties').getByRole('combobox',{name:'试算输入 C3'})
        await expect(input).toHaveValue('23')
        const pos = () => frame.locator('#try-title').evaluate(el=>({scroll:window.scrollY,y:el.getBoundingClientRect().top}))
        await expect.poll(async()=>(await pos()).scroll).toBeGreaterThan(100)
        await shot('before')
        const before = await pos()
        await input.selectOption('24')
        const number = frame.locator('iframe').first().contentFrame().locator('[data-trial-input="C3"] input[type=number]')
        await expect(number).toHaveValue('24')
        await expect.poll(async()=>Math.abs((await pos()).scroll-before.scroll)).toBeLessThan(3)
        await shot('after')
        const after = await pos()
        expect(Math.abs(after.scroll-before.scroll)).toBeLessThan(3)
        expect((await docState(page,id)).undoDepth).toBe(initial.undoDepth+1)
        await editor.getByTestId('top-toolbar').getByRole('button',{name:'撤销',exact:true}).click()
        await expect(number).toHaveValue('23')
        await expect.poll(async()=>Math.abs((await pos()).scroll-before.scroll)).toBeLessThan(3)
        const undo = await pos()
        record({before,after,undo})
      }
    } catch(error) {await shot(kind+'-failure').catch(()=>{});throw error}
    finally {await closeM20(app)}
  })
}
