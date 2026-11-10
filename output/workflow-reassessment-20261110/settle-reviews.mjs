import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'

// Settle already captured real-browser evidence. No model, browser or authoring.
const base = 'output/workflow-reassessment-20261110/'
const read = name => JSON.parse(fs.readFileSync(base + name, 'utf8'))
const write = (name, value) => fs.writeFileSync(base + name, JSON.stringify(value, null, 2) + '\n')
const digest = name => createHash('sha256').update(fs.readFileSync(base + name)).digest('hex')
const numericCases = [
  ['grass-8000', '200', '6,000', '700', '2,000'],
  ['grass-5000', '200', '6,000', '700', '1,000'],
  ['paver-5000', '400', '9,000', '500', '4,000'],
  ['paver-10000', '400', '9,000', '500', '1,000'],
]
function business(evidenceName, returnLabel) {
  const evidence = read(evidenceName)
  assert.equal(evidence.status, 'observed-plan-passed')
  assert.equal(evidence.sourceSha256After, evidence.sourceSha256)
  assert.deepEqual(evidence.errors, [])
  assert.deepEqual(evidence.externalRequests, [])
  for (const [label, ...values] of numericCases) {
    const observation = evidence.observations.find(item => item.label === label)
    assert.ok(observation)
    const text = observation.texts.filter(value => !value.includes('[data-guoling-measured-root]')).join('\n')
    // Supplement manual reading of field labels with assertions on captured output.
    const current = text.slice(text.indexOf(text.includes('当前选择') ? '当前选择' : '本次方案结果'))
    for (const value of values) assert.ok(current.includes(value), `${label}: ${value}`)
    assert.ok(current.includes(label.endsWith('5000') ? '超预算' : '预算内'))
  }
  const returned = evidence.observations.find(item => item.label === returnLabel)
  assert.equal(returned.controls.find(item => item.tag === 'INPUT').value, '10000')
  assert.ok(returned.texts.some(text => text.includes('9,000') && text.includes('400') && text.includes('500')))
  return evidence
}

const highBusiness = business('consumer-mlCmCf/evidence.json', 'return-comparison')
const high = read('high-review.json')
high.businessReview = { status: 'passed', evidence: base + 'consumer-mlCmCf/evidence.json',
  actualUserActions: highBusiness.steps.length, checked: ['草地/透水砖成本与径流、减少量', '预算8000→5000→10000及超预算选择不被替换', '建议真实输入', '返回比较页后预算10000与透水砖选择保留'],
  numericCases: numericCases.map(([label, runoff, cost, reduction, remainingOrOver]) => ({label, runoff, cost, reduction, remainingOrOver})),
  authoredArtifactUnchanged: true }
high.remaining.budgetAndAdviceInteractions = 'passed in the independent business review; overall visual failure remains'
high.softwareFinding.productionFix = 'Delivered in source commit 8c807126; 12/12 focused tests, main/e2e types, real Chrome old/new consumer and incremental product build passed. No model rerun with this fix.'
write('high-review.json', high)

const maxBusiness = business('consumer-aSTNIa/evidence.json', 'native-return-comparison')
const nav = read('consumer-k6SK8n/evidence.json')
assert.equal(nav.status, 'observed-plan-passed')
const advice = '不影响必要通行的区域优先考虑草地；步行路径结合预算考虑透水砖。'
const revisited = maxBusiness.observations.find(item => item.label === 'revisit-advice')
assert.equal(revisited.controls.find(item => item.tag === 'TEXTAREA').value, advice)
const modelDir = 'explicit-max-creation-8FxKjb/creation-j4DKO4/'
const raw = read(modelDir + 'evidence.json')
assert.equal(raw.status, 'saved-cold-export-entry-observed-authored-path-pending')
assert.equal(raw.cold.revision, 5)
assert.equal(raw.saved.revision, 5)
assert.equal(raw.finalDiskIntegrity.archiveByteIdentical, true)
const html = modelDir + 'workspace/雨水去哪儿.html'
const glx = modelDir + 'workspace/雨水去哪儿.glx'
assert.equal(digest(html), 'eafb545d2767ffad565113245ccb0db33c9209f4beb0950f818a7c828df22995')
assert.equal(digest(glx), raw.saved.sha256)
const project = JSON.parse(Buffer.from(unzipSync(fs.readFileSync(base + glx))['project.json']).toString('utf8'))
const titles = ['一场雨之后','方案比较','我的建议']
const nativeTitles = project.rootIds.map((root, index) => {
  const matches = project.instances[root].childIds.map(id => project.instances[id]).filter(instance =>
    instance.definitionId === 'guoling.text' && instance.data.content.inlines.map(value => value.text ?? '').join('') === titles[index])
  assert.equal(matches.length, 1)
  return { root, title: titles[index], instanceId: matches[0].id, definition: 'guoling.text' }
})
const editableHtmlSources = Object.values(project.instances).filter(instance => instance.definitionId === 'guoling.html-program')
  .map(instance => ({ instanceId: instance.id, characters: instance.data.html.length }))
