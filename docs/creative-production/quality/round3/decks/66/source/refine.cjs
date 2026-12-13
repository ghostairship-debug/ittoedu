const fs=require('node:fs')
const raw=fs.readFileSync('deck.json')
fs.writeFileSync('first-deck.json',raw)
const deck=JSON.parse(raw)
const [intro,totals,groups,estimate,cost,vote]=deck.slides
const find=(s,t)=>s.labels.find(l=>l.text===t)
function change(s,t,params){
 const label=find(s,t)
 if(!label) throw new Error(t)
 Object.assign(label,params)
}
for(const s of [intro,vote]){
 s.svg=s.svg.replace('x="560" y="87"','x="509" y="87"').replaceAll('cx="571" cy="97"','cx="520" cy="97"').replace('x="563" y="112"','x="512" y="112"')
 .replace('M563 207 L580 206 L577 211 L584 214 L559 214 L571 211 Z','M512 207 L529 206 L526 211 L533 214 L508 214 L520 211 Z')
 .replace('M460 410 Q674','M430 410 Q674').replace('Q694 405 463 449 Z','Q694 405 430 449 Z')
}
vote.svg=vote.svg.replace('M960 0 V88 L866 122','M960 0 V77 L866 122')
intro.labels[5].text='阿岑《旧印厂现场手记》6 月 14 日'
intro.labels[5].size=16.5
intro.labels[5].y=450
intro.labels.push({...intro.labels[5],text:'报名组《6 月 21 日夜场预报名单》6 月 17 日',y:484})
intro.notes='我是南埠轮滑社的阿岑。旧印厂一号车间，白线拐急弯的地方，有一截橘色扶栏。上面巴掌大一块漆磨没了，亮得能照见人。我们叫它银把手。下周六，怎样让更多人松开手，自己滑完这一圈？咱们今天得选定一场，把钱也定下来。'
totals.chart.categories=['6 月 7 日自由场','6 月 14 日跟滑场']
change(totals,'试办日期',{text:'两晚对比'})
change(totals,'6 月 7 日',{text:'自由场'})
change(totals,'6 月 14 日',{text:'跟滑场'})
change(totals,'{{实际完成[自由场]}} / 120',{text:'{{实际完成[1]}} / 120'})
change(totals,'{{实际完成[跟滑场]}} / 120',{text:'{{实际完成[2]}} / 120'})
change(totals,'独立完成人数（人）',{text:'两晚各有多少人独立滑完一圈？'})
totals.chart.series[0].name='实际完成'
totals.labels[3].text='20 分钟内，不扶栏、不拉人，沿白线滑完一圈。每人只记一次。'
totals.notes='老许看了这两张成绩单，说：“这还用选吗？”两晚各来一百二十人，都先讲五分钟，再给二十分钟自己试。不扶栏、不拉人，沿白线滑完一圈，才算一位，每人只记一次。七号自由场，教练在原地示范，{{实际完成[1]}} 人完成。十四号跟滑场，多请了一名教练，在讲解时带大家滑一圈，{{实际完成[2]}} 人完成。照总数看，选自由场多了二十七人滑完，还能省五百四十块。'
groups.chart.series=[{name:'完成率之差（百分点）',values:[20,5]}]
change(groups,'看清来的人　/　初穿指第一次穿轮滑鞋',{text:'下周名单　/　初穿指第一次穿轮滑鞋'})
change(groups,'按穿鞋经历分组的独立完成率（%）',{text:'跟滑场比自由场高多少？'})
for(const [t,val] of [['自由场[初穿]',30],['自由场[穿过]',90],['跟滑场[初穿]',50],['跟滑场[穿过]',95]]){
 change(groups,'{{'+t+'}}%',{text:val+'%'})
}
groups.labels[3].text='两组都是跟滑场完成率高。两晚招人渠道不同，大家又自选日期，不能断定因果。'
groups.labels[3].size=21
groups.notes='可下周来的这一百二十人，更像哪一晚？头一回穿轮滑鞋的就有八十人。自由场主要从老会员群招人，只有二十人初穿。跟滑场主要从街区体验群招人，一百人初穿。单看初穿组，三成对五成，跟滑场高出 {{完成率之差（百分点）[初穿]}} 个百分点。再看穿过的，九成对九成五，跟滑场也高出 {{完成率之差（百分点）[穿过]}} 个点。分开一看，两组都反过来了。大家自己挑日子，差距不能全算在教练头上。'
change(estimate,'预计独立完成人数（人）',{text:'下周预计多少人独立滑完一圈？'})
estimate.labels[3].text='沿用试办完成率估算，多出的 18 人里，16 人来自初穿组，2 人来自穿过组。'
estimate.notes='整晚只能用一种办法，就拿同一份名单各算一遍。假定各组表现跟试办那晚一样。八十人初穿，选自由场预计二十四人滑完，选跟滑场四十人。另四十人穿过，预计分别是三十六和三十八人。合起来，自由场预计 {{预计完成[自由场]}} 人，跟滑场 {{预计完成[跟滑场]}} 人。多出的十八人里，十六人来自初穿组。这是两晚记录推出来的，现场还会有变化。'
for(const s of [totals,groups,estimate]){
 s.labels[4].size=16.5
 s.labels[2].size=21.5
 s.labels[1].size=38
 s.labels[0].size=18
}
change(cost,'每多一人滑完',{text:'预计每多一人滑完',size:29})
change(cost,'元',{x:146,y:187})
change(cost,'选自由场',{align:'center'})
change(cost,'选跟滑场',{align:'center'})
change(cost,'按未取整的预计增量判断。金额仅为展示保留两位小数。',{text:'按预计增加的人数原值判断。表中两笔近似金额保留两位小数。',size:16.6})
change(cost,'设初穿 x 人，穿过 120 − x 人。跟滑预计多完成',{text:'初穿 x 人，穿过 120 − x 人。跟滑场预计多滑完',size:19})
change(cost,'0.20x ＋ 0.05 × (120 − x) ＝ 6 ＋ 0.15x 人',{text:'20% × x ＋ 5% × (120 − x) ＝ 6 ＋ 0.15x 人',size:22.4})
cost.labels.at(-1).size=16.5
cost.notes='跟滑场多付五百四十块，预计多十八人滑完。每多一人花三十块，低于基金三十二块的上限。换人后怎么算？初穿组差二十个百分点，穿过组差五个点。每把一个穿过的名额换成初穿，跟滑场的预计优势就多零点一五人。算下来，界线在七十二点五人。七十二人初穿时，拿五百四十除以十六点八，约三十二块一毛四，超了。七十三人时，除以十六点九五，约三十一块八毛六，能过。这一步不能先把人数凑整。'
change(vote,'小满　见阿岑《旧印厂现场手记》6 月 14 日',{text:'小满，录自《旧印厂现场手记》6 月 14 日',size:16.5})
vote.labels.at(-1).size=16.5
vote.notes='我提议，六月二十一日整晚办跟滑场，基金全额拨款一千八百元。候补补齐一百二十人以后，初穿满七十三人就照此执行。降到七十二人或更少，就改办整晚自由场，拨一千二百六十元。那天换鞋时，小满跟我说：“我头一趟是抓着那块亮的，后来我拿它当终点。”她没留下自己的成绩。我希望下周，能有更多人也把那块亮的当成终点。同意这个方案的，请举手。'
fs.writeFileSync('deck.json',JSON.stringify(deck,null,2))
console.log(deck.slides.map(s=>s.notes.length))
