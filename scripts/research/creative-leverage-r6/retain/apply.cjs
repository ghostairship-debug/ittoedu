// Test the existing internal component operation on a copy, without a UI or agent tool.
const { randomUUID } = require('node:crypto')
const { resolve, join } = require('node:path')
const fs = require('node:fs')
const { isDeepStrictEqual: equal } = require('node:util')
const root = resolve(__dirname, '../../../../output/amp-r6')
const out = join(root, 'retain'), fixture = id => join(root, 'fixtures/round5/edits', id, 'original.glx')
const { DocumentHostService } = require(join(root, 'base/src/main/workbench/DocumentHostService.ts'))
const { CourseV10Driver } = require(join(root, 'base/src/core/drivers/CourseV10Driver.ts'))
const { captureComponentOperation } = require(join(root, 'base/src/core/drivers/courseV10Operations.ts'))
const { roles } = require('./roles.cjs')
const fresh = () => new DocumentHostService(fs.mkdtempSync(join(process.env.AI_SCRATCH, 'host-')))
const gap = (a, b) => b.frame.transform[5] - a.frame.transform[5] - a.frame.height
const middle = n => n.frame.transform[4] + n.frame.width / 2
function describe(p) {
  const { anchor, target, shape, rule } = roles(p)
  return { revision:p.revision, gap:gap(anchor,target), offset:middle(target)-middle(anchor),
    anchor:anchor.frame, target:target.frame, link:target.frameLink ?? null, shape:shape.frame,
    padding:shape.frameLink.padding, ruleId:rule.id }
}
async function stage(name, source, editsFor) {
  const copy = join(out, name + '.glx')
  fs.copyFileSync(source, copy)
  const host = fresh(), first = await host.open(copy)
  const p = first.model.project
  const edits = editsFor(roles(p)), command = captureComponentOperation(p, edits)
  const receipt = await host.internalAPI.dispatch({ documentId:first.documentId, epoch:first.epoch,
    operationId:randomUUID(), actor:'external', baseRevision:first.revision, mutation:{type:'command',command} })
  if (receipt.status !== 'applied') throw Error(JSON.stringify(receipt))
  const saved = await host.saveToPath(first.documentId)
  await host.settleSaveObservations()
  const cold = await fresh().open(copy), next = cold.model.project
  const changed = Object.values(p.instances).filter(n => !equal(n,next.instances[n.id])).map(n => ({
    id:n.id,name:n.name,fields:Array.from(new Set([...Object.keys(n), ...Object.keys(next.instances[n.id])]))
      .filter(k => !equal(n[k],next.instances[n.id][k])),
  }))
  const { rule } = roles(p)
  const report = { name, edits, planned:command.edits, receipt, before:describe(p), cold:describe(next),
    retainedOnOpen:equal(saved.model,cold.model), savedClean:!saved.dirty, undoDepth:saved.undoDepth,
    sameIds:equal(Object.keys(p.instances).sort(), Object.keys(next.instances).sort()),
    sameRule:equal(rule,roles(next).rule), sameResources:equal(first.model.resources,cold.model.resources), changed }
  fs.writeFileSync(join(out,name+'.json'),JSON.stringify(report,null,2)+'\n')
  console.log(JSON.stringify({ name, retained:report.retainedOnOpen, rule:report.sameRule, ids:report.sameIds, cold:report.cold, changed }))
  return copy
}
const patch = (node,link) => ({type:'instance.patch',instanceId:node.id,patch:{frameLink:link}})
async function resize(tag, source) {
  return stage(tag+'-resized',source,({anchor}) => [{type:'frame.set', instanceId:anchor.id,
    frame:{...anchor.frame, width:anchor.frame.width+32, height:anchor.frame.height+32}}])
}
async function main() {
  fs.mkdirSync(out,{recursive:true})
  if (process.argv[2] === 'clear') {
    // Optional alternative. Preserve the linked draft and change only the native rectangle's padding.
    const clear=await stage('clear',join(out,'linked.glx'),({anchor,target,shape,cue})=>{
      const available = Math.min(gap(cue,anchor),gap(anchor,target))
      const padding = Math.min(shape.frameLink.padding, available - shape.data.style.borderWidth)
      if (padding < 0) throw Error('两侧没有为矩形描边留出位置')
      return [patch(shape,{...shape.frameLink,padding})]
    })
    return resize('clear',clear)
  }
  const donor = roles(new CourseV10Driver().load(fs.readFileSync(fixture('sand'))).project)
  const linked = await stage('linked',fixture('loam'),({anchor,target}) => {
    const link = donor.target.frameLink
    if (link?.anchorId !== donor.anchor.id || link.relation !== 'below') throw Error('参考稿中缺少任务与触发对象的下方跟随')
    const center = middle(target) === middle(anchor)
    return [patch(target,{...link,anchorId:anchor.id,...(center && {align:'center'})})]
  })
  await resize('linked',linked)
}
main().catch(error => {console.error(error); process.exitCode = 1})
