const trial='轮场值班组《两晚签到与终点联单》6 月 7 日、14 日'
const booking='报名组《6 月 21 日夜场预报名单》6 月 17 日截数'
const terms='街区小额基金《夜场报价及拨款约定》6 月 17 日'
const diary='阿岑《旧印厂现场手记》6 月 14 日'
function motif(n) {
 const xt=725+37*(n-2)
 return [
 rect('rail',700,29,260,12,orange),
 rect('wear',xt,29,46,12,'98ADC6'),
 path('reflection','M'+xt+' 41 l13 -12 h10 l-13 12 Z','E6F6FF'),
 rect('under',700,38,260,3,'9E3B19'),
 rect('under-steel',xt,38,46,3,'516C8D'),
 circle('end',700,35,6,red),
 star('gleam',xt+34,30,10,'FFFFFF')
 ].join('')
}
function makeData(n,kicker,heading,chartTitle,chart,rows,bottom,source,notes) {
 const areas=[motif(n),line('table-top',494,163,421,2.4,navy),line('table-top2',494,216,421,1.7,navy),line('row-one',494,276,421),line('row-two',494,336,421),line('table-bottom',494,397,421,2.4,navy),line('source',45,477,870,1.2,'A0ADBC')]
 const labels=[
 label(kicker,45,17,594,34,17.4,red,true),
 title(heading,43,53,880,64,36),
 label(chartTitle,44,122,437,35,19,grey,true,'center'),
 title(bottom,43,412,877,49,22.5,blue),
 label(source,44,486,882,38,15.3,grey)
 ]
 if(n===3){
 areas.splice(3,2,line('row-one',494,306,421))
 }
 const xs=[492,624,774],ws=[131,150,147]
 for(let i=0;i<rows.length;i++){
 for(let j=0;j<3;j++){
 const isHead=i===0
 const spec=rows[i][j]
 const [value,size,color]=typeof spec==='string'?[spec] :spec
 const y=isHead?164:218+(i-1)*(n===3?90:60)
 const lines=value.split('|')
 lines.forEach((v,k)=>{
 const yy=lines.length===1?y:y+3+41*k
 const hh=lines.length===1?(isHead?50:n===3?88:58):41
 labels.push(label(v,xs[j],yy,ws[j],hh,size||(k===1?22:isHead?19:j===0?18.5:21),color||(k===1?blue:isHead||j===0?grey:navy),j!==0||isHead||n===3,j===0?'left':'center',font))
 })
 }
 }
 return {title:'',artPosition:'bleed',svg:svg(...areas),labels,chart:{type:'column',dataLabels:true,box:{x:35,y:162,w:453,h:243},...chart},notes}
}
const deck={format:'pptx',chartText:true,design:{background:paper,ink:navy,accent:blue,fontFace:font},slides:[]}
deck.slides.push({
title:'',design:{background:night,ink:paper,accent:apricot},artPosition:'bleed',svg:scene(false),
labels:[
label('南埠轮滑社　/　阿岑',42,35,402,39,19,ice,true),
label('6 月 21 日　旧印厂轮滑夜',44,139,424,43,23,apricot,true),
title('松开银把手',35,188,440,117,78,paper),
label('下周六，怎样让更多人',43,323,405,47,28,paper,true),
label('不扶栏也能滑完一圈？',43,368,405,47,28,paper,true),
label('弯道见'+diary,43,480,391,36,15.5,ice)
],
notes:'我是南埠轮滑社的阿岑。旧印厂一号车间，白线拐急弯的地方，有一截橘色扶栏。上面巴掌大一块漆磨没了，亮得能照见人。大家给它起了个名字，叫银把手。下周六，咱们怎样才能让更多人松开手，自己滑完这一圈？今天得选定一场，把钱也定下来。'
})
deck.slides.push(makeData(
2,'两晚实录　/　每晚到场 120 人','自由场少花 540 元，还多了 27 人滑完','独立完成人数（人）',
{categories:['自由场','跟滑场'],series:[{name:'实际完成',values:[96,69]}]},
[
['试办日期','6 月 7 日','6 月 14 日'],
['完成 / 到场','{{实际完成[自由场]}} / 120','{{实际完成[跟滑场]}} / 120'],
['完成率',['80%',27,blue],['57.5%',27,blue]],
['整晚报价','1,260 元','1,800 元']
],
'独立完成一圈要在 20 分钟内沿白线滑完，不扶栏、不拉人，每人只记一次。',
trial+'　｜　'+terms,
'老许看了这两张成绩单，说：“这还用选吗？”两晚各来一百二十人，都先讲五分钟，再给二十分钟自己试。不扶栏、不拉人，沿白线滑完一整圈，才算一位，滑好几圈也只记一次。七号自由场，教练在原地示范，{{实际完成[自由场]}} 人完成。十四号跟滑场，多请了一名教练，在讲解时带大家滑一圈，{{实际完成[跟滑场]}} 人完成。照这个总数看，选自由场，多了二十七人滑完，还能省五百四十块。'
))
deck.slides.push(makeData(
3,'看清来的人　/　初穿指第一次穿轮滑鞋','下周有 80 人初穿，自由场那晚只有 20 人','按穿鞋经历分组的独立完成率（%）',
{categories:['初穿','穿过'],series:[{name:'自由场',values:[30,90]},{name:'跟滑场',values:[50,95]}]},
[
['完成 / 到场','自由场','跟滑场'],
['初穿','6 / 20|{{自由场[初穿]}}%','50 / 100|{{跟滑场[初穿]}}%'],
['穿过','90 / 100|{{自由场[穿过]}}%','19 / 20|{{跟滑场[穿过]}}%']
],
'分开看，初穿和穿过的都是跟滑场完成率高。两晚自选报名，不能断定因果。',
trial+'　｜　'+booking,
'可下周来的这一百二十人，更像哪一晚？头一回穿轮滑鞋的就有八十人。自由场主要从老会员群招人，只有二十人初穿。跟滑场主要从街区体验群招人，足有一百人初穿。把头一回穿的放在一起比，自由场三成滑完，跟滑场五成。再比穿过的，九成对九成五。分开一看，两组的结果都反过来了。大家自己挑日子，差距不能全算在教练头上。'
))
deck.slides.push(makeData(
4,'6 月 21 日试算　/　按预报名 120 人到齐','换成下周的名单，跟滑场预计多 18 人滑完','预计独立完成人数（人）',
{categories:['自由场','跟滑场'],series:[{name:'预计完成',values:[60,78]}]},
[
['预报名','自由场','跟滑场'],
['初穿 80 人',['80×30%＝24',18.5],['80×50%＝40',18.5]],
['穿过 40 人',['40×90%＝36',18.5],['40×95%＝38',18.5]],
['预计完成',['{{预计完成[自由场]}} 人',26,blue],['{{预计完成[跟滑场]}} 人',26,blue]]
],
'这 18 人里，预计有 16 人来自初穿组，2 人来自穿过组。',
trial+'　｜　'+booking,
'咱们只能整晚用一种办法。所以，就拿报名表上同一批人，把两种办法各算一遍。假定各组还跟试办那晚表现一样。八十人初穿，选自由场预计二十四人滑完，选跟滑场四十人。另四十人穿过，预计分别是三十六和三十八人。合起来，自由场预计 {{预计完成[自由场]}} 人，跟滑场 {{预计完成[跟滑场]}} 人。多出的十八人里，有十六人来自初穿组。这是拿两晚记录做的估算，现场还会有变化。'
))
deck.slides.push({
title:'',artPosition:'bleed',svg:svg(
 rect('main-panel',0,0,960,540,night),rect('price-panel',0,0,370,451,cobalt),motif(5),
 line('limit-rule',411,242,507,2,'6B88AD'),line('entry-rule',411,309,507,1.3,'527095'),
 line('source-line',43,451,874,1.5,'789BD3')
),
design:{background:night,ink:paper,accent:apricot},
labels:[
label('按当前名单　/　80 人初穿',39,30,319,37,18,paper,true),
title('每多一人滑完',36,89,326,57,30,paper),
num('30',33,135,191,148,116,paper),
title('元',195,199,94,71,43,paper),
label('1,800 − 1,260 ＝ 540 元',40,288,311,43,22,paper,true),
label('540 元 ÷ 18 人 ＝ 30 元 / 人',40,334,322,43,20,paper,true),
label('低于每人 32 元的上限',40,388,315,48,23,'FFE299',true),
label('候补换人后',410,23,275,38,18,apricot,true),
title('初穿多少人，才选跟滑？',408,65,526,55,32,paper),
label('设初穿 x 人，穿过 120 − x 人。跟滑预计多完成',411,127,511,34,18,ice),
label('0.20x ＋ 0.05 × (120 − x) ＝ 6 ＋ 0.15x 人',410,166,515,47,21,paper,true),
title('540 ÷ (6 ＋ 0.15x) ≤ 32，解得 x ≥ 72.5',410,251,517,50,22.8,apricot),
label('初穿 72 人',411,326,129,40,19,paper,true),
label('540 ÷ 16.8 ≈ 32.14 元',534,326,270,40,19.4,paper,true,'center'),
label('选自由场',808,326,110,40,19.2,paper,true,'right'),
label('初穿 73 人',411,381,129,40,19,apricot,true),
label('540 ÷ 16.95 ≈ 31.86 元',534,381,270,40,19.4,apricot,true,'center'),
label('选跟滑场',808,381,110,40,19.2,apricot,true,'right'),
label('按未取整的预计增量判断。金额仅为展示保留两位小数。',42,458,874,31,15.6,paper,true),
label(terms+'　｜　'+trial,42,492,873,31,15.2,ice)
],
notes:'跟滑场要多付五百四十块。按这份名单，预计多十八人滑完，每多一人花三十块，低于基金三十二块的上限。换人后怎么算？初穿组两场差二十个百分点，穿过组差五个点。每把一个穿过的名额换成初穿，跟滑场预计就再多零点一五个人的优势。算下来，界线在七十二点五人。七十二人初穿时，拿五百四十直接除以十六点八，约三十二块一毛四，超了。七十三人初穿时，除以十六点九五，约三十一块八毛六，能过。这一步不能先把人数凑整。'
})
deck.slides.push({
title:'',artPosition:'bleed',svg:scene(true),design:{background:night,ink:paper,accent:apricot},
labels:[
label('6 月 21 日　/　提请表决',40,25,418,43,20,ice,true),
title('整晚跟滑',35,78,424,80,54,paper),
title('拨款 1,800 元',35,155,438,78,50,apricot),
label('初穿满 73 人，按此执行。',40,249,417,42,22.5,paper,true),
label('72 人及以下改自由场，拨 1,260 元。',40,290,416,39,20.5,paper,true),
label('“我头一趟是抓着那块亮的，',27,359,421,44,24.5,paper,true,'left','Noto Serif SC'),
label('后来我拿它当终点。”',40,402,396,44,24.5,paper,true,'left','Noto Serif SC'),
label('小满　见'+diary,40,453,388,34,15.5,ice),
label('拨款据《夜场报价及拨款约定》6 月 17 日',40,489,393,32,15.2,ice)
],
notes:'我提议，六月二十一日按现在这份名单，整晚办跟滑场，基金全额拨款一千八百元。候补补齐一百二十人以后，初穿满七十三人就照此执行。降到七十二人或更少，就改办整晚自由场，全额拨一千二百六十元。那天换鞋的时候，小满跟我说：“我头一趟是抓着那块亮的，后来我拿它当终点。”她没留下自己的成绩。我希望下周，能有更多人也把那块亮的当成终点。同意这个方案的，请举手。'
})
fs.writeFileSync('deck.json',JSON.stringify(deck,null,2))
console.log(deck.slides.map(s=>s.notes.length))
