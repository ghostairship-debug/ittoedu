const pptxgen = require('pptxgenjs');
const pptx = new pptxgen();
pptx.layout = 'LAYOUT_WIDE'; pptx.author=''; pptx.subject='旧印厂轮滑夜场拨款建议'; pptx.title='把银把手，留给下周六'; pptx.company=''; pptx.lang='zh-CN';
pptx.theme={headFontFace:'Microsoft YaHei',bodyFontFace:'Microsoft YaHei',lang:'zh-CN'};
pptx.defineSlideMaster({title:'BASE',background:{color:'101B2C'},objects:[
 {rect:{x:0,y:0,w:13.333,h:.12,line:{color:'101B2C',transparency:100},fill:{color:'F29352'}}},
 {text:{text:'南埠轮滑社  /  街区小额基金',options:{x:.55,y:7.16,w:5,h:.2,fontFace:'Microsoft YaHei',fontSize:9,color:'8190A5',breakLine:false,margin:0}}},
 {text:{text:'旧印厂 · 06.21',options:{x:10.6,y:7.16,w:2.15,h:.2,fontFace:'Microsoft YaHei',fontSize:9,color:'8190A5',align:'right',margin:0}}}
]});
const C={bg:'101B2C',panel:'17263A',panel2:'1C2E45',white:'F5F3EC',muted:'AAB7C5',blue:'3478C8',blue2:'64A1E9',orange:'F29352',silver:'D5E0E8',red:'E45C4C',green:'79C6A3',grid:'35475D'};
const shape=pptx.ShapeType;
function txt(s,t,x,y,w,h,size,color=C.white,opts={}){s.addText(t,{x,y,w,h,fontFace:'Microsoft YaHei',fontSize:size,color,bold:!!opts.bold,margin:0,breakLine:false,fit:'shrink',valign:opts.valign||'mid',align:opts.align||'left',charSpacing:opts.charSpacing||0,transparency:0,...opts});}
function box(s,x,y,w,h,fill=C.panel,rad=.13,line=fill){s.addShape(shape.roundRect,{x,y,w,h,rectRadius:rad,line:{color:line,transparency:line===fill?100:0,width:1},fill:{color:fill},radius:rad});}
function base(title,kicker){let s=pptx.addSlide('BASE');txt(s,kicker.toUpperCase(),.62,.42,8,.24,10,C.orange,{bold:true,charSpacing:1.6});txt(s,title,.62,.77,12.1,.52,25,C.white,{bold:true});return s;}
function notes(s,t){s.addNotes(t);}
function chart(s,type,data,opt){s.addChart(type,data,{showTitle:false,showLegend:true,legendPos:'b',legendFontFace:'Microsoft YaHei',legendFontSize:11,showValue:true,showCatName:false,showValAxisTitle:false,showCatAxisTitle:false,chartColors:[C.blue2,C.orange],showBorder:false,showCatName:false,showSerName:false,showPercent:false,showLeaderLines:false,showDataLabelLegendKey:false,dataLabelPosition:'outEnd',dataLabelColor:C.white,dataLabelFormatCode:'0',dataLabelFormatCodeSourceLinked:false,catAxisLabelFontFace:'Microsoft YaHei',catAxisLabelFontSize:12,catAxisLabelColor:C.muted,valAxisLabelFontFace:'Microsoft YaHei',valAxisLabelFontSize:10,valAxisLabelColor:C.muted,valAxisMinVal:0,valAxisMaxVal:100,valAxisMajorUnit:20,valGridLine:{color:C.grid,width:1},showValAxis:true,showCatAxisLabel:true,showValAxisLabel:true,showLegendKey:false,showDataLabel:true,showDataLabelValue:true,showDataLabelSeriesName:false,showDataLabelCategoryName:false,showDataLabelPercent:false,border:{pt:0,color:C.bg},showShadow:false,showPlotArea:false,showChartArea:false,showLegend:true,layout:{x:0.1,y:0.1,w:.8,h:.72},...opt});}
// 1 — opening image and motion
{
 const s=pptx.addSlide('BASE');
 txt(s,'一份给街区小额基金的现场表决提案',.68,.62,7,.28,11,C.orange,{bold:true,charSpacing:1});
 txt(s,'把银把手，留给下周六',.68,1.15,7.4,1.23,33,C.white,{bold:true,breakLine:false});
 txt(s,'旧印厂轮滑夜  ·  6 月 21 日',.72,2.55,6,.36,17,C.silver);
 box(s,.72,3.45,4.45,1.05,C.panel2);txt(s,'建议表决',.98,3.68,1.1,.25,11,C.muted,{bold:true});txt(s,'跟滑场  /  1,800 元',.98,4.02,3.8,.31,20,C.white,{bold:true});
 txt(s,'预计 78 人独立滑完一圈',.74,5.02,5.8,.35,15,C.green,{bold:true});
 // vector track / silver bend motif
 s.addShape(shape.arc,{x:7.15,y:.55,w:5.42,h:5.7,line:{color:C.blue,width:35,beginArrowType:'none',endArrowType:'none'},adjustPoint:.25,rotate:12,fill:{color:C.bg,transparency:100}});
 s.addShape(shape.arc,{x:7.52,y:.93,w:4.7,h:4.95,line:{color:C.bg,width:2, dash:'dash'},adjustPoint:.25,rotate:12,fill:{color:C.bg,transparency:100}});
 s.addShape(shape.line,{x:10.55,y:1.55,w:1.3,h:2.4,line:{color:C.orange,width:6,beginArrowType:'none',endArrowType:'none'}});
 s.addShape(shape.line,{x:11.65,y:3.72,w:.22,h:.45,line:{color:C.silver,width:8}});
 s.addShape(shape.ellipse,{x:11.43,y:4.03,w:.52,h:.52,line:{color:C.silver,width:2},fill:{color:C.silver,transparency:84}});
 s.addShape(shape.ellipse,{x:12.26,y:5.35,w:.18,h:.18,line:{color:C.red,width:1},fill:{color:C.red}});
 txt(s,'银把手',11.0,4.62,1.55,.3,11,C.silver,{bold:true,align:'center'});
 txt(s,'“后来我拿它当终点。”',7.18,6.1,4.8,.35,14,C.white,{italic:true});
 txt(s,'小满 · 现场手记，6 月 14 日',7.18,6.48,4.6,.24,9,C.muted);
 notes(s,'今晚请大家拍板：下周六旧印厂用跟滑场，拨款 1,800 元。按当前报名结构估算，约 78 人能独立滑完一圈。先看成绩单为什么让老许觉得选择已经很明显，再把人数结构放进账里。小满第一次抓着那块亮漆，后来把它当成终点；这就是这场夜场想给人的记忆。');
}
// 2 — tempting aggregate
{
 const s=base('先看总成绩：老许为什么说“这还用选吗？”','01  /  两晚试办');
 box(s,.62,1.6,7.45,4.95,C.panel);
 chart(s,pptx.ChartType.bar,[{name:'独立完成',labels:['自由场 · 6/7','跟滑场 · 6/14'],values:[96,69]}],{x:.92,y:2.08,w:6.8,h:3.3,barDir:'col',valAxisMinVal:0,valAxisMaxVal:120,valAxisMajorUnit:30,valAxisTitle:'人 / 每晚 120 人',showValAxisTitle:true,showDataLabel:true,dataLabelPosition:'outEnd',dataLabelColor:C.white,dataLabelFontSize:17,showLegend:false,showCatAxisLabel:true,catAxisLabelFontSize:14,catAxisLabelColor:C.silver,valAxisLabelColor:C.muted,valGridLine:{color:C.grid,width:1},chartColors:[C.blue2],showValAxis:true,catAxisLabelRotate:0});
 txt(s,'96 / 120',1.05,5.62,2.35,.42,22,C.blue2,{bold:true});txt(s,'80%',3.15,5.65,.9,.34,15,C.muted);
 txt(s,'69 / 120',4.62,5.62,2.2,.42,22,C.orange,{bold:true});txt(s,'57.5%',6.72,5.65,.9,.34,15,C.muted);
 box(s,8.35,1.6,4.33,2.02,C.panel2);txt(s,'自由场多完成',8.72,1.92,3.6,.3,14,C.muted);txt(s,'27 人',8.72,2.32,2.8,.63,31,C.blue2,{bold:true});txt(s,'账面领先一眼可见',8.72,3.02,3.4,.27,12,C.white);
 txt(s,'两晚各 120 人；报名渠道与人群构成不同。',8.48,4.08,3.9,.85,18,C.white,{bold:true,breakLine:false});
 txt(s,'6/7 老会员群  ·  6/14 街区体验群',8.48,5.24,3.85,.38,12,C.muted);
 txt(s,'来源：两晚签到与终点联单（6/7、6/14）；试办口径：独立尝试 20 分钟内完成一圈。',.72,6.73,11.8,.22,9,C.muted);
 notes(s,'先承认这两张总成绩单。6 月 7 日自由场 120 人里有 96 人完成，完成率 80%；6 月 14 日跟滑场是 69 人，57.5%。只看总数，自由场多 27 人，老许说“这还用选吗”，完全有他的依据。但两晚的人群不是同一拨：一晚主要从老会员群来，另一晚主要从街区体验群来。');
}
// 3 — reversal, subgroup native chart
{
 const s=base('转折在这里：同一类人，跟滑都更高','02  /  把人群拆开');
 box(s,.62,1.56,7.5,4.92,C.panel);
 chart(s,pptx.ChartType.bar,[{name:'自由场',labels:['初穿','穿过'],values:[30,90]},{name:'跟滑场',labels:['初穿','穿过'],values:[50,95]}],{x:.9,y:1.92,w:6.95,h:3.82,barDir:'col',catAxisLabelFontSize:15,catAxisLabelColor:C.silver,valAxisMinVal:0,valAxisMaxVal:100,valAxisMajorUnit:20,valAxisTitle:'独立完成率（%）',showValAxisTitle:true,valAxisNumFmt:'0"%"',showLegend:true,legendPos:'b',legendFontSize:12,chartColors:[C.blue2,C.orange],showDataLabel:true,dataLabelPosition:'outEnd',dataLabelColor:C.white,dataLabelFormatCode:'0"%"',dataLabelFontSize:13,valGridLine:{color:C.grid,width:1},showCatAxisLabel:true});
 box(s,8.42,1.72,4.27,1.12,C.panel2);txt(s,'初穿',8.72,1.93,1.05,.28,13,C.muted,{bold:true});txt(s,'30% → 50%',9.75,1.88,2.45,.38,20,C.white,{bold:true});
 box(s,8.42,3.1,4.27,1.12,C.panel2);txt(s,'穿过',8.72,3.32,1.05,.28,13,C.muted,{bold:true});txt(s,'90% → 95%',9.75,3.26,2.45,.38,20,C.white,{bold:true});
 txt(s,'那两晚的总分，',8.57,4.75,3.7,.38,19,C.white,{bold:true});txt(s,'是两种人群拼出来的。',8.57,5.18,3.78,.44,21,C.orange,{bold:true});
 txt(s,'来源：两晚签到与终点联单。各类分母：自由场初穿 20、穿过 100；跟滑初穿 100、穿过 20。',.72,6.73,12,.22,9,C.muted);
 notes(s,'转折就在这里：如果把同一类人放在一起看，跟滑场的初穿完成率是 50%，自由场是 30%；穿过轮滑鞋的人，跟滑是 95%，自由场是 90%。所以总成绩不是哪种办法对所有人都更好，而是那两晚来的人比例不同。下周预报名里，初穿更多，正好要把这个结构放回去重算。');
}
// 4 — projection under next week's cohort
{
 const s=base('放回下周的 80 位初穿、40 位穿过','03  /  按预报名估算');
 box(s,.62,1.55,8.2,4.95,C.panel);
 chart(s,pptx.ChartType.bar,[{name:'初穿贡献',labels:['自由场','跟滑场'],values:[24,40]},{name:'穿过贡献',labels:['自由场','跟滑场'],values:[36,38]}],{x:.9,y:1.9,w:7.55,h:3.86,barDir:'col',catAxisLabelFontSize:14,catAxisLabelColor:C.silver,valAxisMinVal:0,valAxisMaxVal:90,valAxisMajorUnit:15,valAxisTitle:'预计完成者（人）',showValAxisTitle:true,showLegend:true,legendPos:'b',legendFontSize:11,chartColors:[C.blue2,C.orange],catAxisLabelRotate:0,showDataLabel:true,dataLabelPosition:'ctr',dataLabelColor:C.white,dataLabelFormatCode:'0',dataLabelFontSize:13,valGridLine:{color:C.grid,width:1},showCatAxisLabel:true});
 // total callouts
 box(s,9.08,1.9,3.5,1.66,C.panel2);txt(s,'自由场',9.4,2.12,1.35,.27,12,C.muted);txt(s,'24 + 36 = 60',9.4,2.48,2.82,.45,22,C.blue2,{bold:true});
 box(s,9.08,3.88,3.5,1.66,'263D53');txt(s,'跟滑场',9.4,4.1,1.35,.27,12,C.muted);txt(s,'40 + 38 = 78',9.4,4.46,2.82,.45,22,C.orange,{bold:true});
 txt(s,'预计多完成 18 人',9.12,5.88,3.6,.38,18,C.green,{bold:true});
 txt(s,'按试办各类表现估算；不是到场或完成保证。来源：6/21 预报名（6/17）；两晚签到与终点联单。',.72,6.73,12,.22,9,C.muted);
 notes(s,'用报名单里的 80 位初穿、40 位穿过重算。自由场按试办表现估 24 加 36，合计 60 人；跟滑场估 40 加 38，合计 78 人。也就是说，在下周这拨人的结构下，跟滑预计多 18 人完成一圈。这里是按两晚各类表现推算，不是保证 120 人都会到场，也不是保证一定有 78 人完成。');
}
// 5 — cost ceiling and threshold curve
{
 const s=base('这 18 位，值不值得多拨 540 元？','04  /  基金的 32 元上限');
 box(s,.62,1.58,7.25,4.92,C.panel);
 // Line chart sensitivity: beginner count x -> marginal cost per extra completion
 const xs=['0','40','72','73','80','120']; const ys=xs.map(x=>540/(6+.15*Number(x)));
 chart(s,pptx.ChartType.line,[{name:'每多 1 位预计完成者的额外花费（元）',labels:xs,values:ys},{name:'基金上限',labels:xs,values:xs.map(()=>32)}],{x:.83,y:1.86,w:6.82,h:3.88,showLegend:true,legendPos:'b',legendFontSize:9,showValue:false,showDataLabel:false,chartColors:[C.orange,C.silver],catAxisLabelFontSize:10,catAxisLabelColor:C.muted,valAxisMinVal:0,valAxisMaxVal:60,valAxisMajorUnit:10,valAxisTitle:'元 / 位',showValAxisTitle:true,valAxisNumFmt:'0',showDataLabel:false,showMarker:true,markerSize:6,lineSize:3,valGridLine:{color:C.grid,width:1},showCatAxisLabel:true});
 box(s,8.18,1.78,4.52,1.28,'263D53');txt(s,'本周报名：80 位初穿',8.48,2.02,3.86,.32,14,C.silver);txt(s,'540 ÷ 18 = 30 元 / 位',8.48,2.4,3.8,.38,21,C.white,{bold:true});
 box(s,8.18,3.36,4.52,1.28,C.panel2);txt(s,'基金最多接受',8.48,3.58,2.1,.3,13,C.muted);txt(s,'32 元 / 位',10.42,3.54,2.0,.38,20,C.green,{bold:true});
 txt(s,'换法门槛：初穿跌到 72 人或更少 → 自由场。',8.2,5.03,4.96,.63,15,C.white,{bold:true});
 txt(s,'72 人：32.14 元/位，超上限；73 人：31.93 元/位，达标。依原值判断，未对人数或结果取整。',8.2,5.85,4.62,.56,10,C.muted);
 txt(s,'算法：自由场估计完成 = 108 − 0.60x；跟滑 = 114 − 0.45x；增量费用 = 540 元。x 为初穿人数。来源：报价及拨款约定、联单。',.72,6.73,12,.22,9,C.muted);
 notes(s,'基金的规则是，每预计多一位完成者，额外花费不超过 32 元。当前是多 18 人、加 540 元，算下来 30 元一位，符合上限。报名还会变，所以把门槛也讲清楚：初穿人数到 72 人时，原值算出来是每位 32.14 元，已经超过上限；到 73 人是 31.93 元，重新达标。若初穿降到 72 人或以下，就按基金规矩改选自由场。图里横轴是初穿人数，线是额外花费；采用的仍是试办各类原始比例，金额不预先把结果取整。');
}
// 6 — motion, vivid memory and assumptions
{
 const s=base('请表决：跟滑场，拨款 1,800 元','05  /  把决定带到现场');
 box(s,.62,1.58,7.05,4.98,C.panel);
 txt(s,'动议',.98,1.94,1,.26,12,C.orange,{bold:true,charSpacing:1.3});
 txt(s,'6 月 21 日旧印厂夜场采用跟滑，\n由基金拨付包干费 1,800 元。',.98,2.35,6.05,1.24,23,C.white,{bold:true,breakLine:false,valign:'mid'});
 s.addShape(shape.line,{x:.98,y:4.06,w:5.95,h:0,line:{color:C.grid,width:1}});
 txt(s,'估算：78 人完成一圈',.98,4.38,4.8,.38,19,C.green,{bold:true});
 txt(s,'比自由场多 18 人；额外 540 元，\n每位额外完成者 30 元。',.98,4.88,5.8,.65,15,C.silver,{breakLine:false});
 txt(s,'若初穿报名降至 72 人或更少，改用自由场。',.98,5.9,6.05,.36,13,C.orange,{bold:true});
 // scene vignette
 txt(s,'白线绕过钴蓝地面。',8.28,2.0,4.5,.36,17,C.silver,{bold:true});
 txt(s,'橘色扶栏到急弯尽头，\n那一小片磨亮的漆，\n像黑暗里一面银镜。',8.28,2.58,4.37,1.13,16,C.white,{breakLine:false,valign:'mid'});
 s.addShape(shape.arc,{x:8.4,y:4.22,w:3.7,h:1.45,line:{color:C.blue,width:13},rotate:0,fill:{color:C.bg,transparency:100}});
 s.addShape(shape.line,{x:10.98,y:4.65,w:.82,h:.46,line:{color:C.orange,width:5}});
 s.addShape(shape.ellipse,{x:11.58,y:5.18,w:.27,h:.27,line:{color:C.silver,width:1},fill:{color:C.silver,transparency:20}});
 s.addShape(shape.ellipse,{x:12.2,y:5.78,w:.13,h:.13,line:{color:C.red,width:1},fill:{color:C.red}});
 txt(s,'“我头一趟是抓着那块亮的，后来我拿它当终点。”',8.23,6.1,4.48,.39,12,C.white,{italic:true,breakLine:false});
 txt(s,'估算按预报名 120 人到齐及试办分组表现；报名可变，结果不保证。来源：预报名单、联单、拨款约定、现场手记。',.72,6.73,12,.22,9,C.muted);
 notes(s,'我提请表决：6 月 21 日采用跟滑场，拨款 1,800 元。依据现在的 80 位初穿、40 位穿过报名，估算 78 人独立完成，比自由场多 18 人；比自由场多拨 540 元，合每位额外完成者 30 元，低于基金 32 元上限。如果初穿报名降到 72 人或更少，就改用自由场。最后想把小满的话留在这里：她头一趟抓着银把手，后来拿它当终点。希望下周也有人能松开手，自己滑过那个弯。估算依赖报名结构和试办表现，人数会变，我们不把它说成保证。');
}
pptx.writeFile({fileName:'build-final.pptx'});


