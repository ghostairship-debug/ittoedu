/** Run from the worktree root with AI-Scratch and NODE_PATH, see clearance.md. */
const { mkdirSync, writeFileSync } = require('node:fs')
const { resolve } = require('node:path')
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const { lab, sample, editCopy } = require('./render.cjs')
const { sides, interval } = require('./interval.cjs')
const { measure } = require('./measure.cjs')

const output = resolve(lab,'clearance')
const clearance = 1 // A single empty device row/column at 1:1. Also report contact-only.
const rect = ({width,height,transform:[a,b,c,d,x,y]}) => {
  assert.deepEqual([a,b,c,d],[1,0,0,1])
  return [x,y,x+width,y+height]
}

function findGroup({project}) {
  const objects = Object.values(project.instances)
  const plates = objects.filter(r => r.frameLink?.relation === 'behind'
    && r.definitionId === 'guoling.shape' && r.data.shapeType === 'rectangle'
    && project.instances[r.frameLink.anchorId].definitionId === 'guoling.text')
  assert.equal(plates.length,1,'expected one independent linked rectangular backdrop')
  const shape = plates[0].id, anchor = plates[0].frameLink.anchorId
  const followers = objects.filter(r => [anchor,shape].includes(r.frameLink?.anchorId))
  const labels = followers.filter(r => r.frameLink.anchorId === anchor
    && sides.includes(r.frameLink.relation) && r.definitionId === 'guoling.text')
  return { shape, anchor, side:Object.fromEntries(labels.map(r => [r.id,r.frameLink.relation])),
    all:[anchor,...followers.map(r => r.id)] }
}

const patchLink = (instance, change) => ({
  type:'instance.patch', instanceId:instance.id, patch:{frameLink:{...instance.frameLink,...change}}
})

function verify(model, group, trial, reference) {
  const nodes = model.project.instances
  const frames = []
  for (const [i,state] of trial.states.entries()) {
    assert.deepEqual(state.anchor.frame,rect(nodes[group.anchor].frame))
    assert.deepEqual(state.border.frame,rect(nodes[group.shape].frame))
    for (const item of [...state.artwork,...state.labels]) {
      assert.deepEqual(item.frame,rect(nodes[item.id].frame))
      if (item.side) assert.equal(item.frameGap,nodes[item.id].frameLink.gap ?? 0)
    }
    if (reference) {
      const prior = reference.states[i]
      assert.equal(state.anchor.text,prior.anchor.text)
      const textAndGaps = s => s.labels.map(l => [l.id,l.text,l.frameGap])
      assert.deepEqual(textAndGaps(state),textAndGaps(prior))
      assert.deepEqual(state.artwork.map(r => r.id),prior.artwork.map(r => r.id))
      assert.equal(state.anchor.borderPixels,0)
      for (const label of state.labels) {
        assert.ok(label.inkClearance >= clearance)
        assert.equal(label.borderPixels,0)
      }
    }
    frames.push({phase:state.phase, measured:state.labels.length+state.artwork.length+2})
  }
  return frames
}

async function run(browser,name) {
  const input = sample(name)
  const group = findGroup(input)
  const source = input.project.instances
  const dir = resolve(output,name.split('/').pop())
  mkdirSync(dir,{recursive:true})
  const original = source[group.shape].frameLink.padding ?? 0
  const baseline = await measure(browser,input,group,resolve(dir,'original'))
  const measured = { original:verify(input,group,baseline) }
  const options = {clearance,original}
  const solve = interval(baseline.states,options)
  const contactOnly = interval(baseline.states,{...options,clearance:0})
  const byRange = interval(baseline.states,{...options,textBox:'range'})
  assert.ok(solve.nearest !== null)
  const padded = editCopy(input,patchLink(source[group.shape],{padding:solve.nearest}),resolve(dir,'padded.glx'))
  const paddedTrial = await measure(browser,padded,group,resolve(dir,'padded'))
  measured.padded = verify(padded,group,paddedTrial,baseline)

  const current = padded.project.instances[group.anchor].frame
  const resized = editCopy(padded,{ type:'frame.set', instanceId:group.anchor,
    frame:{...current,width:Math.round(current.width*1.1),height:Math.round(current.height*1.1)} },resolve(dir,'resized.glx'))
  const resizedTrial = await measure(browser,resized,group,resolve(dir,'resized'))
  measured.resized = verify(resized,group,resizedTrial,baseline)
  const resizedSolve = interval(resizedTrial.states,options)

  // Check the independent variable and the downstream geometry after disk reload.
  const derivedFrames = {}
  for (const [name,model] of [['padded',padded],['resized',resized]]) {
    const next = model.project.instances
    assert.deepEqual(Object.keys(next).sort(),Object.keys(source).sort())
    derivedFrames[name] = []
    for (const [id,node] of Object.entries(next)) {
      const {frame,frameLink,...rest} = node
      const {frame:old,frameLink:link,...prior} = source[id]
      assert.deepEqual(rest,prior)
      assert.deepEqual(frameLink,id === group.shape ? {...link,padding:solve.nearest} : link)
      if (JSON.stringify(frame) !== JSON.stringify(old)) derivedFrames[name].push(id)
      if (name === 'padded' && id !== group.shape && link?.anchorId !== group.shape) assert.deepEqual(frame,old)
    }
  }

  const report = {name, group, original, clearance, solve, contactOnly, byRange, resizedSolve, measured,
    derivedFrames, baseline, padded:paddedTrial, resized:resizedTrial}
  // Separate falsification, never applied to the proposed GLX. Place the revealed
  // line one ink row inside its anchor, measuring the necessary offset from Chrome.
  const reveal = baseline.states[1].labels.find(l => l.side === 'below' && !baseline.states[0].labels.some(old => old.id === l.id))
  if (reveal && !run.counterexample) {
    const gap = -Math.ceil(reveal.ink[1]-reveal.frame[1]+clearance)
    const forced = editCopy(input,patchLink(source[reveal.id],{gap}))
    const trial = await measure(browser,forced,group,resolve(dir,'counterexample'))
    const result = interval(trial.states,options)
    assert.equal(result.nearest,null)
    report.counterexample = {changed:reveal.id,gap,trial,result}
    run.counterexample = true
  }
  writeFileSync(resolve(dir,'report.json'),JSON.stringify(report,null,2)+'\n')
  const summarize = trial => trial.states[1].labels.map(l => [l.side,l.frameGap,l.inkClearance,l.borderPixels])
  return { name, original, interval:[solve.min,solve.max], proposed:solve.nearest,
    rangeOnly:byRange.max, contactOnly:contactOnly.max, before:summarize(baseline),
    applied:summarize(paddedTrial), resized:summarize(resizedTrial),
    counterexample:report.counterexample?.result }
}

async function main() {
  const browser = await chromium.launch({channel:'chrome',headless:true})
  try {
    const summary = { chrome:browser.version(), offline:true, samples:[] }
    for (const name of ['evidence/flint','edits/sand']) {
      const sample = await run(browser,name)
      console.log(JSON.stringify(sample))
      summary.samples.push(sample)
    }
    writeFileSync(resolve(output,'summary.json'),JSON.stringify(summary,null,2)+'\n')
  } finally { await browser.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