assert.equal(editableHtmlSources.length, 3)
assert.ok(editableHtmlSources.every(value => value.characters > 2000))
write('max-review.json', {
  scope: 'Single fresh explicit-requirement Max-requested sample; exact saved r5, independent 1280x720 desktop browser navigation/business/visual review.',
  status: 'representative-desktop-requirements-passed',
  rootRunId: '5ccff21d-d1e8-425a-bb30-fc01e104ede0',
  modelOutcome: 'completed', originalHarnessStatus: raw.status,
  artifacts: { revision: 5, html: base + html, htmlSha256: digest(html), glx: base + glx, glxSha256: digest(glx), modifiedByReviewer: false },
  navigation: { status: 'passed', evidence: base + 'consumer-k6SK8n/evidence.json', sequence: [0,1,2,0],
    actualAuthoredButtons: true, hostNavigationApiActions: 0, sourceSha256Unchanged: true },
  businessReview: { status: 'passed', evidence: base + 'consumer-aSTNIa/evidence.json', actualUserActions: maxBusiness.steps.length,
    checked: ['原生下一页/上一页完成0→1→2→1→0', '草地/透水砖成本、径流和减少量正确', '预算8000→5000→10000与超预算选择保留', '返回比较页保留10000及透水砖', '建议输入后离开并重访，原文字保留'],
    numericCases: numericCases.map(([label, runoff, cost, reduction, remainingOrOver]) => ({label, runoff, cost, reduction, remainingOrOver})),
    fallbackCountsAtObservations: maxBusiness.observations.map(value => value.fallbackCount),
    fallbackScope: 'Sampled after first-page 2.2-second wait; not a continuous no-fallback witness.' },
  visualReview: { status: 'passed-for-requested-desktop-size', reviewer: 'root', viewport: {width:1280,height:720},
    screenshots: ['00-entry.png','01-comparison.png','02-advice.png'].map(value => base + 'consumer-k6SK8n/' + value),
    findings: '三页标题、重点数字、操作与预算区可读；未见High样本的标题叠压或主要内容裁切。作品同时保留原生页内链接与新增顶部HTML导航；不据此规定产品导航形式。' },
  persistence: { savedRevision: 5, coldReopenedRevision: 5, archiveUnchanged: true, evidence: base + modelDir + 'evidence.json' },
  editableStructure: { nativeTitles, editableHtmlSources, scope: 'Actual saved GLX inspection; no separate manual title-edit/save round trip in this sample.' },
  cost: { basis: 'original run.end, including model internal repair; see metrics.json', wallSeconds:1509.518, requests:58,tools:67,
    inputTokens:5592085,cachedInputTokens:1327488,outputTokens:66780,reasoningTokens:55003,totalTokens:5658865,
    exactFirstQualifiedInstant: null },
  limits: ['One sample is not a reliability rate or causal proof that Max is superior.',
    'Requested max accepted with actual gpt-6-luna responses; provider did not echo actual reasoning effort.',
    'Same-run phase workflow, no child runs; does not validate isolated multi-agent or asynchronous workflow benefit.',
    'Independent acceptance occurred after original run completion; precise first-qualified moment was not continuously measured.',
    'No mobile, general accessibility or additional manual editing matrix is claimed.']
})
console.log(JSON.stringify({high:'navigation/business passed; visual failed',max:'representative desktop requirements passed',originalEvidenceUnchanged:true}))
