import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startObserve } from './glxLiveObserve'
import { OPENAI_PLAN_BASE_URL } from '../../../src/shared/workbench/modelRouting'
import { limitedCreationAccounting } from './limitedCreationObservation20261110'

export async function sendLive(app: ElectronApplication, page: Page, dir: string, result: any) {
  const marks = result.marks
  const persist = () => writeFileSync(join(dir,'run.json'), JSON.stringify(result,null,2))
  const assistant = result.card ? page.getByRole('dialog', {name:/^AI 修改：/}).filter({visible:true}).last() : page.getByRole('region', {name:'创作助手',exact:true})
  const message = assistant.getByRole('textbox',{name:result.card?'AI 修改要求':'给果铃AI发消息',exact:true})
  const send = assistant.getByRole('button',{name:result.directText?'只改文字':'发送',exact:true})
  result.model = await page.evaluate(async planBase => {
    const settings = await window.desktopAPI.executionSettings!.read()
    const role = settings.profile.roles.conversation!, owner=settings.connections.find(i=>i.connection.id===role.connectionId)!
    return {model:role.model,effort:(role.parameters?.reasoning as any)?.effort,provider:owner.connection.provider,
      protocol:owner.connection.protocol,enabled:owner.hasCredential && !owner.revoked,
      subscribed:owner.connection.auth.kind === 'oauth' && owner.connection.billing.kind === 'subscription' &&
        (owner.connection.protocol === 'chatgpt-responses' || owner.connection.protocol === 'openai-responses' && owner.connection.baseURL === planBase)}
  }, OPENAI_PLAN_BASE_URL)
  expect(result.model).toMatchObject({model:'gpt-6-luna',effort:'high',provider:'openai',enabled:true,subscribed:true})
  await startObserve(app,dir,result.model.protocol)
  await page.evaluate(() => {
    const seen = (window as any).__glxRuns = {ids:[] as string[],first:{} as Record<string,number>}
    window.desktopAPI.execution!.subscribe(e=>{
      if(e.runId && !seen.ids.includes(e.runId)) seen.ids.push(e.runId)
      seen.first[e.type] ??= Date.now()
    })
  })
  await message.fill(result.prompt)
  await expect(send).toBeEnabled()
  await send.evaluate(button=>button.addEventListener('click',()=>{(window as any).__liveClick=Date.now()},{capture:true,once:true}))
  marks.submit=Date.now();persist()
  await send.click()
  marks.submit=await page.evaluate(()=>(window as any).__liveClick) || marks.submit
  await expect.poll(()=>page.evaluate(()=>(window as any).__glxRuns.ids.length),{timeout:24000}).toBeGreaterThan(0)
  const runId = result.runId = await page.evaluate(()=>(window as any).__glxRuns.ids[0] as string)
  persist()
  const terminal = new Set(['failed','completed','partial','stopped','interrupted'])
  try {
    while (Date.now()-marks.submit<360000) {
      const state = await page.evaluate(async id=>{
        const rec=await window.desktopAPI.execution!.run(id)
        return {status:rec?.status,requests:rec?.requests.length,tools:rec?.tools.map(t=>t.call.name),
          last:rec?.tools.at(-1)?.state,
          shown:!!document.querySelector('.glx-workspace[data-active="true"][data-document-id][data-revision] .glx-surface-page[data-page-id]')?.checkVisibility()}
      },runId)
      if (!marks.editor && state.shown) {
        marks.editor=Date.now()
        await page.screenshot({path:join(dir,'first-editor.png'),timeout:3000}).catch(()=>{})
      }
      result.progress={...state,at:Date.now()}
      persist()
      if (state.status && terminal.has(state.status)) { result.status=state.status;break }
      await page.waitForTimeout(700)
    }
    if (!result.status) {
      marks.timeout=Date.now()
      result.status=(await page.evaluate(id=>window.desktopAPI.execution!.stop(id),runId))?.status
    }
    marks.finished=Date.now()
    persist()
  } finally {
    const records=await app.evaluate(async ({app},rootRunId)=>{
      const load=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json')
      const svc=await load('./dist-electron/main/workbench/execution/ExecutionDesktopService.js').executionDesktopService()
      const raw=await svc.runs.list()
      const ids=new Set([rootRunId])
      for(let i=0;i<raw.length;i++) for(const r of raw) if(ids.has(r.delegatedBy?.runId))ids.add(r.runId)
      const timings:any[]=[],jobs:any[]=[]
      const runs=raw.filter((r:any)=>ids.has(r.runId)).map((r:any)=>({
        runId:r.runId, createdAt:r.createdAt,updatedAt:r.updatedAt,delegatedBy:r.delegatedBy,status:r.status,
        input:{nativeConcurrencyLimit:r.input.nativeConcurrencyLimit,model:r.input.selection?.model,parameters:r.input.selection?.parameters,
          directOutput:r.input.directOutput??'ordinary',taskId:r.input.taskId,conversationId:r.input.conversationId},
        requests:r.requests.map((q:any)=>({requestId:q.requestId,state:q.state,kind:q.kind,actualModel:q.actualModel,
          usage:q.usage,timing:q.timing,payload:q.payload,failure:q.failure && {kind:q.failure.kind,outcome:q.failure.outcome,code:q.failure.code,httpStatus:q.failure.httpStatus}})),
        initialPayload:r.initialPayload,workflow:r.workflow, failure:r.failure,tools:r.tools.map((t:any)=>({
          callId:t.callId,providerCallId:t.providerCallId,call:t.call,state:t.state,receiptTime:t.receiptTime,
          result:t.result?.kind==='error'?t.result:{kind:t.result?.kind}})),
        replies:r.messages.filter((m:any)=>m.role==='assistant' && typeof m.content==='string'&&m.content.trim()).map((m:any)=>m.content)
      }))
      for (const r of runs) {
        const t=await svc.events.readTiming(r.input.conversationId,r.input.taskId).catch(()=>[])
        timings.push(...t.filter((v:any)=>!v.runId||v.runId===r.runId))
      }
      const fs=process.getBuiltinModule('fs').promises,path=process.getBuiltinModule('path')
      const folder=path.join(app.getPath('userData'),'workbench-v2','delegation','jobs')
      for(const name of await fs.readdir(folder).catch(()=>[])){
        if (!/^[a-f0-9]{64}$/.test(name))continue
        const j=JSON.parse(await fs.readFile(path.join(folder,name,'state.json'),'utf8'))
        if(ids.has(j.runId))jobs.push({jobId:j.jobId,runId:j.runId,childRunId:j.childRunId,executionKind:j.executionKind,
          requestId:j.requestId,usage:j.usage,status:j.status,actualModel:j.actualModel,createdAt:j.createdAt,updatedAt:j.updatedAt,terminal:j.terminal,
          nativeIntent:{role:j.nativeIntent?.role}})
      }
      return {runs,jobs,timings,rootRunId}
    },runId)
    writeFileSync(join(dir,'records.json'),JSON.stringify(records,null,2))
    const accounting=limitedCreationAccounting(records)
    writeFileSync(join(dir,'accounting.json'),JSON.stringify(accounting,null,2))
    result.tree=accounting.tree
    result.seen=await page.evaluate(()=>(window as any).__glxRuns)
    persist()
    await page.screenshot({path:join(dir,'terminal.png'),timeout:4500}).catch(()=>{})
  }
}
