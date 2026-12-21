import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../../src/core/v2/glxDocumentModel'

export const electricityTitle = '校园节电观察'
export const revisedTitle = electricityTitle + ' · 人工修订'
export const electricityAnswers = ['15%', '20%', '10%', '25%']
export const successFeedback = '答对了！总用电量由600降至510千瓦时，节省90千瓦时。各处基数不同，按总量计算为90÷600=15%，不能简单平均。'
export const retryFeedback = '请先算出节省总量，再除以行动前总量。'

/** A stable two-page control for the isolated edit measurement. Its unedited
 * title is deliberately separate so the user gesture, not fixture setup,
 * creates the unsaved title and frame that must survive a continuation. */
export function electricityProject() {
  const rows = [['图书馆', 100, 80], ['食堂', 200, 160], ['教学楼', 300, 270]] as const
  const tableRow = ([site, before, after]: readonly [string, number, number]) =>
    '<tr><th>' + site + '</th><td>' + before + '</td><td>' + after + '</td><td>' +
    (before - after) + '</td><td>' + (before - after) / before * 100 + '%</td></tr>'
  const page = (body: string) => Buffer.from('<!doctype html><html lang="zh"><meta charset="utf-8">' +
    '<style>body{margin:48px;font:24px/1.6 sans-serif;color:#153c53;background:#f1fcfa}h2{color:#00685c}' +
    'section{display:flex;justify-content:space-between;align-items:center}table{border-collapse:collapse}' +
    'td,th{padding:8px 12px;border-bottom:1px solid #9ab}td{text-align:right}' +
    'figure{margin:24px}i{display:block;height:24px;margin:4px 0}button{background:#00685c;color:white;border:0;' +
    'padding:14px 32px;font:inherit;margin-right:20px}p[role=status]{min-height:4em}</style><body>' + body + '</body></html>')
  const model = createGlxModel({ title: electricityTitle, entry: 'index.html', files: {
    'title.html': Buffer.from('<!doctype html><meta charset="utf-8"><h1 style="margin:0;font:700 44px/1.4 sans-serif;color:#153c53">' + electricityTitle + '</h1>'),
    'index.html': page('<div style="padding-top:72px">总用电量从600降至510千瓦时，节省90千瓦时（15%） · 虚构样例数据</div>' +
      '<section><table><caption>用电量（千瓦时）</caption><tr><th>场所</th><th>行动前</th><th>行动后</th><th>节省量</th><th>节电率</th></tr>' +
      rows.map(tableRow).join('') + tableRow(['总计', 600, 510]) + '</table><figure><figcaption>行动前（蓝）与行动后（绿）</figcaption>' +
      rows.map(([name, before, after]) => name +
        '<i aria-label="' + name + ' 行动前 ' + before + '" style="background:#326897;width:' + before + 'px"></i>' +
        '<i aria-label="' + name + ' 行动后 ' + after + '" style="background:#00816d;width:' + after + 'px"></i>').join('') +
      '</figure></section><button data-jump="quiz">挑战节电题</button>'),
    'quiz.html': page('<h2>校园总体节电率是多少？</h2><p>离开教室前关闭照明，每周抄表核对变化。</p>' +
      electricityAnswers.map(answer => '<button type="button">' + answer + '</button>').join('') +
      '<p role="status"></p><script>const result=document.querySelector("[role=status]");' +
      'for(const button of document.querySelectorAll("button"))button.onclick=()=>{result.textContent=button.textContent==="15%"?' +
      JSON.stringify(successFeedback) + ':' + JSON.stringify(retryFeedback) + '}</script>'),
  } })
  const project = modelToProjectData(model)
  project.deck.pages.push({ id: 'quiz', title: '节电题', path: 'quiz.html', width: 1280, height: 720 })
  project.deck.toc[0].pageIds!.push('quiz')
  project.canvas.blocks.push({ id: 'title', pageId: 'start', path: 'title.html', shared: false,
    frame: { x: 48, y: 36, w: 960, h: 76, z: 1 } })
  return projectDataToGlxModel(project, model)
}
