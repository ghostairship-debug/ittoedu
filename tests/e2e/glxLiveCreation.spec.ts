import { test,expect } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { launchM20, chooseM20Workspace, closeM20, m20Row } from './helpers/g20M20Harness'
import { active } from './helpers/glxDesktopFiles'
import { addExcelTrial } from './helpers/acceptanceExcel'
import { sendLive } from './helpers/glxLiveSend'

test.use({trace:'off',screenshot:'off',video:'off'})
test('ordinary GLX creation in an empty workspace',async({},info)=>{
  const base=process.env.ACC_BASE, name=process.env.GUOLING_CREATION_CASE
  test.skip(!name||!base||!process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE)
  if(!name||!base||!/^(rain|port|trial|deck)-G(-[a-z0-9]+)?$/.test(name))return
  test.setTimeout(525000)
  const task=name.split('-')[0], dir=join(base,name), workspace=join(dir,'workspace')
  mkdirSync(dir);mkdirSync(workspace)
  const marks:Record<string,number>={start:Date.now()}
  const prompt=JSON.parse(readFileSync(join(base,'cases.json'),'utf8'))[task].prompt
  const result:any={name,arm:'B',prompt,marks,actions:[]}
  const persist=()=>writeFileSync(join(dir,'run.json'),JSON.stringify(result,null,2))
  persist()
  if(task==='rain'||task==='deck')writeFileSync(join(workspace,'empty.txt'),'')
  if(task==='port')copyFileSync(join(base,'inputs','harbor.png'),join(workspace,'harbor.png'))
  if(task==='trial'){
    copyFileSync(join(base,'inputs','报名.xlsx'),join(workspace,'报名.xlsx'))
    result.prompt+='\n\n'+readFileSync(join(base,'inputs','workbook.txt'),'utf8').trimEnd()
    result.actions.push('原表工作副本和逐格文本')
  }
  const {app,page}=await launchM20({directory:info.outputDir,workspace,profile:info.outputPath('profile')},
    {oauthEffort:'high',oauthModel:'gpt-6-luna',oauthNativeConcurrency:'owner',windowTimeoutMs:60000})
  try{
    await chooseM20Workspace(app,page,workspace)
    const assistant=page.getByRole('region',{name:'创作助手',exact:true})
    const message=assistant.getByRole('textbox',{name:'给果铃AI发消息',exact:true})
    await expect(message).toBeEditable({timeout:20000})
    await expect(message).toHaveValue('')
    const config=assistant.getByRole('button',{name:'配置',exact:true})
    if(await config.isVisible())await config.click()
    await page.getByRole('button',{name:/^权限：/}).click()
    await page.getByRole('menu',{name:'权限模式',exact:true}).getByRole('menuitemradio',{name:/^完全访问（工作空间）/}).click()
    marks.ready=Date.now()
    if(task==='port'){
      await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]})},join(workspace,'harbor.png'))
      await assistant.getByRole('button',{name:'添加参考资料',exact:true}).click()
      await page.getByRole('menuitem',{name:/添加附件/}).click()
      await expect(assistant.getByRole('button',{name:/查看引用与附件.*harbor|移除附件 harbor\.png/}).first()).toBeVisible({timeout:25000})
      result.actions.push('添加附件 harbor.png')
    }
    if(task==='trial'){
      const prepared=await addExcelTrial(app,page,workspace,'乙班已报名人数')
      result.actions.push(...prepared.actions)
      result.prompt+='\n\n'+prepared.draft
      await page.getByRole('button',{name:'关闭 报名.xlsx',exact:true}).click()
      result.actions.push('关闭只读查看的原表副本，保留试算附件')
      await expect(page.locator('.office-sheet-editor')).toBeHidden()
    }
    marks.attached=Date.now()
    result.actions.push('普通发送')
    const editor=active(page), stage=editor.locator('.glx-surface-page[data-page-id]')
    const visible=async()=>{
      if (task==='deck') return stage.isVisible()
      // The authored program can be the page itself or a placed original.
      for (const original of await stage.locator('iframe.glx-frame:visible').all()) {
        if (await original.contentFrame().locator('body > :not(script,style,link):visible').first().isVisible()) return true
      }
      return false
    }
    const startVisible=expect.poll(visible,{timeout:385000}).toBe(true).then(()=>{marks.firstPaintSeen=Date.now();persist()}).catch(()=>{})
    await sendLive(app,page,dir,result)
    expect(result.status).toBe('completed')
    const glx=readdirSync(workspace).find(f=>f.endsWith('.glx'))
    if(glx){
      if(!await editor.isVisible()){
        const row=m20Row(page,glx)
        await expect(row).toBeVisible({timeout:15000})
        marks.openByUser=Date.now()
        await row.dblclick()
      }
      await expect.poll(visible,{timeout:15000}).toBe(true)
      await startVisible
      await page.screenshot({path:join(dir,'first-work.png'),timeout:5000})
    }
  }catch(e){
    result.error=String(e).slice(0,700);persist()
    await page.screenshot({path:join(dir,'failure.png'),timeout:4500}).catch(()=>{})
    throw e
  } finally{ await closeM20(app);marks.closed=Date.now();persist() }
})
