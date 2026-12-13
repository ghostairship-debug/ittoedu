// From the repository root, run node --import tsx docs/creative-production/quality/round3/replay.cjs
// Deterministic software test on the frozen author output. No generative calls.
const fs = require('node:fs/promises')
const path = require('node:path')
const { getEncoding } = require('js-tiktoken')
const { DocumentHostService } = require('../../../../src/main/workbench/DocumentHostService')
const root = path.resolve(__dirname, '../../../..')
const enc = getEncoding('o200k_base')
const load = async name => JSON.parse(await fs.readFile(path.join(__dirname, 'decks', name), 'utf8'))
const drawings = 'creative-reference/samples/drawings/'
const hand = drawings + 'hands/hands.svg'
const kite = drawings + 'scenes/kite.svg'
const view = (...groups) => '<svg viewBox="0 0 960 540">' + groups.map(group => '<use href="#' + group + '"/>').join('') + '</svg>'
const size = data => ({ chars: JSON.stringify(data).length, estimatedTokens: enc.encode(JSON.stringify(data)).length })
function withComponents(source) {
  const deck = structuredClone(source)
  deck.chartText = 'linked'
  const [open, a, b, c, , close] = deck.slides
  open.svgFrom = hand
  delete open.svg
  close.svgFrom = hand
  close.svg = view('backdrop', 'distance', 'release', 'margin')
  for (const [i, page] of [a, b, c].entries()) {
    const cells = page.labels.splice(5).map(label => label.text)
    const rows = i === 1
      ? [cells.slice(0, 3), ...[3, 8].map(j => [cells[j], cells.slice(j + 1, j + 3).join('\n'), cells.slice(j + 3, j + 5).join('\n')])]
      : [0, 3, 6, 9].map(j => cells.slice(j, j + 3))
    page.table = { rows, emphasis: [[2], [1,2], [3]][i], box: {x:494, y:163, w:421, h:236} }
    page.svg = page.svg.replace(/<rect id="(?:table-|row-)[^>]+>/g, '')
  }
  return deck
}
async function main() {
  const [full, observed] = await Promise.all([load('66/source/deck.json'), load('26/source/deck-final.json')])
  const compact = withComponents(full)
  await fs.mkdir(path.join(root, 'output'), {recursive:true})
  const workspaceRoot = await fs.mkdtemp(path.join(root, 'output', 'q15-replay-'))
  const host = new DocumentHostService(path.join(workspaceRoot, '.host'), {}, {readOnlyFileRoots:[path.join(root,'creative-reference')]})
  const access = {runId:'replay',permission:'workspace',workspaceRoot}
  const save = (file, value) => fs.writeFile(path.join(workspaceRoot,file), JSON.stringify(value,null,2)+'\n')
  async function write(name, deck) {
    await save(name+'.json',deck)
    const content = structuredClone(deck)
    for (const page of content.slides) if (page.svgFrom) page.svgFrom = path.join(root,page.svgFrom)
    const start = performance.now()
    const {data} = await host.agentFiles.executeOffice(access, 'office.create', {name:name+'.pptx',content}, name)
    return {saved:data.saved,ms:Math.round(performance.now()-start),diagnostics:data.diagnostics,
      pages:data.inspection.slides.map(s=>({ objects:s.shapes.length,
      drawings:s.shapes.filter(x=>x.name.startsWith('sketch-')).length,
      tables:s.shapes.filter(x=>x.kind==='table').map(t=>({cells:t.cells,edit:t.editable,shapeId:t.shapeId})),
      charts:s.shapes.filter(x=>x.chart).length, notesChars:s.notes?.length }))}
  }
  try {
    console.log(workspaceRoot)
    const compactStats = await write('compact',compact)
    // Only already authored components, without changing any scored files.
    const cases = {format:'pptx',design:{background:'FFF5DA',ink:'172F42',accent:'DD5336'},slides:[
      { title:'', svgFrom:kite, svg:view('meadow','before'), artPosition:'bleed' },
      { title:'', svgFrom:kite, artPosition:'bleed' },
      { ...observed.slides[5],design:observed.design },
      { ...observed.slides[1], design:observed.design,
        highlights:observed.slides[1].chart.series.map(({name}) => ({label:name.split(' · ')[0],value:'{{'+name+'.sum}} 人'})) },
      { title:compact.slides[2].labels[1].text,chart:withoutBox(compact.slides[2].chart),table:withoutBox(compact.slides[2].table),design:full.design,
        body:[compact.slides[2].labels[3].text] },
      { title:'',svgFrom:hand,svg:view('open-hand'),artPosition:'bleed' },
    ],chartText:'linked'}
    function withoutBox({box,...rest}) {return rest}
    const checks = await write('components',cases)
    const result={before:size(full),after:size(compact),pages:full.slides.map((page,i)=>({before:size(page),after:size(compact.slides[i])})),compactStats,checks}
    await save('report.json',result)
    console.log(result.before,result.after,compactStats.diagnostics,checks.diagnostics)
  } finally {host.agentFiles.releaseRun(access.runId)}
}
main().catch(e=>{console.error(e);process.exitCode=1})

