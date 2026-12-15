import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { closeM20, launchM20 } from './helpers/g20M20Harness'
import type { ChatGPTResponsesProvider as Transport } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import type { ModelProviderTiming, ModelUsage } from '../../src/shared/workbench/modelProvider'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

// The acceptance host supplies only the already selected model transport.
// No assistant submission, execution engine, tool registry, HTML import or export.
test('direct one-message provider baseline', async ({}, info) => {
  const name = process.env.GUOLING_RAW_CASE, base = process.env.ACC_BASE
  test.skip(!name || !base || !process.env.GUOLING_GPT_OAUTH_OWNER_PROFILE)
  if (!name || !base || !/^(rain|port|trial)-R(-[a-z0-9]+)?$/.test(name)) return
  test.setTimeout(490000)
  const task = name.split('-')[0], dir = join(base, name), workspace = info.outputPath('workspace')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(dir)
  const marks: Record<string,number> = { start: Date.now() }
  const prompt = JSON.parse(readFileSync(join(base,'cases.json'),'utf8'))[task].prompt
  const result: Record<string,any> = {name, prompt, arm:'R', marks, actions:[]}
  const save = () => writeFileSync(join(dir,'run.json'), JSON.stringify(result,null,2))
  save()
  const { app } = await launchM20({directory:info.outputDir, workspace, profile:info.outputPath('profile')},
    {oauthEffort:'high', oauthModel:'gpt-6-luna', windowTimeoutMs:60000})
  try {
    const runId = result.runId = randomUUID()
    marks.ready=Date.now()
    const content: Array<{type:'text';text:string}|{type:'image_url';image_url:{url:string}}> = [{type:'text',text:prompt}]
    if (task==='trial') {
      result.prompt += '\n\n' + readFileSync(join(base,'inputs','workbook.txt'),'utf8').trimEnd()
      content[0] = {type:'text',text:result.prompt}
      result.actions.push('附原表逐格文本')
    }
    if (task==='port') {
      const bytes=readFileSync(join(base,'inputs','harbor.png'))
      content.push({ type:'image_url', image_url:{url:'data:image/png;base64,'+bytes.toString('base64')} })
      result.actions.push('附原图')
    }
    result.actions.push('输入需求','发送')
    marks.submit=Date.now()
    save()
    const network = process.env.GUOLING_RAW_NETWORK === 'system' ? 'system' : 'default'
    result.network = network
    const data = await app.evaluate(async ({app,net}, args) => {
      const load = process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json')
      const services = load('./dist-electron/main/workbench/providers/executionSettingsService.js')
      const {ChatGPTResponsesProvider} = load('./dist-electron/main/workbench/providers/ChatGPTResponsesProvider.js')
      const selection = await (await services.executionSettingsStore()).snapshot('conversation')
      const provider: Transport = new ChatGPTResponsesProvider({
        credentialResolver:services.resolveOAuthCredential,
        ...(args.network === 'system' ? {fetch:net.fetch.bind(net)} : {}),
      })
      const prep = provider.prepare({selection,messages:[{role:'user',content:args.content}]})
      const wire=JSON.parse(prep.serialized)
      if(wire.model!=='gpt-6-luna'||wire.reasoning?.effort!=='high'||wire.input.length!==1||wire.input[0].role!=='user'
        ||wire.tools||wire.previous_response_id||wire.instructions!=='You are a helpful assistant.') throw Error('Baseline request mismatch before send')
      const fs=process.getBuiltinModule('fs')
      fs.writeFileSync(args.wire,JSON.stringify({...wire, input:[{role:'user',content:wire.input[0].content.map((part:any)=>
        part.type==='input_image'?{type:part.type,filename:'harbor.png',bytes:Buffer.from(part.image_url.split(',')[1],'base64').length}:part)}]},null,2))
      let timing:ModelProviderTiming|undefined, usage:ModelUsage|undefined, actualModel:string|undefined
      let failure, finishReason, reply='', raw='', status='failed'
      for await(const event of prep.stream(args.runId,{signal:AbortSignal.timeout(360000),onTiming:t=>{timing=t}})){
        if(event.type==='usage.reported') usage=event.usage
        if(event.type==='text.delta') raw+=event.text
        if(event.type==='response.failed') failure={kind:event.failure.kind,code:event.failure.code,outcome:event.failure.outcome,transport:event.failure.transport}
        if(event.type==='response.completed'){
          actualModel=event.actualModel
          usage=event.usage??usage
          finishReason=event.finishReason
          const messages = event.assistant.nativeResponses?.output?.filter((m:any)=>m.type==='message')??[]
          const final = messages.filter((m:any)=>m.phase==='final_answer')
          reply=final.length?final.flatMap((m:any)=>m.content).filter((p:any)=>p.type==='output_text').map((p:any)=>p.text).join('')
            : String(event.assistant.content??'')
          if(finishReason==='stop' && !event.toolCalls.length && reply.trim()) status='completed'
        }
      }
      return {reply,raw,status,actualModel,usage,timing,finishReason,failure}
    },{runId,content,network,wire:join(dir,'wire.json')})
    marks.finished=Date.now()
    result.status=data.status
    result.model={model:'gpt-6-luna',effort:'high',protocol:'chatgpt-responses'}
    result.runs=[{runId,status:data.status,requestCount:1,tools:[],timings:[{timing:{provider:data.timing},finishReason:data.finishReason}],
      requests:[{requestId:runId,kind:'conversation',actualModel:data.actualModel,configuredModel:'gpt-6-luna',state:data.status,usage:data.usage,failure:data.failure}]}]
    result.observed={ids:[runId]}
    writeFileSync(join(dir,'replies.json'),JSON.stringify([data.raw||data.reply]))
    writeFileSync(join(dir,'reply.txt'),data.reply)
    save()
    expect(data.status).toBe('completed')
    const blocks = [...data.reply.matchAll(/^ {0,3}(```|~~~)(?:html?)?[ \t]*\r?\n([\s\S]*?)^ {0,3}\1[ \t]*\r?$/gmi)]
    if(blocks.length>1)throw new Error('Multiple blocks need review')
    const html=blocks.length===1?blocks[0][2]:data.reply
    result.removedFence=!!blocks.length
    if(!/<(?:html|body|!doctype|main|div)\b/i.test(html))throw Error('No page body')
    const entry=join(dir,'offline.html')
    writeFileSync(entry,html,{flag:'wx'})
    marks.written=Date.now()
    if(task==='port')copyFileSync(join(base,'inputs','harbor.png'),join(dir,'harbor.png'))
    marks.delivered=Date.now()
    result.delivery={ok:true,source:{ok:true,path:entry},offline:{ok:true,path:entry}}
    save()
    expect(data.actualModel).toBe('gpt-6-luna')
  } catch(e) {
    result.error=String(e).slice(0,280)
    save()
    throw e
  } finally {await closeM20(app); marks.closed=Date.now();save()}
})
